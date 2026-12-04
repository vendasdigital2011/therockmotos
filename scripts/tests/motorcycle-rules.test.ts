// Regras de moto (PRD 19 COR-02/COR-03). Rodar: node --test scripts/tests/motorcycle-rules.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePublicPrice, maskTail, redactMotoForRole, isManager, MAX_PUBLIC_PRICE,
  parseMissingDocuments, missingDocumentsList, parsePlateLocation,
} from '../../src/lib/motorcycle-rules.ts';

test('COR-10 documentos faltantes: normaliza, remove repetidos e ordena', () => {
  assert.deepEqual(parseMissingDocuments(['crlv', 'CHAVE_RESERVA', 'CRLV']), { ok: true, json: '["CHAVE_RESERVA","CRLV"]' });
  assert.deepEqual(parseMissingDocuments('["MANUAL"]'), { ok: true, json: '["MANUAL"]' });
  assert.deepEqual(parseMissingDocuments([]), { ok: true, json: null });
  assert.deepEqual(parseMissingDocuments(undefined), { ok: true, json: null });
});

test('COR-10 documento desconhecido ou formato inválido é recusado', () => {
  assert.equal(parseMissingDocuments(['RG']).ok, false);
  assert.equal(parseMissingDocuments('não é json').ok, false);
  assert.equal(parseMissingDocuments({ a: 1 }).ok, false);
});

test('COR-10 leitura tolerante da lista salva', () => {
  assert.deepEqual(missingDocumentsList('["CRLV"]'), ['CRLV']);
  assert.deepEqual(missingDocumentsList('quebrado'), []);
  assert.deepEqual(missingDocumentsList(null), []);
});

test('COR-10 município/UF de emplacamento', () => {
  assert.deepEqual(parsePlateLocation(' Florianópolis ', 'sc'), { ok: true, city: 'Florianópolis', state: 'SC' });
  assert.deepEqual(parsePlateLocation('', ''), { ok: true, city: null, state: null });
  assert.equal(parsePlateLocation('X', 'XX').ok, false);
});

test('preço válido é aceito e arredondado em centavos', () => {
  assert.deepEqual(parsePublicPrice(15500), { ok: true, price: 15500 });
  assert.deepEqual(parsePublicPrice('15500,456'), { ok: true, price: 15500.46 });
});

test('preço zero, negativo, vazio, texto e acima do limite é recusado', () => {
  for (const bad of [0, -1, '', null, undefined, 'abc', MAX_PUBLIC_PRICE + 1, Number.NaN, Infinity]) {
    const r = parsePublicPrice(bad);
    assert.equal(r.ok, false, `entrada: ${String(bad)}`);
  }
});

test('só ADMIN e GERENTE são gestores (aprovam, alteram preço, publicam)', () => {
  assert.equal(isManager('ADMIN'), true);
  assert.equal(isManager('GERENTE'), true);
  for (const r of ['VENDEDOR', 'FINANCEIRO', 'ESTOQUE', '']) assert.equal(isManager(r), false);
});

test('chassi mascarado mantém só os 4 últimos', () => {
  assert.equal(maskTail('9C2KC1670GR123456'), '•••••••••••••3456');
  assert.equal(maskTail(null), null);
  assert.equal(maskTail('123'), '•••');
});

test('perfil sem acesso a custo não recebe custo, renavam, chassi completo nem documento do fornecedor', () => {
  const moto = {
    id: 'm1',
    costs: [{ amount: 1000 }],
    chassis: '9C2KC1670GR123456',
    renavam: '12345678901',
    supplier: { id: 's1', name: 'Fornecedor', tradeName: null, document: '12345678000199', phone: '48999999999' },
  };
  const red = redactMotoForRole(moto, false);
  assert.deepEqual(red.costs, []);
  assert.equal(red.renavam, null);
  assert.equal(red.chassis, '•••••••••••••3456');
  assert.equal((red.supplier as any).document, undefined);
  assert.equal((red.supplier as any).phone, undefined);
});

test('perfil com acesso a custo recebe a moto inalterada', () => {
  const moto = { id: 'm1', costs: [{ amount: 1 }], chassis: 'ABC12345', renavam: '1' };
  assert.equal(redactMotoForRole(moto, true), moto);
});

// Reteste 04/12: chassi e Renavam no cadastro
import { parseChassis, parseRenavam } from '../../src/lib/motorcycle-rules.ts';

test('chassi válido é normalizado (maiúsculas, sem espaços/pontos)', () => {
  assert.deepEqual(parseChassis(' 9c2kc2200nr 123456 '), { ok: true, chassis: '9C2KC2200NR123456' });
  assert.deepEqual(parseChassis(''), { ok: true, chassis: null });
});

test('chassi com tamanho errado ou com I/O/Q é recusado', () => {
  assert.equal(parseChassis('9C2KC2200NR12345').ok, false);
  assert.equal(parseChassis('9C2KC2200NR1234567').ok, false);
  assert.equal(parseChassis('9C2KC2200NR12345O').ok, false);
});

test('Renavam com 9 a 11 dígitos; outros tamanhos recusados', () => {
  assert.deepEqual(parseRenavam('0123.456.789-0'), { ok: true, renavam: '01234567890' });
  assert.deepEqual(parseRenavam('123456789'), { ok: true, renavam: '123456789' });
  assert.equal(parseRenavam('12345').ok, false);
  assert.deepEqual(parseRenavam(null), { ok: true, renavam: null });
});
