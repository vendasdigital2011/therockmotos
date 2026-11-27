import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { logAudit, extractClientIp } from '@/lib/audit';
import { logError } from '@/lib/logger';
import { withRequest } from '@/lib/request-context';

// COR-04: cancelar uma venda com reversão auditada.
// - A moto vendida volta a DISPONIVEL (fora da vitrine, para republicação manual).
// - A moto recebida na troca é arquivada (se ainda não foi vendida).
// - Títulos da venda e débitos da troca viram CANCELADO; valores já baixados em
//   conta são estornados do saldo da conta.
// - A venda fica com status CANCELADA (data, autor e motivo) e continua no
//   histórico; contratos ligados a ela são arquivados.
// - Só uma venda ATIVA por moto (índice único parcial), então a moto pode ser
//   vendida de novo depois do cancelamento.
async function POST_handler(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser(['ADMIN', 'GERENTE']);
  if (auth instanceof NextResponse) return auth;

  try {
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (body?.action !== 'cancel') {
      return NextResponse.json({ error: 'Ação não reconhecida.' }, { status: 400 });
    }
    const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
    if (reason.length < 5) {
      return NextResponse.json({ error: 'Informe o motivo do cancelamento (mínimo 5 caracteres).' }, { status: 400 });
    }

    const sale = await prisma.sale.findUnique({
      where: { id },
      include: { motorcycle: true, customer: { select: { id: true, name: true } } },
    });
    if (!sale) return NextResponse.json({ error: 'Venda não encontrada.' }, { status: 404 });
    if (sale.status === 'CANCELADA') {
      return NextResponse.json({ error: 'Esta venda já está cancelada.' }, { status: 409 });
    }

    const activeFiscal = await prisma.fiscalDocument.count({
      where: { saleId: id, status: { notIn: ['CANCELADA', 'REJEITADA'] } },
    });
    if (activeFiscal > 0) {
      return NextResponse.json(
        { error: 'A venda tem nota fiscal emitida. Cancele a nota fiscal antes de cancelar a venda.' },
        { status: 409 }
      );
    }

    // Moto recebida na troca: identificada pelo custo de avaliação marcado com o id da venda.
    const tradeCost = await prisma.motorcycleCost.findFirst({
      where: { category: 'AQUISICAO', description: { contains: id } },
      include: { motorcycle: { select: { id: true, status: true, brand: true, model: true, plate: true } } },
    });
    const tradeMoto = tradeCost?.motorcycle ?? null;
    if (tradeMoto) {
      const tradeSold = await prisma.sale.findFirst({ where: { motorcycleId: tradeMoto.id, status: 'ATIVA' } });
      if (tradeSold || tradeMoto.status === 'VENDIDA') {
        return NextResponse.json(
          { error: 'A moto recebida na troca já foi vendida. Cancele primeiro a venda dela.' },
          { status: 409 }
        );
      }
    }

    const since = new Date(sale.createdAt.getTime() - 60_000);
    const result = await prisma.$transaction(async (tx) => {
      // Títulos gerados pela venda (moto vendida) e débitos da moto da troca.
      const entries = await tx.financialEntry.findMany({
        where: {
          status: { not: 'CANCELADO' },
          OR: [
            { motorcycleId: sale.motorcycleId, category: 'VENDA_MOTO', createdAt: { gte: since } },
            ...(tradeMoto ? [{ motorcycleId: tradeMoto.id, category: 'DEBITOS_VEICULO' }] : []),
          ],
        },
      });

      let estornado = 0;
      for (const e of entries) {
        const paid = Number(e.paidAmount ?? 0);
        if (e.financialAccountId && paid > 0) {
          const delta = e.type === 'RECEITA' ? -paid : paid;
          await tx.financialAccount.update({
            where: { id: e.financialAccountId },
            data: { currentBalance: { increment: delta } },
          });
          estornado += paid;
        }
        await tx.financialEntry.update({
          where: { id: e.id },
          data: {
            status: 'CANCELADO',
            notes: `${e.notes ? e.notes + ' | ' : ''}Cancelado com a venda ${id} por ${auth.name}: ${reason}`,
          },
        });
      }

      await tx.motorcycle.update({
        where: { id: sale.motorcycleId },
        data: { status: 'DISPONIVEL', isPublic: false },
      });
      await tx.motorcycleStatusHistory.create({
        data: {
          motorcycleId: sale.motorcycleId,
          fromStatus: 'VENDIDA',
          toStatus: 'DISPONIVEL',
          reason: `Venda cancelada: ${reason}`,
          userName: auth.name,
        },
      });

      if (tradeMoto) {
        await tx.motorcycle.update({
          where: { id: tradeMoto.id },
          data: { status: 'ARQUIVADA', isPublic: false },
        });
        await tx.motorcycleStatusHistory.create({
          data: {
            motorcycleId: tradeMoto.id,
            fromStatus: tradeMoto.status,
            toStatus: 'ARQUIVADA',
            reason: `Troca desfeita pelo cancelamento da venda ${id.slice(0, 8)}: ${reason}`,
            userName: auth.name,
          },
        });
      }

      await tx.documentContract.updateMany({ where: { saleId: id }, data: { status: 'ARQUIVADO' } });
      // Marca como cancelada só se ainda estiver ativa (dois cancelamentos simultâneos não passam).
      const marked = await tx.sale.updateMany({
        where: { id, status: 'ATIVA' },
        data: { status: 'CANCELADA', canceledAt: new Date(), canceledById: auth.id, cancelReason: reason },
      });
      if (marked.count !== 1) throw new Error('SALE_ALREADY_CANCELED');

      return { titulosCancelados: entries.length, estornado };
    });

    await logAudit({
      userId: auth.id,
      action: 'SALE_CANCEL',
      entity: 'Sale',
      entityId: id,
      details: `Venda cancelada por ${auth.name}. Motivo: "${reason}". Moto ${sale.motorcycle.brand} ${sale.motorcycle.model} (${sale.motorcycle.plate ?? 'sem placa'}) voltou a DISPONIVEL. Cliente ${sale.customer.name}. Preço R$ ${sale.salePrice.toLocaleString('pt-BR')}, troca R$ ${Number(sale.tradeInAmount ?? 0).toLocaleString('pt-BR')}${tradeMoto ? ` (moto ${tradeMoto.id} arquivada)` : ''}. Títulos cancelados: ${result.titulosCancelados}; estornado em conta: R$ ${result.estornado.toLocaleString('pt-BR')}. A venda continua no histórico com status CANCELADA.`,
      ipAddress: extractClientIp(request),
    });

    return NextResponse.json({ success: true, ...result, tradeInMotorcycleId: tradeMoto?.id ?? null });
  } catch (error: any) {
    if (error?.message === 'SALE_ALREADY_CANCELED') {
      return NextResponse.json({ error: 'Esta venda já está cancelada.' }, { status: 409 });
    }
    logError('Erro ao cancelar venda:', error);
    return NextResponse.json({ error: 'Erro ao cancelar venda' }, { status: 500 });
  }
}

export const POST = withRequest(POST_handler);
