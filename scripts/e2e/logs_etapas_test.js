// Teste das etapas 4 a 8 dos logs: trilha de login/logout, bloqueio, webhook
// aceito, payloads mascarados e deduplicação de lead externo.
// Usa o banco (via .env) para preparar um provedor de TESTE e conferir os registros.
// Cria só dados fictícios (TESTE-) e apaga o que criou. Nunca imprime senhas.
// Uso: BASE=http://localhost:3123 node --env-file=.env scripts/e2e/logs_etapas_test.js .local-credentials.txt
const fs = require('fs');
const crypto = require('crypto');
const { PrismaClient } = require('@prisma/client');

const BASE = process.env.BASE || 'http://localhost:3123';
const creds = {};
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  const m = line.match(/^(\S+) \((\w+)\): (\S+)$/);
  if (m) creds[m[2]] = { email: m[1], password: m[3] };
}
const TAG = 'TESTE-' + Date.now().toString(36).slice(-5).toUpperCase();
const prisma = new PrismaClient();

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}
async function req(method, path, { cookie, body, headers = {}, raw } = {}) {
  const res = await fetch(BASE + path, {
    method,
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
  let data = null;
  try { data = await res.clone().json(); } catch {}
  return { res, data };
}
const since = new Date();

(async () => {
  // ---------- Etapa 4: login falho e bloqueio ----------
  const fake = `${TAG.toLowerCase()}@teste.invalid`;
  const f1 = await req('POST', '/api/auth/login', { body: { email: fake, password: 'senha-errada-1' } });
  check('login falho -> 401 genérico', f1.res.status === 401 && f1.data?.error === 'E-mail ou senha inválidos.', f1.res.status);
  for (let i = 0; i < 12; i++) await req('POST', '/api/auth/login', { body: { email: fake, password: `senha-errada-${i}` } });
  const blocked = await req('POST', '/api/auth/login', { body: { email: fake, password: 'x-final' } });
  check('após muitas falhas -> 429', blocked.res.status === 429, blocked.res.status);

  const masked = `${fake[0]}•••@teste.invalid`;
  const failedRows = await prisma.auditLog.findMany({ where: { action: 'LOGIN_FAILED', createdAt: { gte: since }, details: { contains: masked } } });
  check('LOGIN_FAILED na trilha com e-mail mascarado e motivo', failedRows.length >= 1 && failedRows.every((r) => !r.details.includes(fake) && /inexistente/.test(r.details)),
    `linhas=${failedRows.length}`);
  check('IP da trilha não é mais 127.0.0.1 fixo', failedRows.every((r) => r.ipAddress && r.ipAddress !== '127.0.0.1'), failedRows[0]?.ipAddress);
  const blockRows = await prisma.auditLog.count({ where: { action: 'LOGIN_BLOCKED', createdAt: { gte: since }, details: { contains: masked } } });
  check('LOGIN_BLOCKED registrado uma única vez apesar das repetições', blockRows === 1, `linhas=${blockRows}`);

  // ---------- Etapa 4: logout ----------
  const A = creds.ADMIN;
  const lg = await req('POST', '/api/auth/login', { body: { email: A.email, password: A.password } });
  const cookie = (lg.res.headers.get('set-cookie') || '').split(';')[0];
  const out = await req('POST', '/api/auth/logout', { cookie });
  const admin = await prisma.user.findFirst({ where: { email: A.email.toLowerCase() } });
  const logoutRows = await prisma.auditLog.count({ where: { action: 'LOGOUT', userId: admin?.id, createdAt: { gte: since } } });
  check('LOGOUT na trilha', out.res.status === 200 && logoutRows >= 1, `status=${out.res.status} linhas=${logoutRows}`);

  // ---------- Etapas 5 e 8: webhook de portal ----------
  const code = `${TAG}-PORTAL`;
  const secret = crypto.randomBytes(32).toString('hex');
  const provider = await prisma.integrationProvider.create({ data: { code, name: `${TAG} Portal`, webhookSecret: secret, isActive: true } });
  const send = (payload) => {
    const raw = JSON.stringify({ providerCode: code, payload });
    const t = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
    return req('POST', '/api/webhooks/portal', { raw, headers: { 'X-Motoflow-Signature': `t=${t},v1=${v1}` } });
  };
  const phone = '4899' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  const w1 = await send({ externalId: `${TAG}-1`, name: `${TAG} Lead`, phone, email: 'lead1@teste.invalid', message: 'Tenho interesse', document: '52998224725' });
  check('webhook assinado aceito -> INGESTED', w1.res.status === 200 && w1.data?.status === 'INGESTED', `${w1.res.status} ${JSON.stringify(w1.data)?.slice(0, 120)}`);
  const accepted = await prisma.auditLog.count({ where: { action: 'WEBHOOK_ACCEPTED', entityId: code } });
  check('WEBHOOK_ACCEPTED na trilha', accepted >= 1, `linhas=${accepted}`);
  const sync = await prisma.syncLog.findFirst({ where: { providerId: provider.id, action: 'WEBHOOK_LEAD' } });
  check('SyncLog WEBHOOK_LEAD com payload mascarado', !!sync && !sync.requestPayload.includes(phone) && !sync.requestPayload.includes('lead1@teste.invalid') && !sync.requestPayload.includes('52998224725'),
    sync?.requestPayload?.slice(0, 120));
  const ext = await prisma.externalLead.findFirst({ where: { providerId: provider.id } });
  check('ExternalLead.rawPayload mascarado', !!ext && !ext.rawPayload.includes(phone) && !ext.rawPayload.includes('52998224725'), ext?.rawPayload?.slice(0, 120));

  const w2 = await send({ externalId: `${TAG}-2`, name: `${TAG} Sem contato` });
  check('lead sem telefone nem e-mail -> 422 (sem telefone inventado)', w2.res.status === 422, w2.res.status);
  const w3 = await send({ externalId: `${TAG}-3`, name: `${TAG} Só e-mail`, email: 'lead3@teste.invalid' });
  check('lead só com e-mail não é tratado como repetido', w3.res.status === 200 && w3.data?.status === 'INGESTED', `${w3.res.status} ${w3.data?.status}`);
  const noFake = await prisma.lead.count({ where: { phone: '(11) 99999-0000', createdAt: { gte: since } } });
  check('nenhum lead com telefone inventado', noFake === 0, noFake);
  const w4 = await send({ externalId: `${TAG}-1`, name: `${TAG} Lead`, phone });
  check('mesmo lead de novo -> DEDUPLICATED', w4.res.status === 200 && w4.data?.status === 'DEDUPLICATED', `${w4.res.status} ${w4.data?.status}`);
  const bad = await req('POST', '/api/webhooks/portal', { raw: JSON.stringify({ providerCode: code, payload: { phone } }), headers: { 'X-Motoflow-Signature': 't=1,v1=00' } });
  check('webhook com assinatura inválida -> 401', bad.res.status === 401, bad.res.status);

  // ---------- Limpeza ----------
  const exts = await prisma.externalLead.findMany({ where: { providerId: provider.id }, select: { internalLeadId: true } });
  const leadIds = exts.map((e) => e.internalLeadId).filter(Boolean);
  await prisma.systemAlert.deleteMany({ where: { entity: 'Lead', entityId: { in: leadIds } } });
  await prisma.lead.deleteMany({ where: { id: { in: leadIds } } });
  await prisma.integrationProvider.delete({ where: { id: provider.id } }); // cascata: ExternalLead e SyncLog

  console.log(`\n${pass} passed, ${fail} failed  (tag ${TAG})`);
  if (fail) process.exitCode = 1;
  await prisma.$disconnect();
})().catch(async (e) => { console.error('ERRO', e.message); process.exitCode = 1; await prisma.$disconnect(); });
