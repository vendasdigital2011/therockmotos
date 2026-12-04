// Correções do reteste de 04/12/2026: chassi/Renavam no cadastro, endereço do
// comprador na venda e contrato completo (também quando gerado pelo vendedor).
// Cria só dados fictícios (prefixo TESTE-). Nunca imprime senhas.
// Uso: BASE=http://localhost:3123 node scripts/e2e/reteste_0412_test.js .local-credentials.txt
const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:3123';
const creds = {};
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  const m = line.match(/^(\S+) \((\w+)\): (\S+)$/);
  if (m) creds[m[2]] = { email: m[1], password: m[3] };
}
const TAG = 'TESTE-' + Date.now().toString(36).slice(-5).toUpperCase();
const rnd = (n) => String(Math.floor(Math.random() * 10 ** n)).padStart(n, '0');
// Chassi de teste com 17 caracteres válidos (sem I, O, Q).
const CHASSI = ('9C2TST' + Date.now().toString(36).toUpperCase().replace(/[IOQ]/g, '7') + rnd(6)).slice(0, 17);
const RENAVAM = rnd(11);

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
  const base = { brand: 'Honda', yearMfg: 2022, yearModel: 2022, color: 'Vermelha', publicPrice: 21000 };

  // ---------- Chassi e Renavam ----------
  const bad = await req('POST', '/api/motorcycles', { cookie: A, body: { ...base, model: `${TAG} chassi ruim`, chassis: '123' } });
  check('chassi inválido -> 400', bad.res.status === 400, bad.res.status);
  const badR = await req('POST', '/api/motorcycles', { cookie: A, body: { ...base, model: `${TAG} renavam ruim`, renavam: '12' } });
  check('Renavam inválido -> 400', badR.res.status === 400, badR.res.status);
  const m = await req('POST', '/api/motorcycles', { cookie: A, body: { ...base, model: `${TAG} com chassi`, chassis: CHASSI.toLowerCase(), renavam: RENAVAM } });
  check('admin cadastra moto com chassi e Renavam', m.res.status === 201 && m.data?.chassis === CHASSI && m.data?.renavam === RENAVAM,
    `${m.res.status} ${m.data?.error || ''}`);
  const dup = await req('POST', '/api/motorcycles', { cookie: A, body: { ...base, model: `${TAG} chassi dup`, chassis: CHASSI } });
  check('chassi repetido -> 400', dup.res.status === 400, dup.res.status);
  const vm = await req('POST', '/api/motorcycles', { cookie: V, body: { ...base, model: `${TAG} vendedor`, chassis: CHASSI, renavam: RENAVAM } });
  check('vendedor não grava chassi/Renavam (pré-cadastro)', vm.res.status === 201 && !vm.data?.renavam && !String(vm.data?.chassis || '').includes(CHASSI.slice(0, 8)),
    `${vm.res.status}`);
  const vPatch = await req('PATCH', `/api/motorcycles/${m.data?.id}`, { cookie: V, body: { chassis: CHASSI } });
  check('vendedor não edita chassi -> 403', vPatch.res.status === 403, vPatch.res.status);
  const newRen = rnd(11);
  const aPatch = await req('PATCH', `/api/motorcycles/${m.data?.id}`, { cookie: A, body: { renavam: newRen } });
  check('admin edita Renavam na ficha', aPatch.res.status === 200 && aPatch.data?.renavam === newRen, `${aPatch.res.status} ${aPatch.data?.error || ''}`);

  // ---------- Venda com endereço do comprador ----------
  const phone = '4895' + rnd(7);
  const sale = await req('POST', '/api/sales', {
    cookie: V,
    body: {
      motorcycleId: m.data?.id, customerName: `${TAG} Comprador`, customerPhone: phone, salePrice: 21000, paymentType: 'A_VISTA',
      customerPostalCode: '88015100', customerStreet: 'Rua Bocaiúva', customerNumber: '77', customerComplement: 'Casa 2',
      customerNeighborhood: 'Centro', customerCity: 'Florianópolis', customerState: 'sc',
    },
  });
  check('venda com endereço do comprador -> 201', sale.res.status === 201, `${sale.res.status} ${sale.data?.error || ''}`);
  const cust = sale.data?.customer;
  check('endereço gravado no cadastro do cliente', cust?.address === 'Rua Bocaiúva, 77 - Casa 2' && cust?.postalCode === '88015-100' && cust?.state === 'SC' && cust?.neighborhood === 'Centro',
    JSON.stringify(cust && { a: cust.address, c: cust.postalCode, u: cust.state }));
  const badCep = await req('POST', '/api/sales', { cookie: V, body: { motorcycleId: m.data?.id, customerName: `${TAG} X`, customerPhone: phone, salePrice: 1, paymentType: 'A_VISTA', customerPostalCode: '12' } });
  check('CEP do comprador inválido -> 400', badCep.res.status === 400, badCep.res.status);

  // ---------- Contrato gerado pelo vendedor ----------
  const doc = await req('POST', '/api/documents', { cookie: V, body: { type: 'CONTRATO_VENDA', saleId: sale.data?.sale?.id } });
  const html = doc.data?.contentHtml || '';
  check('contrato (vendedor) com chassi e Renavam completos', html.includes(CHASSI) && html.includes(newRen), doc.res.status);
  check('contrato com endereço completo do comprador', /Rua Bocaiúva, 77 - Casa 2/.test(html) && /CEP 88015-100/.test(html) && /Florianópolis - SC/.test(html));
  check('JSON do contrato não devolve a moto com chassi ao vendedor', !JSON.stringify(doc.data?.motorcycle || {}).includes(CHASSI));
  const list = (await req('GET', `/api/motorcycles/${m.data?.id}`, { cookie: V })).data;
  check('fora do contrato o vendedor continua sem Renavam e com chassi mascarado', !list?.renavam && !String(list?.chassis || '').includes(CHASSI));

  console.log(`\n${pass} passed, ${fail} failed  (tag ${TAG})`);
  if (fail) process.exitCode = 1;
})().catch((e) => { console.error('ERRO', e.message); process.exitCode = 1; });
