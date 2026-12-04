// Reteste da Fase 3 do PRD 19 (COR-07 endereço, COR-08 editar/arquivar, COR-09 filtros).
// Cria só dados fictícios (prefixo TESTE-). Nunca imprime senhas.
// Uso: BASE=http://localhost:3123 node scripts/e2e/fase3_prd19_test.js .local-credentials.txt
const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:3123';
const creds = {};
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  const m = line.match(/^(\S+) \((\w+)\): (\S+)$/);
  if (m) creds[m[2]] = { email: m[1], password: m[3] };
}
const TAG = 'TESTE-' + Date.now().toString(36).slice(-5).toUpperCase();
const rndPhone = () => '4896' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
function newCpf() {
  const n = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  const dv = (arr, w) => { const s = arr.reduce((a, d, i) => a + d * (w - i), 0); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
  n.push(dv(n, 10)); n.push(dv(n, 11));
  return n.join('');
}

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
  const F = await login('FINANCEIRO');
  const cpf = newCpf();

  // ---------- COR-07: endereço completo ----------
  const p = await req('POST', '/api/people', {
    cookie: V,
    body: {
      name: `${TAG} Cliente Endereço`, personType: 'PF', roles: 'CLIENTE', phone: rndPhone(), document: cpf,
      postalCode: '88010000', street: 'Rua Felipe Schmidt', number: '100', complement: 'Sala 2', neighborhood: 'Centro', city: 'Florianópolis', state: 'sc',
    },
  });
  check('COR-07 pessoa com endereço completo -> 201', p.res.status === 201, `${p.res.status} ${p.data?.error || ''}`);
  check('COR-07 endereço composto, CEP e UF normalizados',
    p.data?.address === 'Rua Felipe Schmidt, 100 - Sala 2' && p.data?.postalCode === '88010-000' && p.data?.state === 'SC',
    JSON.stringify({ a: p.data?.address, c: p.data?.postalCode, u: p.data?.state }));
  const badCep = await req('POST', '/api/people', { cookie: V, body: { name: `${TAG} CEP ruim`, phone: rndPhone(), postalCode: '123' } });
  check('COR-07 CEP inválido -> 400', badCep.res.status === 400, badCep.res.status);
  const badUf = await req('POST', '/api/people', { cookie: V, body: { name: `${TAG} UF ruim`, phone: rndPhone(), state: 'XX' } });
  check('COR-07 UF inválida -> 400', badUf.res.status === 400, badUf.res.status);
  const id = p.data?.id;

  const vView = (await req('GET', `/api/people/${id}`, { cookie: V })).data;
  check('COR-07 vendedor vê CPF mascarado', vView?.document && !vView.document.includes(cpf) && vView.document.endsWith(cpf.slice(-2)), vView?.document);
  const pub = await req('GET', '/api/motorcycles?public=true');
  check('COR-07 dados de pessoa não aparecem na vitrine', !JSON.stringify(pub.data || []).includes('Felipe Schmidt'));

  // ---------- COR-08: editar ----------
  const vEdit = await req('PATCH', `/api/people/${id}`, { cookie: V, body: { email: 'cliente@teste.invalid', number: '200', street: 'Rua Felipe Schmidt', complement: '' } });
  check('COR-08 vendedor edita contato/endereço -> 200', vEdit.res.status === 200 && vEdit.data?.address === 'Rua Felipe Schmidt, 200' && vEdit.data?.email === 'cliente@teste.invalid',
    `${vEdit.res.status} ${vEdit.data?.address}`);
  const vDoc = await req('PATCH', `/api/people/${id}`, { cookie: V, body: { document: newCpf() } });
  check('COR-08 vendedor não altera CPF -> 403', vDoc.res.status === 403, vDoc.res.status);
  const badDoc = await req('PATCH', `/api/people/${id}`, { cookie: F, body: { document: '111.111.111-11' } });
  check('COR-08 CPF inválido na edição -> 400', badDoc.res.status === 400, badDoc.res.status);
  const audit = (await req('GET', `/api/audit?action=PERSON_UPDATE`, { cookie: A })).data?.logs || [];
  const mine = audit.find((l) => l.entityId === id);
  check('COR-08 auditoria antes/depois sem CPF completo',
    audit.length === 0 || (mine && /address: .*100.* → .*200/.test(mine.details) && !mine.details.includes(cpf)),
    mine?.details?.slice(0, 160));

  // ---------- COR-08: arquivar ----------
  const vArch = await req('POST', `/api/people/${id}`, { cookie: V, body: { action: 'archive', reason: 'teste' } });
  check('COR-08 vendedor não arquiva -> 403', vArch.res.status === 403, vArch.res.status);
  const noReason = await req('POST', `/api/people/${id}`, { cookie: A, body: { action: 'archive' } });
  check('COR-08 arquivar sem motivo -> 400', noReason.res.status === 400, noReason.res.status);
  const arch = await req('POST', `/api/people/${id}`, { cookie: A, body: { action: 'archive', reason: 'Cadastro duplicado (teste)' } });
  check('COR-08 admin arquiva -> 200', arch.res.status === 200 && arch.data?.active === false, arch.res.status);
  const listV = (await req('GET', `/api/people?search=${encodeURIComponent(TAG)}`, { cookie: V })).data || [];
  check('COR-08 arquivado some da lista padrão', !listV.some((x) => x.id === id));
  const listA = (await req('GET', `/api/people?archived=true&search=${encodeURIComponent(TAG)}`, { cookie: A })).data || [];
  check('COR-08 admin consulta arquivados', listA.some((x) => x.id === id && x.active === false));
  const vGetArch = await req('GET', `/api/people/${id}`, { cookie: V });
  check('COR-08 vendedor não abre cadastro arquivado -> 404', vGetArch.res.status === 404, vGetArch.res.status);
  const unarch = await req('POST', `/api/people/${id}`, { cookie: A, body: { action: 'unarchive' } });
  check('COR-08 admin reativa -> 200', unarch.res.status === 200 && unarch.data?.active === true, unarch.res.status);

  // ---------- COR-09: filtros de negociação ----------
  const plate = 'TQ' + String(Date.now()).slice(-5).replace(/^(\d)/, 'A$1').slice(0, 5);
  const fullPlate = ('TQA' + String(Date.now()).slice(-4)).slice(0, 7);
  const mk = await req('POST', '/api/motorcycles', { cookie: A, body: { brand: 'Honda', model: `${TAG} filtro`, yearMfg: 2022, yearModel: 2022, color: 'Branca', publicPrice: 15000, plate: fullPlate } });
  const sale = await req('POST', '/api/sales', { cookie: V, body: { motorcycleId: mk.data?.id, customerName: `${TAG} Comprador Filtro`, customerPhone: rndPhone(), salePrice: 15000, paymentType: 'A_VISTA' } });
  check('preparo: venda para filtros criada', sale.res.status === 201, `${mk.res.status}/${sale.res.status} ${sale.data?.error || ''}`);
  const saleId = sale.data?.sale?.id;
  const today = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
  const q = async (qs) => ((await req('GET', `/api/sales?${qs}`, { cookie: A })).data || []);

  const byCustomer = await q(`customer=${encodeURIComponent(TAG + ' Comprador')}`);
  check('COR-09 filtro por cliente', byCustomer.length >= 1 && byCustomer.every((s) => s.customer.name.includes(TAG)), byCustomer.length);
  const byPlate = await q(`plate=${fullPlate.toLowerCase()}`);
  check('COR-09 filtro por placa', byPlate.length === 1 && byPlate[0].id === saleId, byPlate.length);
  const byType = await q(`type=A_VISTA&customer=${encodeURIComponent(TAG)}`);
  const byOtherType = await q(`type=FINANCIAMENTO&customer=${encodeURIComponent(TAG)}`);
  check('COR-09 filtro por tipo', byType.some((s) => s.id === saleId) && !byOtherType.some((s) => s.id === saleId));
  const byDate = await q(`from=${today}&to=${today}&customer=${encodeURIComponent(TAG)}`);
  const past = await q(`from=2000-01-01&to=2000-12-31&customer=${encodeURIComponent(TAG)}`);
  check('COR-09 filtro por data', byDate.some((s) => s.id === saleId) && past.length === 0, `${byDate.length}/${past.length}`);
  const sellerId = sale.data?.sale?.sellerId;
  const bySeller = await q(`sellerId=${sellerId}&customer=${encodeURIComponent(TAG)}`);
  check('COR-09 filtro por vendedor', bySeller.some((s) => s.id === saleId) && bySeller.every((s) => s.sellerId === sellerId));
  const junk = await req('GET', `/api/sales?type=DROP%20TABLE&from=ontem&sellerId=../../x`, { cookie: A });
  check('COR-09 filtros inválidos são ignorados sem erro', junk.res.status === 200, junk.res.status);

  // ---------- COR-07/09: contrato com endereço, troca e débitos ----------
  const buyerPhone = rndPhone();
  await req('POST', '/api/people', {
    cookie: A,
    body: { name: `${TAG} Comprador Contrato`, phone: buyerPhone, postalCode: '88015-100', street: 'Rua Bocaiúva', number: '50', neighborhood: 'Centro', city: 'Florianópolis', state: 'SC' },
  });
  const CHASSI = '9C2KC2200NR' + String(Date.now()).slice(-6);
  const mk2 = await req('POST', '/api/motorcycles', { cookie: A, body: { brand: 'Honda', model: `${TAG} contrato`, yearMfg: 2023, yearModel: 2023, color: 'Vermelha', publicPrice: 22000, chassis: CHASSI, renavam: '01234567890' } });
  const s3 = await req('POST', '/api/sales', {
    cookie: A,
    body: {
      motorcycleId: mk2.data?.id, customerName: `${TAG} Comprador Contrato`, customerPhone: buyerPhone, salePrice: 22000, paymentType: 'TROCA',
      tradeInAmount: 7000, tradeInBrand: 'Honda', tradeInModel: `${TAG} Biz`, tradeInYear: 2018, tradeInColor: 'Prata',
      tradeInOwnerName: `${TAG} Dono Anterior`, tradeInDebtsAmount: 450, tradeInDebtsDescription: 'IPVA 2026 em aberto',
    },
  });
  check('preparo: venda com troca para contrato', s3.res.status === 201, `${s3.res.status} ${s3.data?.error || ''}`);
  const sid = s3.data?.sale?.id;
  const cA = await req('POST', '/api/documents', { cookie: A, body: { type: 'CONTRATO_VENDA', saleId: sid } });
  const htmlA = cA.data?.document?.contentHtml || cA.data?.contentHtml || '';
  check('CONTRATO gerado (admin)', (cA.res.status === 200 || cA.res.status === 201) && htmlA.length > 100, cA.res.status);
  check('CONTRATO traz endereço completo do comprador', /Rua Bocaiúva, 50/.test(htmlA) && /Centro/.test(htmlA) && /CEP 88015-100/.test(htmlA));
  check('CONTRATO traz proprietário e débitos da troca', htmlA.includes(`${TAG} Dono Anterior`) && /IPVA 2026 em aberto/.test(htmlA) && /450/.test(htmlA));
  check('CONTRATO (admin) traz chassi e renavam', htmlA.includes(CHASSI) && htmlA.includes('01234567890'));
  const cV = await req('POST', '/api/documents', { cookie: V, body: { type: 'CONTRATO_VENDA', saleId: sid } });
  const htmlV = cV.data?.document?.contentHtml || cV.data?.contentHtml || '';
  check('CONTRATO (vendedor) com chassi/renavam completos (decisão 04/12)', htmlV.length > 100 && htmlV.includes(CHASSI) && htmlV.includes('01234567890'), cV.res.status);
  check('CONTRATO resposta não devolve a moto (JSON) com chassi/renavam', !JSON.stringify(cV.data?.motorcycle || {}).includes(CHASSI) && !JSON.stringify(cA.data?.motorcycle || {}).includes('renavam'));
  const docsV = JSON.stringify((await req('GET', `/api/documents?saleId=${sid}`, { cookie: V })).data || {});
  check('Documentos (vendedor): contrato traz chassi completo, mas a moto no JSON não', docsV.includes(`${TAG} contrato`) && docsV.includes(CHASSI) && !/"chassis"/.test(docsV));
  const docsA = JSON.stringify((await req('GET', `/api/documents?saleId=${sid}`, { cookie: A })).data || {});
  check("Documentos (admin): contrato com chassi completo", docsA.includes(CHASSI));

  // ---------- COR-10: emplacamento e documentos faltantes ----------
  const m10base = { brand: 'Honda', model: `${TAG} cor10`, yearMfg: 2021, yearModel: 2021, color: 'Cinza', publicPrice: 12000 };
  const badUf10 = await req('POST', '/api/motorcycles', { cookie: A, body: { ...m10base, plateState: 'XX' } });
  check('COR-10 UF de emplacamento inválida -> 400', badUf10.res.status === 400, badUf10.res.status);
  const badDoc10 = await req('POST', '/api/motorcycles', { cookie: A, body: { ...m10base, missingDocuments: ['RG'] } });
  check('COR-10 documento desconhecido -> 400', badDoc10.res.status === 400, badDoc10.res.status);
  const m10 = await req('POST', '/api/motorcycles', { cookie: V, body: { ...m10base, plateCity: 'São José', plateState: 'sc', missingDocuments: ['crlv', 'CHAVE_RESERVA'] } });
  check('COR-10 cadastro com município/UF e documentos faltantes',
    m10.res.status === 201 && m10.data?.plateCity === 'São José' && m10.data?.plateState === 'SC' && m10.data?.missingDocuments === '["CHAVE_RESERVA","CRLV"]',
    `${m10.res.status} ${JSON.stringify({ c: m10.data?.plateCity, u: m10.data?.plateState, d: m10.data?.missingDocuments })}`);
  const v10 = await req('PATCH', `/api/motorcycles/${m10.data?.id}`, { cookie: V, body: { missingDocuments: [] } });
  check('COR-10 vendedor não edita documentos -> 403', v10.res.status === 403, v10.res.status);
  const a10 = await req('PATCH', `/api/motorcycles/${m10.data?.id}`, { cookie: A, body: { missingDocuments: ['CRLV'], plateCity: 'Palhoça' } });
  check('COR-10 admin atualiza documentos e município',
    a10.res.status === 200 && a10.data?.missingDocuments === '["CRLV"]' && a10.data?.plateCity === 'Palhoça' && a10.data?.plateState === 'SC',
    `${a10.res.status} ${a10.data?.missingDocuments} ${a10.data?.plateCity}/${a10.data?.plateState}`);
  const pub10 = JSON.stringify((await req('GET', '/api/motorcycles?public=true')).data || []);
  check('COR-10 vitrine não expõe documentos faltantes', !pub10.includes('missingDocuments'));

  console.log(`\n${pass} passed, ${fail} failed  (tag ${TAG})`);
  if (fail) process.exitCode = 1;
})().catch((e) => { console.error('ERRO', e.message); process.exitCode = 1; });
