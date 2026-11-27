import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { prisma } from './prisma';
import { validSessionsFromCookieHeader } from './session';
import { logError, logWarn } from './logger';

export type UserRole = 'ADMIN' | 'GERENTE' | 'VENDEDOR' | 'FINANCEIRO' | 'ESTOQUE';

export const USER_ROLES: readonly UserRole[] = ['ADMIN', 'GERENTE', 'VENDEDOR', 'FINANCEIRO', 'ESTOQUE'];

export interface UserSession {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  branchName?: string;
}

// Returns the logged-in user from a verified session cookie, or null.
// Never falls back to another user.
function findActiveUser(id: string) {
  return prisma.user.findFirst({ where: { id, active: true }, include: { branch: true } });
}

export async function getCurrentUser(): Promise<UserSession | null> {
  // Outside the try: during prerendering cookies() rejects on purpose so Next
  // marks the route dynamic; swallowing that would hide the signal.
  const headerStore = await headers();
  // O navegador pode mandar mais de um cookie de sessão; vale o primeiro que for
  // atual (mais recente primeiro), não só o que o leitor padrão escolheria.
  const sessions = validSessionsFromCookieHeader(headerStore.get('cookie'));
  if (sessions.length === 0) return null;

  try {
    let user: Awaited<ReturnType<typeof findActiveUser>> = null;
    for (const payload of sessions) {
      const candidate = await findActiveUser(payload.uid);
      // Sessão revogada (logout) ou de versão antiga: não vale mais.
      if (candidate && payload.v === candidate.sessionVersion) {
        user = candidate;
        break;
      }
      // Etapa 4: assinatura válida mas sessão recusada. Vai para o log (não para a trilha),
      // porque cada tela aberta com cookie antigo repete a chamada.
      logWarn('Sessão rejeitada', { userId: payload.uid, reason: candidate ? 'sessão revogada (logout)' : 'usuário inativo ou removido' });
    }
    if (!user) return null;

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role as UserRole,
      branchName: user.branch?.name,
    };
  } catch (error) {
    logError('Falha ao validar sessão:', error);
    return null;
  }
}

/**
 * Guard for API route handlers.
 *
 *   const auth = await requireUser(['ADMIN', 'FINANCEIRO']);
 *   if (auth instanceof NextResponse) return auth;
 *   const user = auth;
 *
 * No roles = any logged-in user. Returns 401 without a session, 403 for a
 * role that isn't allowed.
 */
export async function requireUser(roles?: readonly UserRole[]): Promise<UserSession | NextResponse> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Não autenticado' }, { status: 401 });
  }
  if (roles && !roles.includes(user.role)) {
    return NextResponse.json({ error: 'Acesso negado para o seu perfil.' }, { status: 403 });
  }
  return user;
}

// Verifica se o usuário tem permissão para visualizar custos e margem
export function canViewFinancialCosts(role: string): boolean {
  return role === 'ADMIN' || role === 'GERENTE' || role === 'FINANCEIRO';
}
