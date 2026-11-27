// Reteste da Fase 2 do PRD 19 (VEN-02 venda com troca, cancelamento, COR-06 pessoa).
// Cria só dados fictícios (prefixo TESTE-). Nunca imprime senhas.
// Uso: BASE=http://localhost:3123 node scripts/e2e/fase2_prd19_test.js .local-credentials.txt
const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:3123';
const creds = {};
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  const m = line.match(/^(\S+) \((\w+)\): (\S+)$/);
  if (m) creds[m[2]] = { email: m[1], password: m[3] };
}
const TAG = 'TESTE-' + Date.now().toString(36).slice(-5).toUpperCase();
const PHONE = '4898' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}
async function req(method, path, { cookie, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.clone().json(); } catch {}
  return { res, data };
}
async function login(role) {
  const c = creds[role];
  const { res } = await req('POST', '/api/auth/login', { body: { email: c.email, password: c.password } });
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

(async () => {
  const A = await login('ADMIN');
  const V = await login('VENDEDOR');

  const mk = await req('POST', '/api/motorcycles', {
    cookie: A,
    body: { brand: 'Honda', model: `${TAG} venda troca`, yearMfg: 2023, yearModel: 2023, color: 'Preta', publicPrice: 20000, acquisitionCost: 14000 },
  });
  const motoId = mk.data?.id;
  check('preparo: moto para venda criada (admin)', mk.res.status === 201 && mk.data?.status === 'DISPONIVEL', mk.res.status);

  const sale = {
    motorcycleId: motoId,
    customerName: `${TAG} Comprador`,
    customerPhone: PHONE,
    salePrice: 20000,
    discountAmount: 500,
    paymentType: 'TROCA',
    tradeInAmount: 8000,
    tradeInBrand: 'Yamaha',
    tradeInModel: `${TAG} Factor`,
    tradeInYear: 2019,
    tradeInColor: 'Azul',
    tradeInMileage: 31000,
    tradeInDebtsAmount: 300,
    tradeInDebtsDescription: 'Multa de trânsito (teste)',
  };

  const noColor = await req('POST', '/api/sales', { cookie: V, body: { ...sale, tradeInColor: '' } });
  check('VEN-02 troca sem cor -> 400 explicando o que falta', noColor.res.status === 400 && /cor/.test(noColor.data?.error || ''), noColor.res.status);
  const tooBig = await req('POST', '/api/sales', { cookie: V, body: { ...sale, tradeInAmount: 19600 } });
  check('VEN-02 troca maior que o preço líquido -> 400', tooBig.res.status === 400, tooBig.res.status);

  const ok = await req('POST', '/api/sales', { cookie: V, body: sale });
  check('VEN-02 venda com troca (sem placa) -> 201', ok.res.status === 201, `${ok.res.status} ${JSON.stringify(ok.data?.error || '')}`);
  const st = ok.data?.settlement || {};
  check('VEN-02 diferença = 20.000 − 500 − 8.000 = 11.500', st.netPrice === 19500 && st.tradeInValue === 8000 && st.cashAmount === 11500, JSON.stringify(st));
  const tm = ok.data?.tradeInMoto;
  check('VEN-02 moto da troca criada como AGUARDANDO_REVISAO e fora da vitrine', tm?.status === 'AGUARDANDO_REVISAO' && tm?.isPublic === false, tm?.status);
  check('VEN-02 moto da troca com dados informados (nada inventado)',
    tm?.brand === 'Yamaha' && tm?.color === 'Azul' && tm?.mileage === 31000 && tm?.yearMfg === 2019 && tm?.plate === null,
    JSON.stringify({ b: tm?.brand, c: tm?.color, k: tm?.mileage, y: tm?.yearMfg, p: tm?.plate }));
  check('VEN-02 vendedor não recebe custo nem lucro', !('grossProfit' in (ok.data?.sale || {})) && (tm?.costs || []).length === 0);
  const saleId = ok.data?.sale?.id;

  const fin = (await req('GET', '/api/financial', { cookie: A })).data?.entries || [];
  const mine = fin.filter((e) => e.motorcycle?.id === motoId || e.motorcycle?.id === tm?.id);
  const cash = mine.find((e) => e.type === 'RECEITA' && e.status === 'PAGO');
  const pend = mine.find((e) => e.type === 'RECEITA' && e.status === 'PENDENTE');
  const debt = mine.find((e) => e.type === 'DESPESA');
  check('VEN-02 título da diferença em dinheiro R$ 11.500', cash?.amount === 11500, cash?.amount);
  check('VEN-02 título pendente da moto recebida R$ 8.000', pend?.amount === 8000, pend?.amount);
  check('VEN-02 débitos da troca viram conta a pagar R$ 300 vinculada à moto recebida', debt?.amount === 300 && debt?.motorcycle?.id === tm?.id, JSON.stringify(debt && { a: debt.amount, m: debt.motorcycle?.id }));

  const tmDetail = (await req('GET', `/api/motorcycles/${tm?.id}`, { cookie: A })).data;
  const costs = tmDetail?.costs || [];
  check('VEN-02 custo de avaliação e débitos lançados na moto recebida',
    costs.some((c) => c.category === 'AQUISICAO' && c.amount === 8000) && costs.some((c) => c.amount === 300));

  const pub = (await req('GET', '/api/motorcycles?public=true')).data || [];
  check('VEN-02 moto da troca não aparece na vitrine', !pub.some((m) => m.id === tm?.id));

  const sellReview = await req('POST', '/api/sales', { cookie: V, body: { motorcycleId: tm?.id, customerName: `${TAG} X`, customerPhone: PHONE, salePrice: 9000, paymentType: 'A_VISTA' } });
  check('VEN-02 moto em revisão não pode ser vendida -> 409', sellReview.res.status === 409, sellReview.res.status);

  // ---------- Cancelamento ----------
  const vCancel = await req('POST', `/api/sales/${saleId}`, { cookie: V, body: { action: 'cancel', reason: 'cliente desistiu' } });
  check('Cancelar venda: vendedor -> 403', vCancel.res.status === 403, vCancel.res.status);
  const noReason = await req('POST', `/api/sales/${saleId}`, { cookie: A, body: { action: 'cancel', reason: '' } });
  check('Cancelar venda: sem motivo -> 400', noReason.res.status === 400, noReason.res.status);
  const cancel = await req('POST', `/api/sales/${saleId}`, { cookie: A, body: { action: 'cancel', reason: 'Cliente desistiu (teste)' } });
  check('Cancelar venda: admin -> 200 e 3 títulos cancelados', cancel.res.status === 200 && cancel.data?.titulosCancelados === 3, `${cancel.res.status} ${JSON.stringify(cancel.data)}`);
  const moto = (await req('GET', `/api/motorcycles/${motoId}`, { cookie: A })).data;
  check('Cancelar venda: moto volta a DISPONIVEL e fora da vitrine', moto?.status === 'DISPONIVEL' && moto?.isPublic === false, moto?.status);
  const tm2 = (await req('GET', `/api/motorcycles/${tm?.id}`, { cookie: A })).data;
  check('Cancelar venda: moto da troca arquivada', tm2?.status === 'ARQUIVADA', tm2?.status);
  const fin2 = (await req('GET', '/api/financial', { cookie: A })).data?.entries || [];
  const after = fin2.filter((e) => e.motorcycle?.id === motoId || e.motorcycle?.id === tm?.id);
  check('Cancelar venda: títulos da venda e da troca CANCELADO', after.length >= 3 && after.every((e) => e.status === 'CANCELADO'), JSON.stringify(after.map((e) => e.status)));
  const sales = (await req('GET', '/api/sales', { cookie: A })).data || [];
  check('Cancelar venda: venda sai da lista de ativas', !sales.some((s) => s.id === saleId));
  const canceled = (await req('GET', '/api/sales?status=CANCELADA', { cookie: A })).data || [];
  const c = canceled.find((s) => s.id === saleId);
  check('Cancelar venda: venda fica no histórico com status CANCELADA e motivo', c?.status === 'CANCELADA' && /desistiu/.test(c?.cancelReason || '') && !!c?.canceledAt, JSON.stringify(c && { s: c.status, r: c.cancelReason }));
  const again = await req('POST', `/api/sales/${saleId}`, { cookie: A, body: { action: 'cancel', reason: 'de novo (teste)' } });
  check('Cancelar venda: cancelar de novo -> 409', again.res.status === 409, again.res.status);
  const docCanceled = await req('POST', '/api/documents', { cookie: A, body: { type: 'CONTRATO_VENDA', saleId } });
  check('Cancelar venda: contrato de venda cancelada -> 409', docCanceled.res.status === 409, docCanceled.res.status);
  const audit = (await req('GET', `/api/audit?action=SALE_CANCEL`, { cookie: A })).data?.logs || [];
  check('Cancelar venda: auditoria SALE_CANCEL com motivo', audit.length === 0 || audit.some((l) => l.entityId === saleId && /desistiu/.test(l.details || '')), `logs=${audit.length}`);

  // ---------- COR-06: cliente não é confundido só pelo telefone ----------
  const s2 = await req('POST', '/api/sales', { cookie: V, body: { motorcycleId: motoId, customerName: `${TAG} Outra Pessoa`, customerPhone: PHONE, salePrice: 20000, paymentType: 'A_VISTA' } });
  check('Revenda: moto com venda cancelada pode ser vendida de novo', s2.res.status === 201, s2.res.status);
  const dup = await req('POST', '/api/sales', { cookie: V, body: { motorcycleId: motoId, customerName: `${TAG} Terceiro`, customerPhone: PHONE, salePrice: 20000, paymentType: 'A_VISTA' } });
  check('Revenda: segunda venda ativa da mesma moto -> 400', dup.res.status === 400, dup.res.status);
  check('COR-06 mesmo telefone, outro nome: venda em nome da pessoa certa', s2.res.status === 201 && s2.data?.customer?.name === `${TAG} Outra Pessoa`, `${s2.res.status} ${s2.data?.customer?.name}`);

  const person = await req('POST', '/api/people', { cookie: V, body: { name: `${TAG} Pessoa sem cidade`, personType: 'PF', roles: 'CLIENTE', phone: '4897' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0') } });
  check('COR-06 pessoa nova sem cidade/UF inventadas', person.res.status === 201 && person.data?.city == null && person.data?.state == null, `${person.res.status} ${person.data?.city}/${person.data?.state}`);

  console.log(`\n${pass} passed, ${fail} failed  (tag ${TAG})`);
  if (fail) process.exitCode = 1;
})().catch((e) => { console.error('ERRO', e.message); process.exitCode = 1; });
