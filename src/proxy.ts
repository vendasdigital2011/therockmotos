import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { SESSION_COOKIE, sessionTokensFromCookieHeader, staleSessionCookieClearers, validSessionsFromCookieHeader } from './lib/session';
import { REQUEST_ID_HEADER, resolveRequestId } from './lib/request-context';

// First line of defense: pages under /admin need a validly signed session
// cookie, otherwise the browser is sent to /login. The API routes still check
// the session (and the user's role and active flag) on every request, so this
// is a convenience redirect, not the only check.
//
// Também cria o requestId de cada chamada de API (ou aceita o enviado pelo cliente,
// se for válido) e o repassa à rota e à resposta.
// Telas e respostas protegidas nunca podem ficar em cache (navegador, bfcache ou
// proxy intermediário): depois do logout, o botão Voltar não pode reexibir dados.
const NO_STORE = 'no-store, no-cache, must-revalidate, private, max-age=0';

function noStore(response: NextResponse) {
  response.headers.set('Cache-Control', NO_STORE);
  response.headers.set('Pragma', 'no-cache');
  response.headers.set('Expires', '0');
  return response;
}

export function proxy(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith('/api/')) {
    const requestId = resolveRequestId(request.headers.get(REQUEST_ID_HEADER));
    const headers = new Headers(request.headers);
    headers.set(REQUEST_ID_HEADER, requestId);
    const response = NextResponse.next({ request: { headers } });
    response.headers.set(REQUEST_ID_HEADER, requestId);
    return noStore(response);
  }

  // Aceita se QUALQUER cookie de sessão enviado for válido: o navegador pode
  // mandar um antigo junto com o novo, e ler só o primeiro gerava loop de login.
  const cookieHeader = request.headers.get('cookie');
  if (validSessionsFromCookieHeader(cookieHeader).length > 0) {
    return noStore(NextResponse.next());
  }

  const loginUrl = new URL('/login', request.url);
  const response = NextResponse.redirect(loginUrl);
  // Só limpa quando nenhum cookie é válido (nunca apaga um cookie bom).
  if (sessionTokensFromCookieHeader(cookieHeader).length > 0) {
    response.cookies.delete(SESSION_COOKIE);
    for (const c of staleSessionCookieClearers()) response.headers.append('Set-Cookie', c);
  }
  return noStore(response);
}

export const config = {
  matcher: ['/admin/:path*', '/api/:path*'],
};
