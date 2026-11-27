// Venda com troca (PRD 19 COR-04). Rodar: node --test scripts/tests/sale-rules.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTradeIn, computeSettlement, normalizePlate, isValidPlate } from '../../src/lib/sale-rules.ts';

const full = {
  paymentType: 'TROCA',
  tradeInAmount: 8000,
  tradeInBrand: 'Yamaha',
  tradeInModel: 'Factor 150',
  tradeInYear: 2019,
  tradeInColor: 'Azul',
  tradeInMileage: 31000,
  tradeInPlate: 'abc-1d23',
};

test('venda sem troca não exige dados de troca', () => {
  assert.deepEqual(parseTradeIn({ paymentType: 'A_VISTA' }), { ok: true, tradeIn: null });
});

test('troca completa é aceita e a placa é normalizada', () => {
  const r = parseTradeIn(full, 2026);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.tradeIn?.plate, 'ABC1D23');
    assert.equal(r.tradeIn?.amount, 8000);
    assert.equal(r.tradeIn?.debtsAmount, 0);
  }
});

test('troca sem placa é aceita (pré-cadastro)', () => {
  const r = parseTradeIn({ ...full, tradeInPlate: '' }, 2026);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.tradeIn?.plate, null);
});

test('sem marca, cor ou ano: erro explicando o que falta (nada inventado)', () => {
  const r = parseTradeIn({ ...full, tradeInBrand: '', tradeInColor: undefined, tradeInYear: '' }, 2026);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /marca.*ano.*cor/);
});

test('troca sem valor de avaliação é recusada', () => {
  const r = parseTradeIn({ ...full, tradeInAmount: 0 }, 2026);
  assert.equal(r.ok, false);
});

test('ano, placa, km e débitos inválidos são recusados', () => {
  assert.equal(parseTradeIn({ ...full, tradeInYear: 1900 }, 2026).ok, false);
  assert.equal(parseTradeIn({ ...full, tradeInYear: 2030 }, 2026).ok, false);
  assert.equal(parseTradeIn({ ...full, tradeInPlate: 'XX12' }, 2026).ok, false);
  assert.equal(parseTradeIn({ ...full, tradeInMileage: -5 }, 2026).ok, false);
  assert.equal(parseTradeIn({ ...full, tradeInDebtsAmount: -1 }, 2026).ok, false);
});

test('diferença = preço − troca − desconto', () => {
  const r = computeSettlement(20000, 8000, 500);
  assert.deepEqual(r, { ok: true, settlement: { netPrice: 19500, tradeInValue: 8000, cashAmount: 11500 } });
});

test('troca maior que o preço líquido é recusada', () => {
  assert.equal(computeSettlement(10000, 9800, 500).ok, false);
});

test('desconto negativo ou maior que o preço é recusado', () => {
  assert.equal(computeSettlement(10000, 0, -1).ok, false);
  assert.equal(computeSettlement(10000, 0, 10000).ok, false);
});

test('placas antigas e Mercosul', () => {
  assert.equal(isValidPlate(normalizePlate('abc-1234')!), true);
  assert.equal(isValidPlate(normalizePlate('BRA2E19')!), true);
  assert.equal(isValidPlate('AB12345'), false);
});
