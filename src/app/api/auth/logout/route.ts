import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { prisma } from '@/lib/prisma';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/session';
import { withRequest } from '@/lib/request-context';
import { logAudit, extractClientIp } from '@/lib/audit';

// Logout revoga a sessão no servidor: incrementa sessionVersion, o que invalida
// todos os cookies antigos desse usuário, inclusive cópias feitas antes.
async function POST_handler(request: Request) {
  const cookieStore = await cookies();
  const payload = verifySessionToken(cookieStore.get(SESSION_COOKIE)?.value);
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
  cookieStore.delete(SESSION_COOKIE);
  return NextResponse.json({ success: true });
}

export const POST = withRequest(POST_handler);
