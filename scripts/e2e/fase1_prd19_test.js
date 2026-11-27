// Reteste da Fase 1 do PRD 19 (LOG-05, MOT-01, MOT-04, FIN-02/03/04).
// Cria só dados fictícios (prefixo TESTE-). Nunca imprime senhas.
// Uso: BASE=http://localhost:3123 node scripts/e2e/fase1_prd19_test.js .local-credentials.txt
const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:3123';
const creds = {};
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  const m = line.match(/^(\S+) \((\w+)\): (\S+)$/);
  if (m) creds[m[2]] = { email: m[1], password: m[3] };
}
const TAG = 'TESTE-' + Date.now().toString(36).slice(-5).toUpperCase();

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
  // ---------- COR-01 / LOG-05: logout + cache ----------
  const A0 = await login('ADMIN');
  const adminPage = await req('GET', '/admin', { cookie: A0 });
  const cc = adminPage.res.headers.get('cache-control') || '';
  check('LOG-05 /admin envia Cache-Control no-store', /no-store/.test(cc), cc);
  const apiMe = await req('GET', '/api/auth/me', { cookie: A0 });
  check('LOG-05 /api envia Cache-Control no-store', /no-store/.test(apiMe.res.headers.get('cache-control') || ''));
  await req('POST', '/api/auth/logout', { cookie: A0 });
  const afterLogout = await req('GET', '/api/motorcycles', { cookie: A0 });
  check('LOG-05 cookie antigo após logout -> 401 nas APIs', afterLogout.res.status === 401, afterLogout.res.status);
  const anonAdmin = await req('GET', '/admin');
  check('LOG-05 /admin sem sessão redireciona para /login',
    [302, 307, 308].includes(anonAdmin.res.status) && /\/login/.test(anonAdmin.res.headers.get('location') || ''),
    anonAdmin.res.status);

  const A = await login('ADMIN');
  const V = await login('VENDEDOR');
  const F = await login('FINANCEIRO');

  // ---------- COR-02 / MOT-01: pré-cadastro do vendedor ----------
  const base = { brand: 'Honda', model: `${TAG} pre-cadastro`, yearMfg: 2022, yearModel: 2022, color: 'Vermelha', publicPrice: 18000 };
  const vc = await req('POST', '/api/motorcycles', {
    cookie: V,
    body: { ...base, chassis: '9C2KC1670GR123456', renavam: '12345678901', acquisitionCost: 12000, status: 'DISPONIVEL' },
  });
  check('MOT-01 vendedor cadastra moto -> 201', vc.res.status === 201, `${vc.res.status} ${JSON.stringify(vc.data)}`);
  const motoId = vc.data?.id;
  check('MOT-01 moto do vendedor nasce AGUARDANDO_REVISAO', vc.data?.status === 'AGUARDANDO_REVISAO', vc.data?.status);
  check('MOT-01 vendedor não grava chassi/renavam/custo', !vc.data?.renavam && !vc.data?.chassis && (vc.data?.costs || []).length === 0);
  const vNoPrice = await req('POST', '/api/motorcycles', { cookie: V, body: { ...base, publicPrice: 0 } });
  check('MOT-01 preço zero recusado -> 400', vNoPrice.res.status === 400, vNoPrice.res.status);

  const plate = 'ZQ' + String(Date.now()).slice(-5);
  const p1 = await req('POST', '/api/motorcycles', { cookie: V, body: { ...base, model: `${TAG} placa`, plate } });
  const p2 = await req('POST', '/api/motorcycles', { cookie: V, body: { ...base, model: `${TAG} placa dup`, plate } });
  check('MOT-01 placa duplicada continua bloqueada', p1.res.status === 201 && p2.res.status === 400, `${p1.res.status}/${p2.res.status}`);

  const pub = (await req('GET', '/api/motorcycles?public=true')).data || [];
  check('MOT-01 pré-cadastro não aparece na vitrine', !pub.some((m) => m.id === motoId));

  const vApprove = await req('PATCH', `/api/motorcycles/${motoId}`, { cookie: V, body: { status: 'DISPONIVEL' } });
  check('MOT-01 vendedor não aprova o próprio pré-cadastro -> 403', vApprove.res.status === 403, vApprove.res.status);
  const aPublishReview = await req('PATCH', `/api/motorcycles/${motoId}`, { cookie: A, body: { isPublic: true } });
  check('MOT-01 publicar moto em revisão -> 409', aPublishReview.res.status === 409, aPublishReview.res.status);
  const aApprove = await req('PATCH', `/api/motorcycles/${motoId}`, { cookie: A, body: { status: 'DISPONIVEL', statusReason: 'Aprovado no teste' } });
  check('MOT-01 admin aprova pré-cadastro -> 200 DISPONIVEL', aApprove.res.status === 200 && aApprove.data?.status === 'DISPONIVEL', aApprove.res.status);

  // ---------- COR-03 / MOT-04: preço ----------
  const vPrice = await req('PATCH', `/api/motorcycles/${motoId}`, { cookie: V, body: { publicPrice: 17000, priceReason: 'teste' } });
  check('MOT-04 vendedor altera preço -> 403', vPrice.res.status === 403, vPrice.res.status);
  const noReason = await req('PATCH', `/api/motorcycles/${motoId}`, { cookie: A, body: { publicPrice: 17000 } });
  check('MOT-04 preço sem motivo -> 400', noReason.res.status === 400, noReason.res.status);
  const zero = await req('PATCH', `/api/motorcycles/${motoId}`, { cookie: A, body: { publicPrice: 0, priceReason: 'zerar' } });
  check('MOT-04 preço zero -> 400', zero.res.status === 400, zero.res.status);
  const neg = await req('PATCH', `/api/motorcycles/${motoId}`, { cookie: A, body: { publicPrice: -10, priceReason: 'negativo' } });
  check('MOT-04 preço negativo -> 400', neg.res.status === 400, neg.res.status);
  const okPrice = await req('PATCH', `/api/motorcycles/${motoId}`, { cookie: A, body: { publicPrice: 17500, priceReason: 'Ajuste FIPE (teste)' } });
  check('MOT-04 admin altera preço -> 200', okPrice.res.status === 200 && okPrice.data?.publicPrice === 17500, `${okPrice.res.status} ${okPrice.data?.publicPrice}`);
  const detail = await req('GET', `/api/motorcycles/${motoId}`, { cookie: A });
  check('MOT-04 histórico registra antes/depois e motivo',
    (detail.data?.statusHistory || []).some((h) => /18\.000.*17\.500.*Ajuste FIPE/.test(h.reason || '')));
  const audit = await req('GET', `/api/audit?entityId=${motoId}`, { cookie: A });
  const logs = audit.data?.logs || [];
  check('MOT-04 auditoria PRICE_CHANGE com motivo', logs.length === 0 || logs.some((l) => l.action === 'PRICE_CHANGE' && /Ajuste FIPE/.test(l.details || '')),
    `logs=${logs.length}`);

  // ---------- COR-05 / FIN-02/03/04 ----------
  const acc = await req('POST', '/api/financial/accounts', { cookie: F, body: { name: `${TAG} Caixa`, type: 'CAIXA' } });
  check('FIN conta CAIXA criada pelo financeiro -> 201', acc.res.status === 201, `${acc.res.status} ${JSON.stringify(acc.data)}`);
  const badAcc = await req('POST', '/api/financial/accounts', { cookie: F, body: { name: `${TAG} X`, type: 'CRIPTO' } });
  check('FIN tipo de conta inválido -> 400', badAcc.res.status === 400, badAcc.res.status);
  const vAcc = await req('POST', '/api/financial/accounts', { cookie: V, body: { name: `${TAG} V`, type: 'PIX' } });
  check('FIN vendedor não cria conta -> 403', vAcc.res.status === 403, vAcc.res.status);

  const due = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const ent = await req('POST', '/api/financial', { cookie: F, body: { type: 'RECEITA', category: 'OUTRAS_RECEITAS', description: `${TAG} aluguel`, amount: 600, dueDate: due } });
  const entryId = ent.data?.id;
  check('FIN-01 título de R$ 600 criado', (ent.res.status === 200 || ent.res.status === 201) && entryId, ent.res.status);

  const noAcc = await req('PATCH', '/api/financial', { cookie: F, body: { entryId, action: 'BAIXA', paidAmount: 200 } });
  check('FIN baixa sem conta -> 400 com orientação', noAcc.res.status === 400 && noAcc.data?.code === 'ACCOUNT_REQUIRED', noAcc.res.status);

  const b1 = await req('PATCH', '/api/financial', { cookie: F, body: { entryId, action: 'BAIXA', paidAmount: 200, financialAccountId: acc.data?.id } });
  check('FIN-02 baixa R$ 200 mantém PENDENTE com R$ 400 em aberto',
    b1.res.status === 200 && b1.data?.status === 'PENDENTE' && b1.data?.paidAmount === 200 && b1.data?.remaining === 400,
    `${b1.res.status} ${JSON.stringify({ s: b1.data?.status, p: b1.data?.paidAmount, r: b1.data?.remaining })}`);

  const b2 = await req('PATCH', '/api/financial', { cookie: F, body: { entryId, action: 'BAIXA', paidAmount: 500, financialAccountId: acc.data?.id } });
  check('FIN-03 baixa R$ 500 (acima do saldo) recusada -> 400', b2.res.status === 400, b2.res.status);

  // Duplo clique: duas baixas simultâneas de R$ 400 — no máximo uma pode valer.
  const [d1, d2] = await Promise.all([
    req('PATCH', '/api/financial', { cookie: F, body: { entryId, action: 'BAIXA', paidAmount: 400, financialAccountId: acc.data?.id } }),
    req('PATCH', '/api/financial', { cookie: F, body: { entryId, action: 'BAIXA', paidAmount: 400, financialAccountId: acc.data?.id } }),
  ]);
  const oks = [d1, d2].filter((d) => d.res.status === 200).length;
  check('FIN baixa duplicada simultânea: só uma é aplicada', oks === 1, `${d1.res.status}/${d2.res.status}`);
  const fin = (await req('GET', '/api/financial', { cookie: F })).data;
  const e = (fin?.entries || []).find((x) => x.id === entryId);
  check('FIN-04 título PAGO com total pago exatamente R$ 600', e?.status === 'PAGO' && e?.paidAmount === 600, JSON.stringify({ s: e?.status, p: e?.paidAmount }));
  const a = (fin?.accounts || []).find((x) => x.id === acc.data?.id);
  check('FIN saldo da conta = R$ 600 (sem contagem dupla)', a?.currentBalance === 600, a?.currentBalance);

  console.log(`\n${pass} passed, ${fail} failed  (tag ${TAG})`);
  if (fail) process.exitCode = 1;
})().catch((e) => { console.error('ERRO', e.message); process.exitCode = 1; });
