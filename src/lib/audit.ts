import { prisma } from './prisma';
import { logError } from './logger';
import { trustedClientIp } from './rate-limit';
export { maskEmailForAudit } from './log-sanitize';

export interface AuditLogParams {
  userId?: string | null;
  action: string; // PRICE_CHANGE, STATUS_CHANGE, COST_ADD, SALE_CREATE, SALE_CANCEL, FINANCIAL_BAIXA, LOGIN, LOGIN_FAILED, LOGIN_BLOCKED, LOGOUT, WEBHOOK_ACCEPTED, WEBHOOK_REJECTED, ...
  entity: string; // Motorcycle, MotorcycleCost, Sale, FinancialEntry, Lead, DocumentContract, User, PortalWebhook, ...
  entityId?: string | null;
  details: string;
  ipAddress?: string | null;
}

// Limite do texto de detalhe: a trilha não é lugar de payload inteiro.
const MAX_DETAILS = 4000;

/**
 * Registra um evento na trilha de auditoria (PRD 10).
 * Não bloqueia a operação de negócio: se o banco falhar, o evento completo vai
 * para o log estruturado (sanitizado) com o requestId, para não se perder.
 */
export async function logAudit(params: AuditLogParams): Promise<void> {
  const event = {
    userId: params.userId || null,
    action: params.action,
    entity: params.entity,
    entityId: params.entityId || null,
    details: params.details.length > MAX_DETAILS ? `${params.details.slice(0, MAX_DETAILS)}… [truncado]` : params.details,
    ipAddress: params.ipAddress || 'unknown',
  };
  try {
    await prisma.auditLog.create({ data: event });
  } catch (error) {
    logError('Falha ao registrar AuditLog; evento preservado no log', error, { audit: event });
  }
}

/**
 * IP do cliente para auditoria. Usa a mesma regra do limite de tentativas
 * (último valor de X-Forwarded-For, que é o adicionado pelo proxy da Vercel),
 * porque o primeiro valor pode ser enviado pelo próprio cliente.
 */
export function extractClientIp(request: Request): string {
  return trustedClientIp(request);
}
