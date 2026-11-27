// Smoke + read-only security checks against production. Never prints passwords.
const fs = require('fs');
const BASE = process.env.BASE;
const CREDS = process.argv[2];
const creds = {};
for (const line of fs.readFileSync(CREDS, 'utf8').split('\n')) {
  const m = line.match(/^(\S+) \((\w+)\): (\S+)$/);
  if (m) creds[m[2]] = { email: m[1], password: m[3] }; // last line per role wins
}
let pass = 0, fail = 0;
const results = [];
function check(id, name, cond, extra = '') {
  if (cond) { pass++; results.push(`PASS ${id} ${name}`); }
  else { fail++; results.push(`FAIL ${id} ${name} ${extra}`); }
}
async function req(method, path, { cookie, body } = {}) {
  const res = await fetch(BASE + path, {
    method, redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.clone().json(); } catch {}
  return { status: res.status, data, res };
}
async function login(role) {
  const r = await req('POST', '/api/auth/login', { body: creds[role] && { email: creds[role].email, password: creds[role].password } });
  const set = r.res.headers.get('set-cookie') || '';
  return { status: r.status, cookie: set.split(';')[0] };
}
const noSecrets = (obj) => {
  const s = JSON.stringify(obj);
  return !/"(costs|chassis|renavam|plate|supplierId|passwordHash|apiKey|apiSecret|webhookSecret)"/.test(s);
};

(async () => {
  // A. Smoke
  const adm = await login('ADMIN');
  check('A1', 'login admin', adm.status === 200 && !!adm.cookie);
  const vend = await login('VENDEDOR');
  check('A1b', 'login vendedor', vend.status === 200);
  const dash = await req('GET', '/api/dashboard', { cookie: adm.cookie });
  check('A2', 'dashboard carrega (admin)', dash.status === 200, dash.status);
  const motos = await req('GET', '/api/motorcycles', { cookie: adm.cookie });
  check('A3', 'listagem de motos (admin)', motos.status === 200 && Array.isArray(motos.data), motos.status);
  const first = Array.isArray(motos.data) && motos.data[0];
  if (first) {
    const det = await req('GET', `/api/motorcycles/${first.id}`, { cookie: adm.cookie });
    check('A4', 'ficha da moto abre', det.status === 200, det.status);
  } else {
    check('A4', 'ficha da moto abre (sem motos cadastradas)', false, 'sem motos');
  }
  const pub = await req('GET', '/api/motorcycles?public=true');
  check('A5', 'vitrine (API pública) responde', pub.status === 200, pub.status);
  const home = await fetch(BASE + '/', { redirect: 'manual' });
  check('A5b', 'página da vitrine responde', home.status === 200, home.status);
  const fin = await req('GET', '/api/financial', { cookie: (await login('FINANCEIRO')).cookie });
  check('A7', 'financeiro consulta (read-only)', fin.status === 200, fin.status);

  // Nenhum 5xx nas rotas de leitura principais
  const reads = ['/api/motorcycles', '/api/dashboard', '/api/sales', '/api/people', '/api/services', '/api/leads', '/api/audit', '/api/financial'];
  const bad = [];
  for (const p of reads) {
    const r = await req('GET', p, { cookie: adm.cookie });
    if (r.status >= 500) bad.push(`${p}=${r.status}`);
  }
  check('A8', 'nenhum 5xx nas leituras principais', bad.length === 0, bad.join(' '));

  // C. Permissões e segurança (somente leitura)
  const vm = await req('GET', '/api/motorcycles', { cookie: vend.cookie });
  check('C1', 'vendedor sem custo/lucro na ficha', vm.status === 200 && Array.isArray(vm.data) && vm.data.every((m) => !m.costs || m.costs.length === 0));
  check('C2', 'vendedor sem acesso a financeiro (403)', (await req('GET', '/api/financial', { cookie: vend.cookie })).status === 403);
  check('C3', 'vendedor sem acesso a auditoria (403)', (await req('GET', '/api/audit', { cookie: vend.cookie })).status === 403);
  check('C4', 'anônimo sem acesso a dados internos (401)', (await req('GET', '/api/motorcycles')).status === 401);
  check('C5', 'anônimo sem acesso a usuários (401)', (await req('GET', '/api/users')).status === 401);
  check('C6', 'API pública sem custo/chassi/placa/segredos', pub.status === 200 && Array.isArray(pub.data) && pub.data.every(noSecrets), 'campo sensível exposto');
  check('C7', 'documentos sem acesso anônimo (401)', (await req('GET', '/api/documents')).status === 401);
  check('C8', 'portais sem segredos na resposta', (await req('GET', '/api/portals', { cookie: adm.cookie })).status === 200 && !JSON.stringify((await req('GET', '/api/portals', { cookie: adm.cookie })).data || {}).includes('apiKey"'));
  check('C9', 'rota /admin exige login', (await fetch(BASE + '/admin', { redirect: 'manual' })).status >= 300);

  // D. Webhook sem assinatura não aceito
  check('D1', 'webhook fiscal anônimo bloqueado', (await req('POST', '/api/fiscal', { body: { action: 'bank_webhook', txid: 'x' } })).status === 401);

  console.log(results.join('\n'));
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
})().catch((e) => { console.error('ERRO DE EXECUÇÃO:', e.message); process.exitCode = 2; });
