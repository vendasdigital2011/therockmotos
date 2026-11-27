// Regras de moto (PRD 19 COR-02/COR-03). Rodar: node --test scripts/tests/motorcycle-rules.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePublicPrice, maskTail, redactMotoForRole, isManager, MAX_PUBLIC_PRICE } from '../../src/lib/motorcycle-rules.ts';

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
