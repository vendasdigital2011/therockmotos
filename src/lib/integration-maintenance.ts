// Etapas 6 e 8 dos logs: payloads de integração mascarados, retenção e nova
// tentativa de retirada de anúncio de moto vendida.
import { prisma } from './prisma';
export { maskPayloadForStorage } from './log-sanitize';
import { logAudit } from './audit';
import { logError, logInfo } from './logger';
import { syncListingToPortal } from './portal-adapters';
import { publicMessage } from './errors';

/** Dias que o payload bruto de lead externo fica guardado (depois vira null). */
export const RAW_PAYLOAD_RETENTION_DAYS = 90;
/** Dias que o histórico de sincronização (SyncLog) é mantido. */
export const SYNC_LOG_RETENTION_DAYS = 180;
/** Tentativas máximas de retirada automática de um anúncio. */
export const MAX_REMOVE_ATTEMPTS = 5;
/** Apaga payloads brutos antigos e histórico de sincronização vencido. */
export async function pruneIntegrationPayloads(now = new Date()) {
  const rawCut = new Date(now.getTime() - RAW_PAYLOAD_RETENTION_DAYS * 864e5);
  const syncCut = new Date(now.getTime() - SYNC_LOG_RETENTION_DAYS * 864e5);
  const raw = await prisma.externalLead.updateMany({
    where: { createdAt: { lt: rawCut }, rawPayload: { not: null } },
    data: { rawPayload: null },
  });
  const sync = await prisma.syncLog.deleteMany({ where: { createdAt: { lt: syncCut } } });
  return { payloadsLimpos: raw.count, syncLogsApagados: sync.count };
}

/**
 * Anúncios de motos vendidas que falharam ao sair do portal: tenta de novo,
 * até MAX_REMOVE_ATTEMPTS. Ao esgotar, registra na auditoria e cria alerta.
 */
export async function retryPendingPortalRemovals(operatorName = 'Sistema (nova tentativa)') {
  const pending = await prisma.portalListing.findMany({
    where: {
      status: { in: ['ERROR', 'PUBLISHED'] },
      motorcycle: { status: 'VENDIDA' },
      syncAttempts: { lt: MAX_REMOVE_ATTEMPTS },
    },
    include: { provider: true, motorcycle: { select: { id: true, brand: true, model: true, plate: true } } },
    take: 20,
  });

  let removidos = 0;
  let falhas = 0;
  for (const listing of pending) {
    try {
      await syncListingToPortal(listing.provider.code, listing.motorcycleId, 'REMOVE', operatorName);
      removidos++;
    } catch (error) {
      falhas++;
      if (listing.syncAttempts + 1 >= MAX_REMOVE_ATTEMPTS) {
        await notifyRemovalGaveUp(listing, error);
      }
    }
  }
  return { pendentes: pending.length, removidos, falhas };
}

async function notifyRemovalGaveUp(listing: any, error: unknown) {
  const moto = listing.motorcycle;
  const what = `${moto.brand} ${moto.model} (${moto.plate ?? 'sem placa'}) no portal ${listing.provider.name}`;
  await logAudit({
    action: 'PORTAL_UNPUBLISH_GAVE_UP',
    entity: 'PortalListing',
    entityId: listing.id,
    details: `Retirada automática do anúncio da moto vendida ${what} falhou ${MAX_REMOVE_ATTEMPTS} vezes: ${publicMessage(error, 'falha na sincronização')}. Retirar manualmente.`,
  });
  await prisma.systemAlert
    .create({
      data: {
        type: 'PORTAL_ANUNCIO_VENDIDO',
        severity: 'CRITICAL',
        title: 'Moto vendida continua anunciada',
        message: `Não foi possível retirar o anúncio da moto vendida ${what}. Retire manualmente no portal.`,
        entity: 'PortalListing',
        entityId: listing.id,
        actionUrl: '/admin?tab=portais',
      },
    })
    .catch((e) => logError('Falha ao criar alerta de anúncio vendido', e));
}

// Manutenção oportunista: roda no máximo uma vez por hora por instância,
// disparada por rotas de integração (sem depender de agendador externo).
let lastRun = 0;
const INTERVAL_MS = 60 * 60 * 1000;

export async function maybeRunIntegrationMaintenance(now = Date.now()) {
  if (now - lastRun < INTERVAL_MS) return null;
  lastRun = now;
  try {
    const prune = await pruneIntegrationPayloads(new Date(now));
    const retry = await retryPendingPortalRemovals();
    if (prune.payloadsLimpos || prune.syncLogsApagados || retry.pendentes) {
      logInfo('Manutenção de integrações', { ...prune, ...retry });
    }
    return { ...prune, ...retry };
  } catch (error) {
    logError('Falha na manutenção de integrações', error);
    return null;
  }
}
