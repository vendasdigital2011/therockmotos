// Remove dados fictícios. DRY=1 só conta. Não toca em usuários, organização, filial, auditoria.
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient();
const DRY = process.env.DRY === '1';
const TXT = [{ contains: 'TESTE-', mode: 'insensitive' }];
const isTest = (f) => TXT.map((c) => ({ [f]: c }));
(async () => {
  const motos = await p.motorcycle.findMany({ where: { OR: [...isTest('brand'), ...isTest('model'), ...isTest('plate'), ...isTest('color')] }, select: { id: true } });
  const mIds = motos.map((m) => m.id);
  const custs = await p.customer.findMany({ where: { OR: [{ name: { contains: 'TESTE-', mode: 'insensitive' } }, { email: { contains: '@teste.invalid' } }, { name: { contains: 'teste', mode: 'insensitive' } }] }, select: { id: true } });
  const cIds = custs.map((c) => c.id);
  const leadWhere = { OR: [{ name: { contains: 'teste', mode: 'insensitive' } }, { email: { contains: '@teste.invalid' } }, { name: { contains: 'TESTE-' } }] };
  const sales = await p.sale.findMany({ where: { OR: [{ motorcycleId: { in: mIds } }, { customerId: { in: cIds } }] }, select: { id: true } });
  const sIds = sales.map((s) => s.id);
  const fin = await p.financialEntry.count({ where: { OR: [{ motorcycleId: { in: mIds } }, { customerId: { in: cIds } }, { description: { contains: 'TESTE-', mode: 'insensitive' } }] } });
  const tasks = await p.motorcycleTask.count({ where: { motorcycleId: { in: mIds } } });
  const leads = await p.lead.count({ where: leadWhere });
  const accWhere = { name: { contains: 'TESTE-', mode: 'insensitive' } };
  const contas = await p.financialAccount.count({ where: accWhere });
  console.log({ motos: mIds.length, clientes: cIds.length, vendas: sIds.length, lancamentos: fin, leads, tarefasDasMotos: tasks, contas });
  if (DRY) { await p.$disconnect(); return; }
  const r = await p.$transaction(async (tx) => {
    // Contratos apontam para venda e moto: saem primeiro.
    await tx.documentContract.deleteMany({ where: { OR: [{ motorcycleId: { in: mIds } }, { saleId: { in: sIds } }] } });
    const a = await tx.financialEntry.deleteMany({ where: { OR: [{ motorcycleId: { in: mIds } }, { customerId: { in: cIds } }, { description: { contains: 'TESTE-', mode: 'insensitive' } }] } });
    const b = await tx.sale.deleteMany({ where: { id: { in: sIds } } });
    const c = await tx.lead.deleteMany({ where: leadWhere });
    const d = await tx.motorcycle.deleteMany({ where: { id: { in: mIds } } });
    const e = await tx.customer.deleteMany({ where: { id: { in: cIds } } });
    // Contas de teste: só depois dos lançamentos; lançamentos reais que apontem para elas ficam sem conta.
    await tx.financialEntry.updateMany({ where: { financialAccount: accWhere }, data: { financialAccountId: null } });
    const f = await tx.financialAccount.deleteMany({ where: accWhere });
    return { lancamentos: a.count, vendas: b.count, leads: c.count, motos: d.count, clientes: e.count, contas: f.count };
  });
  console.log('APAGADO:', r);
  await p.$disconnect();
})().catch(async (e) => { console.error('ERRO', e.message.split('\n').slice(0, 3).join(' | ')); await p.$disconnect(); process.exit(1); });
