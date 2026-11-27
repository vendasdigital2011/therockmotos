import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { sessionClearCookieHeader, staleSessionCookieClearers, validSessionsFromCookieHeader } from '@/lib/session';
import { withRequest } from '@/lib/request-context';
import { logAudit, extractClientIp } from '@/lib/audit';

// Logout revoga a sessão no servidor: incrementa sessionVersion, o que invalida
// todos os cookies antigos desse usuário, inclusive cópias feitas antes.
async function POST_handler(request: Request) {
  // Revoga a sessão do usuário de qualquer cookie válido enviado (pode haver mais de um).
  const payload = validSessionsFromCookieHeader(request.headers.get('cookie'))[0];
  if (payload) {
    const revoked = await prisma.user
      .update({ where: { id: payload.uid }, data: { sessionVersion: { increment: 1 } }, select: { id: true, name: true } })
      .catch(() => null); // usuário já removido: apenas limpa o cookie
    if (revoked) {
      await logAudit({
        userId: revoked.id,
        action: 'LOGOUT',
        entity: 'User',
        entityId: revoked.id,
        details: `Logout de ${revoked.name}; todas as sessões abertas desse usuário foram encerradas.`,
        ipAddress: extractClientIp(request),
      });
    }
  }
  const res = NextResponse.json({ success: true });
  for (const c of staleSessionCookieClearers()) res.headers.append('Set-Cookie', c);
  res.headers.append('Set-Cookie', sessionClearCookieHeader());
  return res;
}

export const POST = withRequest(POST_handler);
