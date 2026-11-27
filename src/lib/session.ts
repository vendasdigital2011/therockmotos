// Signed session token: base64url(JSON payload) + "." + HMAC-SHA256 signature.
// The cookie only carries the user id and expiry; the user (role, active flag)
// is always re-read from the database, so role changes and deactivation take
// effect immediately and the cookie can't be edited to gain privileges.
import crypto from 'node:crypto';

export const SESSION_COOKIE = 'motoflow_session';
export const SESSION_MAX_AGE = 60 * 60 * 24 * 7; // 7 dias

interface SessionPayload {
  uid: string;
  v: number; // versão da sessão do usuário; confere com User.sessionVersion
  exp: number; // unix seconds
}

function getSecret(): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('SESSION_SECRET ausente ou curto (mínimo 32 caracteres). Configure no .env.');
  }
  return Buffer.from(secret);
}

function sign(data: string): string {
  return crypto.createHmac('sha256', getSecret()).update(data).digest('base64url');
}

export function createSessionToken(userId: string, sessionVersion: number): string {
  const payload: SessionPayload = {
    uid: userId,
    v: sessionVersion,
    exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE,
  };
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${data}.${sign(data)}`;
}

/**
 * Todos os valores de motoflow_session do cabeçalho Cookie. O navegador pode
 * mandar mais de um com o mesmo nome (caminhos diferentes, cookie antigo); o
 * leitor padrão pega só um, que pode ser o velho e inválido.
 */
export function sessionTokensFromCookieHeader(header: string | null | undefined): string[] {
  if (!header) return [];
  const out: string[] = [];
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    if (part.slice(0, i).trim() !== SESSION_COOKIE) continue;
    const value = part.slice(i + 1).trim();
    if (value) out.push(decodeURIComponent(value));
  }
  return out;
}

/** Sessões válidas (assinatura e validade), a mais recente primeiro. */
export function validSessionsFromCookieHeader(header: string | null | undefined): SessionPayload[] {
  return sessionTokensFromCookieHeader(header)
    .map((t) => verifySessionToken(t))
    .filter((p): p is SessionPayload => p !== null)
    .sort((a, b) => b.exp - a.exp);
}

// Caminhos onde um cookie de sessão antigo pode ter ficado guardado.
export const STALE_COOKIE_PATHS = ['/admin', '/api', '/api/auth', '/login'];

// Atenção: em rotas, NÃO misturar cookies().set/delete com estes cabeçalhos: o Next
// junta os cookies pelo nome e mantém só um. Login e logout usam apenas os cabeçalhos.

/** Set-Cookie da sessão (Path=/), escrito à mão para conviver com os limpadores. */
export function sessionSetCookieHeader(token: string): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const expires = new Date(Date.now() + SESSION_MAX_AGE * 1000).toUTCString();
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_MAX_AGE}; Expires=${expires}; HttpOnly; SameSite=Lax${secure}`;
}

/** Set-Cookie que apaga a sessão em Path=/. */
export function sessionClearCookieHeader(): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${secure}`;
}

/** Cabeçalhos Set-Cookie que apagam cópias antigas do cookie fora de Path=/. */
export function staleSessionCookieClearers(): string[] {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return STALE_COOKIE_PATHS.map(
    (path) => `${SESSION_COOKIE}=; Path=${path}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${secure}`
  );
}

export function verifySessionToken(token: string | undefined | null): SessionPayload | null {
  if (!token) return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const data = token.slice(0, dot);
  const signature = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(sign(data));
  if (signature.length !== expected.length || !crypto.timingSafeEqual(signature, expected)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString()) as SessionPayload;
    if (typeof payload.uid !== 'string' || typeof payload.exp !== 'number' || typeof payload.v !== 'number') return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: SESSION_MAX_AGE,
  };
}
