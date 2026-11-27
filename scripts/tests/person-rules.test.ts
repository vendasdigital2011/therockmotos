// Pessoa (PRD 19 COR-07/COR-08). Rodar: node --test scripts/tests/person-rules.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeAddress, splitAddress, normalizeCep, normalizeUf, describeChanges } from '../../src/lib/person-rules.ts';

test('splitAddress desfaz composeAddress (ida e volta)', () => {
  for (const [s, n, c] of [['Rua das Flores', '123', 'Apto 4'], ['Av. Beira-Mar Norte', '1000', ''], ['Servidão A', '', '']]) {
    const parts = splitAddress(composeAddress(s, n, c));
    assert.deepEqual(parts, { street: s, number: n, complement: c });
  }
  assert.deepEqual(splitAddress('Endereço livre antigo'), { street: 'Endereço livre antigo', number: '', complement: '' });
  assert.deepEqual(splitAddress(null), { street: '', number: '', complement: '' });
});

test('endereço junta logradouro, número e complemento', () => {
  assert.equal(composeAddress('Rua das Flores', '123', 'Apto 4'), 'Rua das Flores, 123 - Apto 4');
  assert.equal(composeAddress('Rua das Flores', '', ''), 'Rua das Flores, s/n');
  assert.equal(composeAddress('', '123', ''), null);
});

test('CEP normalizado ou marcado como inválido', () => {
  assert.equal(normalizeCep('88010000'), '88010-000');
  assert.equal(normalizeCep('88010-000'), '88010-000');
  assert.equal(normalizeCep('123'), 'INVALIDO');
  assert.equal(normalizeCep(''), null);
});

test('UF válida em maiúsculas; inexistente é inválida', () => {
  assert.equal(normalizeUf('sc'), 'SC');
  assert.equal(normalizeUf('XX'), 'INVALIDO');
  assert.equal(normalizeUf(undefined), null);
});

test('antes/depois lista só o que mudou, com documento e telefone mascarados', () => {
  const before = { name: 'Ana', phone: '48999990011', document: '52998224725', city: null };
  const after = { name: 'Ana Souza', phone: '48999990022', document: '52998224725', city: 'Florianópolis' };
  const ch = describeChanges(before, after);
  assert.deepEqual(ch, [
    'name: Ana → Ana Souza',
    'phone: ••••11 → ••••22',
    'city: (vazio) → Florianópolis',
  ]);
  assert.ok(!ch.join(' ').includes('52998224725'));
});

test('documento alterado aparece mascarado', () => {
  const ch = describeChanges({ document: '52998224725' }, { document: '11144477735' });
  assert.equal(ch[0], 'document: •••••••••25 → •••••••••35');
});
