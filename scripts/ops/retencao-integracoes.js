// Retenção de dados de integração (etapa 8 dos logs), para rodar à mão.
// Na operação normal a mesma limpeza roda sozinha no webhook de portal (1x/hora).
// - ExternalLead.rawPayload com mais de 90 dias vira null.
// - SyncLog com mais de 180 dias é apagado.
// DRY=1 só conta. Uso: node --env-file=.env scripts/ops/retencao-integracoes.js
const { PrismaClient } = require('@prisma/client');

const RAW_DAYS = 90;
const SYNC_DAYS = 180;

(async () => {
  const p = new PrismaClient();
  try {
    const now = Date.now();
    const rawCut = new Date(now - RAW_DAYS * 864e5);
    const syncCut = new Date(now - SYNC_DAYS * 864e5);
    const rawWhere = { createdAt: { lt: rawCut }, rawPayload: { not: null } };
    const syncWhere = { createdAt: { lt: syncCut } };
    if (process.env.DRY === '1') {
      console.log({
        payloadsALimpar: await p.externalLead.count({ where: rawWhere }),
        syncLogsAApagar: await p.syncLog.count({ where: syncWhere }),
      });
      return;
    }
    const raw = await p.externalLead.updateMany({ where: rawWhere, data: { rawPayload: null } });
    const sync = await p.syncLog.deleteMany({ where: syncWhere });
    console.log({ payloadsLimpos: raw.count, syncLogsApagados: sync.count });
  } finally {
    await p.$disconnect();
  }
})().catch((e) => {
  console.error('ERRO', String(e.message || e).split('\n')[0]);
  process.exit(1);
});
