// Backup lógico do banco (todas as tabelas) em JSON, antes de migrações.
// Somente leitura no banco. O arquivo contém dados pessoais: fica em /backups
// (ignorado pelo git) e não deve ser enviado a terceiros.
// Uso: node --env-file=.env scripts/ops/backup-json.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PrismaClient, Prisma } = require('@prisma/client');

(async () => {
  const prisma = new PrismaClient();
  try {
    const data = {};
    const counts = {};
    for (const m of Prisma.dmmf.datamodel.models) {
      const key = m.name.charAt(0).toLowerCase() + m.name.slice(1);
      const rows = await prisma[key].findMany();
      data[m.name] = rows;
      counts[m.name] = rows.length;
    }
    const dir = path.join(__dirname, '..', '..', 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(dir, `motoflow-${stamp}.json`);
    const body = JSON.stringify({ createdAt: new Date().toISOString(), counts, data });
    fs.writeFileSync(file, body, { mode: 0o600 });
    const sha256 = crypto.createHash('sha256').update(body).digest('hex');
    fs.writeFileSync(file.replace(/\.json$/, '.sha256'), `${sha256}  ${path.basename(file)}\n`);
    console.log(JSON.stringify({ arquivo: path.relative(process.cwd(), file), bytes: body.length, sha256, counts }));
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => {
  console.error('ERRO', String(e.message || e).split('\n')[0]);
  process.exit(1);
});
