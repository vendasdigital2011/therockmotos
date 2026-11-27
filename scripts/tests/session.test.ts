// Sessão com cookies duplicados. Rodar: node --test scripts/tests/session.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';
const s = await import('../../src/lib/session.ts');

test('lê todos os motoflow_session do cabeçalho, ignorando outros cookies', () => {
  const h = 'a=1; motoflow_session=velho; b=2; motoflow_session=novo';
  assert.deepEqual(s.sessionTokensFromCookieHeader(h), ['velho', 'novo']);
  assert.deepEqual(s.sessionTokensFromCookieHeader(null), []);
});

test('cookie antigo inválido antes do novo: a sessão válida é encontrada', () => {
  const good = s.createSessionToken('u1', 3);
  const h = `motoflow_session=lixo.assinatura; motoflow_session=${good}`;
  const valid = s.validSessionsFromCookieHeader(h);
  assert.equal(valid.length, 1);
  assert.equal(valid[0].uid, 'u1');
  assert.equal(valid[0].v, 3);
});

test('dois cookies válidos: o mais recente vem primeiro', async () => {
  const old = s.createSessionToken('u1', 1);
  await new Promise((r) => setTimeout(r, 1100));
  const fresh = s.createSessionToken('u1', 2);
  const valid = s.validSessionsFromCookieHeader(`motoflow_session=${old}; motoflow_session=${fresh}`);
  assert.equal(valid[0].v, 2);
});

test('nenhum válido: lista vazia', () => {
  assert.deepEqual(s.validSessionsFromCookieHeader('motoflow_session=x; motoflow_session=y.z'), []);
});

test('limpadores apagam caminhos antigos, nunca Path=/', () => {
  const c = s.staleSessionCookieClearers();
  assert.ok(c.length >= 3);
  assert.ok(c.every((x: string) => /Max-Age=0/.test(x) && !/Path=\/;/.test(x)));
  assert.ok(c.some((x: string) => x.includes('Path=/admin;')));
});
