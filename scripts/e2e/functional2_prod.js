// Segunda bateria: autenticação, pessoas, venda com financiamento/troca, auditoria, integração.
// Somente dados fictícios com prefixo TESTE-. Nunca imprime senhas.
const fs = require('fs');
const BASE = process.env.BASE;
const creds = {};
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  const m = line.match(/^(\S+) \((\w+)\): (\S+)$/);
  if (m) creds[m[2]] = { email: m[1], password: m[3] };
}
const STAMP = Date.now().toString().slice(-7);
function newCpf() {
  const d = String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
  const d1 = (((d.split('').reduce((s, c, i) => s + Number(c) * (10 - i), 0)) * 10) % 11) % 10;
  const d2 = (((d.split('').concat([String(d1)]).reduce((s, c, i) => s + Number(c) * (11 - i), 0)) * 10) % 11) % 10;
  return d + d1 + d2;
}
const NEWCPF = newCpf();
const NEWPHONE = '4899' + String(Math.floor(Math.random()*1e7)).padStart(7,'0');
const TAG = 'TESTE-' + STAMP;
const results = [];
let pass = 0, fail = 0, obs = 0;
function rec(id, status, name, detail = '') {
  if (status === 'PASS') pass++; else if (status === 'FAIL') fail++; else obs++;
  results.push(`${status} ${id} ${name}${detail ? ' :: ' + detail : ''}`);
}
const check = (id, name, cond, detail = '') => rec(id, cond ? 'PASS' : 'FAIL', name, cond ? '' : detail);

async function req(method, path, { cookie, body } = {}) {
  const res = await fetch(BASE + path, {
    method, redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.clone().json(); } catch {}
  return { status: res.status, data, headers: res.headers };
}
async function login(role, password) {
  const c = creds[role];
  const r = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: c.email, password: password ?? c.password }),
  });
  return { status: r.status, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}

(async () => {
  const A = (await login('ADMIN')).cookie;

  // ---------- AUTENTICAÇÃO ----------
  // AUTH-003 primeiro: logar, sair e tentar o cookie antigo
  const vLogin = await login('VENDEDOR');
  const before = await req('GET', '/api/auth/me', { cookie: vLogin.cookie });
  await req('POST', '/api/auth/logout', { cookie: vLogin.cookie });
  const after = await req('GET', '/api/auth/me', { cookie: vLogin.cookie });
  check('AUTH-003', 'cookie antigo deixa de funcionar após logout', before.status === 200 && after.status === 401, `antes=${before.status} depois_do_logout=${after.status}`);

  // Sessão de vendedor usada nos demais testes: obtida DEPOIS do logout (que revoga todas as sessões do usuário)
  const V = (await login('VENDEDOR')).cookie;

  // AUTH-001: login registra sessão (auditoria LOGIN)
  const audLogin = await req('GET', '/api/audit?action=LOGIN&limit=5', { cookie: A });
  check('AUTH-001', 'login gera registro de auditoria', audLogin.status === 200 && (audLogin.data?.logs || []).length > 0, `status=${audLogin.status}`);

  // ---------- PESSOAS ----------
  const p1 = await req('POST', '/api/people', { cookie: V, body: { name: `${TAG} Cliente PF`, personType: 'PF', roles: 'CLIENTE', document: NEWCPF, phone: NEWPHONE, email: `${STAMP}@teste.invalid` } });
  check('PES-001', 'criar cliente PF válido', p1.status === 200 || p1.status === 201, `status=${p1.status} ${JSON.stringify(p1.data).slice(0, 120)}`);
  const p1id = p1.data?.id;
  const p2 = await req('POST', '/api/people', { cookie: V, body: { name: `${TAG} Duplicado`, personType: 'PF', roles: 'FORNECEDOR', document: NEWCPF, phone: '48999991002' } });
  check('PES-002', 'CPF/CNPJ duplicado é alertado e não duplica', p2.status === 400 && /cadastro/i.test(p2.data?.error || ''), `status=${p2.status} ${p2.data?.error || ''}`);
  const p3 = await req('POST', '/api/people', { cookie: V, body: { name: `${TAG} Doc invalido`, personType: 'PF', roles: 'CLIENTE', document: '11111111111', phone: '48999991003' } });
  rec('PES-003', p3.status === 400 ? 'PASS' : 'FAIL', 'CPF inválido (dígitos verificadores) é rejeitado', `status=${p3.status}`);
  const p4 = await req('POST', '/api/people', { cookie: V, body: { name: `${TAG} Mesma pessoa`, personType: 'PF', roles: 'FORNECEDOR', phone: NEWPHONE } });
  rec('PES-004', 'OBS', 'mesma pessoa com dois papéis', `status=${p4.status}: a API não tem fluxo de adicionar papel a cadastro existente`);
  const pv = await req('GET', '/api/people?search=' + encodeURIComponent(TAG), { cookie: V });
  const docVisible = Array.isArray(pv.data) ? pv.data.some((p) => p.document === NEWCPF) : false;
  rec('PES-005', 'OBS', 'documento pessoal mascarado para perfil sem acesso', `vendedor vê CPF completo: ${docVisible ? 'sim' : 'não'}`);
  if (docVisible) rec('PES-005b', 'FAIL', 'CPF completo exposto a vendedor (LGPD)', 'avaliar mascaramento');

  // ---------- VENDA COM FINANCIAMENTO E TROCA ----------
  const mv = await req('POST', '/api/motorcycles', { cookie: A, body: { plate: 'ZV' + STAMP.slice(-5), brand: 'Honda', model: `${TAG} Fin`, yearMfg: 2021, yearModel: 2021, color: 'Branca', mileage: 5000, publicPrice: 20000, status: 'DISPONIVEL' } });
  const mvid = mv.data?.id;
  if (mvid) {
    const sf = await req('POST', '/api/sales', { cookie: V, body: {
      motorcycleId: mvid, customerName: `${TAG} Financiado`, customerPhone: '48999991004',
      salePrice: 20000, paymentType: 'FINANCIAMENTO', entryAmount: 5000, financedAmount: 15000,
      tradeInAmount: 3000, tradeInPlate: 'ZX' + STAMP.slice(-5), tradeInBrand: 'Yamaha', tradeInModel: `${TAG} troca`, notes: TAG } });
    check('VEN-003', 'venda financiada cria negociação', sf.status === 200 || sf.status === 201, `status=${sf.status} ${JSON.stringify(sf.data).slice(0, 140)}`);
    const fin = await req('GET', '/api/financial', { cookie: A });
    const titles = Array.isArray(fin.data?.entries) ? fin.data.entries : (Array.isArray(fin.data) ? fin.data : []);
    const mine = titles.filter((t) => t.motorcycle?.id === mvid || t.motorcycleId === mvid);
    const sum = mine.reduce((s, t) => s + Number(t.amount || 0), 0);
    rec('VEN-003b', mine.length ? (Math.abs(sum - 20000) < 0.01 ? 'PASS' : 'FAIL') : 'OBS',
      'títulos da venda somam o valor negociado', mine.length ? `títulos=${mine.length} soma=${sum}` : 'nenhum título ligado à moto na listagem');
    const trade = mine.some((t) => /troca|entrada/i.test(`${t.category} ${t.description}`));
    rec('VEN-006', trade ? 'PASS' : 'FAIL', 'venda com troca gera entrada pendente', trade ? '' : `títulos ligados=${mine.length}, nenhum de troca`);
  }

  // ---------- AUDITORIA ----------
  // AUTH-006: alteração de preço deve ficar auditada com antes e depois
  const pm = await req('POST', '/api/motorcycles', { cookie: A, body: { plate: 'ZA' + STAMP.slice(-5), brand: 'Yamaha', model: `${TAG} Aud`, yearMfg: 2020, yearModel: 2020, color: 'Azul', mileage: 100, publicPrice: 10000, status: 'DISPONIVEL' } });
  const amid = pm.data?.id;
  if (amid) {
    await req('PATCH', `/api/motorcycles/${amid}`, { cookie: A, body: { publicPrice: 11000 } });
    const au = await req('GET', '/api/audit?entity=Motorcycle&limit=50', { cookie: A });
    const rows = (au.data?.logs || []).filter((r) => r.entityId === amid);
    const priceRow = rows.find((r) => /preço|price/i.test(`${r.action} ${r.details}`));
    check('AUTH-006', 'alteração de preço registra antes e depois na auditoria', !!priceRow && /10\.?000/.test(priceRow.details) && /11\.?000/.test(priceRow.details), `linhas=${rows.length} detalhe=${priceRow?.details?.slice(0, 120) || 'nenhum'}`);
    await req('DELETE', `/api/motorcycles/${amid}`, { cookie: A });
  }

  // ---------- INTEGRAÇÃO ----------
  const pr = await req('GET', '/api/portals', { cookie: A });
  const providers = Array.isArray(pr.data?.providers) ? pr.data.providers : (Array.isArray(pr.data) ? pr.data : []);
  const inactive = providers.find((p) => p.isActive === false);
  if (inactive) {
    const sync = await req('POST', '/api/portals', { cookie: A, body: { action: 'sync', providerId: inactive.id, motorcycleId: mvid } });
    rec('INT-002', sync.status >= 400 ? 'PASS' : 'FAIL', 'provedor inativo não reporta sucesso falso', `status=${sync.status} ${JSON.stringify(sync.data).slice(0, 100)}`);
  } else {
    rec('INT-002', 'OBS', 'provedor fora do ar', 'nenhum provedor inativo cadastrado para testar');
  }
  rec('INT-001', 'OBS', 'sincronização idempotente', 'exige credenciais reais de portal; não testado');

  // AUTH-002: tentativas erradas repetidas devem ser bloqueadas
  let blocked = 0, statuses = [];
  for (let i = 0; i < 12; i++) {
    const r = await login('VENDEDOR', 'senha-errada-' + i);
    statuses.push(r.status);
    if (r.status === 429) blocked++;
  }
  check('AUTH-002', 'tentativas erradas repetidas são bloqueadas', blocked > 0, `12 tentativas erradas, 429 em ${blocked}; status=${[...new Set(statuses)].join(',')}`);

  // AUTH-003: sessão deve morrer no logout
  // Limpeza: cancela títulos ligados ao TAG e arquiva motos
  if (mvid) await req('DELETE', `/api/motorcycles/${mvid}`, { cookie: A });

  console.log(`TAG=${TAG}`);
  console.log(results.join('\n'));
  console.log(`\n${pass} PASS, ${fail} FAIL, ${obs} OBS`);
  if (fail) process.exitCode = 1;
})().catch((e) => { console.error('ERRO DE EXECUÇÃO:', e.message); process.exitCode = 2; });
