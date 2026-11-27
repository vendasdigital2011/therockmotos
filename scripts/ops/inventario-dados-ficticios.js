// Somente leitura: conta registros e lista os que parecem fictícios (TESTE- ou .invalid).
// Uso: node --env-file=.env inventory.js
const { PrismaClient, Prisma } = require('@prisma/client');
const prisma = new PrismaClient();

const MARK = ['TESTE-', '@teste.invalid', '@example.com'];

(async () => {
  const models = Prisma.dmmf.datamodel.models;
  for (const m of models) {
    const key = m.name.charAt(0).toLowerCase() + m.name.slice(1);
    const total = await prisma[key].count();
    const strFields = m.fields.filter((f) => f.kind === 'scalar' && f.type === 'String').map((f) => f.name);
    const or = strFields.flatMap((f) => MARK.map((s) => ({ [f]: { contains: s, mode: 'insensitive' } })));
    const marked = or.length ? await prisma[key].count({ where: { OR: or } }) : 0;
    console.log(`${m.name.padEnd(26)} total=${String(total).padStart(5)}  fict=${String(marked).padStart(4)}`);
  }
  await prisma.$disconnect();
})().catch(async (e) => {
  console.error('ERRO:', e.message.split('\n')[0]);
  await prisma.$disconnect();
  process.exit(1);
});
