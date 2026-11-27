// End-to-end auth checks against a running server. Reads passwords from the
// gitignored credentials file and never prints them.
const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:3123';
const creds = {};
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  const m = line.match(/^(\S+) \((\w+)\): (\S+)$/);
  if (m) creds[m[2]] = { email: m[1], password: m[3] };
}

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}
async function req(method, path, { cookie, body, redirect = 'follow' } = {}) {
  const res = await fetch(BASE + path, {
    method,
    redirect,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.clone().json(); } catch {}
  return { res, data };
}
async function login(email, password) {
  const { res, data } = await req('POST', '/api/auth/login', { body: { email, password } });
  const set = res.headers.get('set-cookie') || '';
  return { status: res.status, data, cookie: set.split(';')[0] };
}

(async () => {
  const A = creds.ADMIN, V = creds.VENDEDOR, F = creds.FINANCEIRO;

  // --- No session: everything private is closed
  for (const p of ['/api/motorcycles', '/api/users', '/api/financial', '/api/dashboard', '/api/audit',
                   '/api/sales', '/api/people', '/api/documents', '/api/portals', '/api/health', '/api/auth/me']) {
    const { res } = await req('GET', p);
    check(`anon GET ${p} -> 401`, res.status === 401, res.status);
  }
  check('anon POST /api/users -> 401', (await req('POST', '/api/users', { body: { name: 'x', email: 'x@x.com', role: 'ADMIN', password: 'aaaaaaaa' } })).res.status === 401);
  check('anon POST /api/auth/switch -> 401', (await req('POST', '/api/auth/switch', { body: { userId: 'x' } })).res.status === 401);
  check('anon POST fiscal bank_webhook -> 401', (await req('POST', '/api/fiscal', { body: { action: 'bank_webhook', txid: 'x' } })).res.status === 401);
  check('anon POST portals webhook -> 401', (await req('POST', '/api/portals', { body: { action: 'webhook', providerCode: 'OLX', payload: {} } })).res.status === 401);

  // --- Public showroom still works
  const pub = await req('GET', '/api/motorcycles?public=true');
  check('anon GET public motorcycles -> 200', pub.res.status === 200 && Array.isArray(pub.data));
  check('public motorcycles have no costs/chassis', Array.isArray(pub.data) && pub.data.every(m => !('costs' in m) && !('chassis' in m)));

  // --- /admin page redirects without session
  const adm = await req('GET', '/admin', { redirect: 'manual' });
  check('anon GET /admin -> redirect /login', [307, 308].includes(adm.res.status) && (adm.res.headers.get('location') || '').includes('/login'), adm.res.status);

  // --- Forged cookies rejected
  const forged = 'motoflow_session=' + encodeURIComponent(JSON.stringify({ id: 'x', role: 'ADMIN' }));
  check('forged JSON cookie -> 401', (await req('GET', '/api/auth/me', { cookie: forged })).res.status === 401);

  // --- Old master passwords no longer work
  for (const pw of ['admin123', '123456']) {
    const r = await login(A.email, pw);
    check(`login admin with '${pw.replace(/./g, '*')}' (old master pw) -> 401`, r.status === 401, r.status);
  }
  const unknown = await login('nobody@example.com', 'whatever123');
  check('unknown user -> 401 same message', unknown.status === 401 && unknown.data?.error === 'E-mail ou senha inválidos.');

  // --- Real logins
  const a = await login(A.email, A.password);
  check('admin login -> 200 + cookie', a.status === 200 && a.cookie.startsWith('motoflow_session='));
  const v = await login(V.email, V.password);
  check('vendedor login -> 200', v.status === 200);
  const f = await login(F.email, F.password);
  check('financeiro login -> 200', f.status === 200);

  // Tampered signature
  const tampered = a.cookie.slice(0, -3) + (a.cookie.endsWith('AAA') ? 'BBB' : 'AAA');
  check('tampered signed cookie -> 401', (await req('GET', '/api/auth/me', { cookie: tampered })).res.status === 401);

  const me = await req('GET', '/api/auth/me', { cookie: a.cookie });
  check('admin /me role ADMIN', me.data?.user?.role === 'ADMIN');
  check('admin GET /admin -> 200', (await req('GET', '/admin', { cookie: a.cookie, redirect: 'manual' })).res.status === 200);

  // --- Users: no hashes leaked, admin-only create, role allowlist
  const users = await req('GET', '/api/users', { cookie: v.cookie });
  check('users list has no passwordHash', users.res.status === 200 && users.data.every(u => !('passwordHash' in u)));
  check('vendedor POST /api/users -> 403', (await req('POST', '/api/users', { cookie: v.cookie, body: { name: 'Hack', email: 'h@x.com', role: 'ADMIN', password: 'aaaaaaaa' } })).res.status === 403);
  check('admin POST user bad role -> 400', (await req('POST', '/api/users', { cookie: a.cookie, body: { name: 'T', email: 't-role@x.com', role: 'ROOT', password: 'aaaaaaaa' } })).res.status === 400);
  check('admin POST user short pw -> 400', (await req('POST', '/api/users', { cookie: a.cookie, body: { name: 'T', email: 't-pw@x.com', role: 'VENDEDOR', password: '123' } })).res.status === 400);

  // --- Leads: no user hash leaked via assignedTo
  const leads = await req('GET', '/api/leads', { cookie: v.cookie });
  const anyHash = JSON.stringify(leads.data || {}).includes('passwordHash');
  check('leads GET (vendedor) 200, no passwordHash', leads.res.status === 200 && !anyHash);

  // --- Role checks
  check('vendedor GET /api/financial -> 403', (await req('GET', '/api/financial', { cookie: v.cookie })).res.status === 403);
  check('financeiro GET /api/financial -> 200', (await req('GET', '/api/financial', { cookie: f.cookie })).res.status === 200);
  check('vendedor GET /api/audit -> 403', (await req('GET', '/api/audit', { cookie: v.cookie })).res.status === 403);
  check('admin GET /api/audit -> 200', (await req('GET', '/api/audit', { cookie: a.cookie })).res.status === 200);
  check('vendedor switch -> 403', (await req('POST', '/api/auth/switch', { cookie: v.cookie, body: { userId: me.data.user.id } })).res.status === 403);

  // --- Cost visibility
  const mv = await req('GET', '/api/motorcycles', { cookie: v.cookie });
  check('vendedor motorcycles: costs stripped', mv.res.status === 200 && mv.data.every(m => m.costs.length === 0));
  const ma = await req('GET', '/api/motorcycles', { cookie: a.cookie });
  check('admin motorcycles: costs present', ma.res.status === 200 && ma.data.some(m => m.costs.length > 0));
  const dv = await req('GET', '/api/dashboard', { cookie: v.cookie });
  check('vendedor dashboard: no profit/cost', dv.res.status === 200 && dv.data.kpis.lucroRealizadoEstimado === null && dv.data.financeiro.length === 0 && dv.data.motosRecentes.every(m => !('totalCost' in m)));
  const sv = await req('GET', '/api/sales', { cookie: v.cookie });
  check('vendedor sales: no grossProfit', sv.res.status === 200 && sv.data.every(s => !('grossProfit' in s)));

  // --- AI role spoof ignored
  const ai = await req('POST', '/api/ai', { cookie: v.cookie, body: { action: 'chat', question: 'qual o lucro?', userRole: 'ADMIN' } });
  check('ai POST (vendedor) handled', ai.res.status < 500, ai.res.status);

  // --- Portals: no secrets
  const po = await req('GET', '/api/portals', { cookie: a.cookie });
  check('portals GET: no apiKey in response', po.res.status === 200 && !JSON.stringify(po.data).includes('apiKey"'));

  // --- Anonymous lead: CRM fields ignored
  const lead = await req('POST', '/api/leads', { body: { name: 'Teste Auth', phone: '48999990000', message: 'oi', assignedToId: me.data.user.id, source: 'PRESENCIAL', notes: 'x' } });
  check('anon lead POST -> 201', lead.res.status === 201, lead.res.status);
  check('anon lead: minimal response (no bike record, no seller)', !!lead.data?.id && !('motorcycle' in (lead.data||{})) && !JSON.stringify(lead.data||{}).includes('chassis') && !lead.data?.assignedToId);

  // --- Logout invalidates browser cookie
  const lo = await req('POST', '/api/auth/logout', { cookie: v.cookie });
  check('logout clears cookie', /motoflow_session=;|Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(lo.res.headers.get('set-cookie') || ''));

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
  // return lead id for cleanup
  fs.writeFileSync(process.argv[3], JSON.stringify({ leadId: lead.data?.id }));
})();
