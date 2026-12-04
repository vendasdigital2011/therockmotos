import { NextResponse } from 'next/server';
import { requireUser, canViewFinancialCosts } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { logAudit, extractClientIp } from '@/lib/audit';
import { logError } from '@/lib/logger';
import { publicMessage } from '@/lib/errors';
import { withRequest } from '@/lib/request-context';
import { REVIEW_STATUS, isManager, parsePublicPrice, redactMotoForRole, parseMissingDocuments, parsePlateLocation, missingDocumentsList, VEHICLE_DOCUMENTS, parseChassis, parseRenavam, maskTail } from '@/lib/motorcycle-rules';

async function GET_handler(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireUser();
  if (auth instanceof NextResponse) return auth;

  try {
    const { id } = await params;
    const moto = await prisma.motorcycle.findUnique({
      where: { id },
      include: {
        costs: {
          include: {
            supplier: {
              select: { id: true, name: true, tradeName: true, roles: true, phone: true },
            },
          },
          orderBy: { date: 'desc' },
        },
        tasks: {
          include: {
            partner: {
              select: { id: true, name: true, tradeName: true, roles: true, phone: true },
            },
          },
          orderBy: [{ status: 'asc' }, { dueDate: 'asc' }],
        },
        supplier: true,
        statusHistory: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!moto) {
      return NextResponse.json({ error: 'Moto não encontrada' }, { status: 404 });
    }

    return NextResponse.json(redactMotoForRole(moto, canViewFinancialCosts(auth.role)));
  } catch (error) {
    logError('Erro ao buscar moto:', error);
    return NextResponse.json({ error: 'Erro ao buscar moto' }, { status: 500 });
  }
}

async function PATCH_handler(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireUser(['ADMIN', 'GERENTE', 'ESTOQUE', 'VENDEDOR']);
  if (auth instanceof NextResponse) return auth;

  try {
    const { id } = await params;
    const body = await request.json();

    const currentMoto = await prisma.motorcycle.findUnique({ where: { id } });
    if (!currentMoto) {
      return NextResponse.json({ error: 'Moto não encontrada' }, { status: 404 });
    }

    // VENDEDOR may only move the status (e.g. reserve a bike), not edit price or data.
    if (auth.role === 'VENDEDOR') {
      const allowed = new Set(['status', 'statusReason', 'userName']);
      const forbidden = Object.keys(body ?? {}).filter((k) => !allowed.has(k) && body[k] !== undefined);
      if (forbidden.length > 0) {
        return NextResponse.json({ error: 'Vendedor só pode alterar a situação da moto.' }, { status: 403 });
      }
    }

    const userName = auth.name;

    // Publicar/retirar da vitrine: só ADMIN e GERENTE.
    const { isPublic } = body ?? {};
    if (isPublic !== undefined && !['ADMIN', 'GERENTE'].includes(auth.role)) {
      return NextResponse.json({ error: 'Somente administrador ou gerente publica a moto na vitrine.' }, { status: 403 });
    }

    const {
      status,
      statusReason,
      publicPrice,
      priceReason,
      mileage,
      location,
      condition,
      ownership,
      description,
      imageUrl,
      fipeValue,
      fipeCode,
      fipeRefMonth,
      features,
    } = body;

    // COR-02: tirar uma moto de AGUARDANDO_REVISAO é aprovar o pré-cadastro — só ADMIN/GERENTE.
    const leavingReview = currentMoto.status === REVIEW_STATUS && status && status !== REVIEW_STATUS;
    if (leavingReview && !isManager(auth.role)) {
      return NextResponse.json({ error: 'Somente administrador ou gerente aprova o pré-cadastro da moto.' }, { status: 403 });
    }
    // Moto em revisão não vai para a vitrine antes de ser aprovada.
    const statusAfter = status || currentMoto.status;
    if (isPublic === true && statusAfter === REVIEW_STATUS) {
      return NextResponse.json({ error: 'Aprove o pré-cadastro antes de publicar a moto na vitrine.' }, { status: 409 });
    }

    // COR-03: preço público só por ADMIN/GERENTE, validado e com motivo.
    let newPrice: number | undefined;
    if (publicPrice !== undefined) {
      if (!isManager(auth.role)) {
        return NextResponse.json({ error: 'Somente administrador ou gerente altera o preço público.' }, { status: 403 });
      }
      const parsed = parsePublicPrice(publicPrice);
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
      if (parsed.price !== currentMoto.publicPrice) {
        if (typeof priceReason !== 'string' || priceReason.trim().length < 3) {
          return NextResponse.json({ error: 'Informe o motivo da alteração de preço.' }, { status: 400 });
        }
        newPrice = parsed.price;
      }
    }

    // Chassi e Renavam (gestor/estoque; o vendedor já é barrado acima).
    let idData: { chassis?: string | null; renavam?: string | null } = {};
    if ('chassis' in (body ?? {}) || 'renavam' in (body ?? {})) {
      if ('chassis' in body) {
        const ch = parseChassis(body.chassis);
        if (!ch.ok) return NextResponse.json({ error: ch.error }, { status: 400 });
        if (ch.chassis && (await prisma.motorcycle.findFirst({ where: { chassis: ch.chassis, id: { not: id } } }))) {
          return NextResponse.json({ error: 'Já existe outro veículo com este chassi.' }, { status: 400 });
        }
        idData.chassis = ch.chassis;
      }
      if ('renavam' in body) {
        const rv = parseRenavam(body.renavam);
        if (!rv.ok) return NextResponse.json({ error: rv.error }, { status: 400 });
        idData.renavam = rv.renavam;
      }
      const changed = (idData.chassis !== undefined && idData.chassis !== currentMoto.chassis) ||
        (idData.renavam !== undefined && idData.renavam !== currentMoto.renavam);
      if (changed) {
        await logAudit({
          userId: auth.id,
          action: 'MOTO_IDENTIFICACAO',
          entity: 'Motorcycle',
          entityId: id,
          details: `Chassi/Renavam da moto ${currentMoto.brand} ${currentMoto.model} (${currentMoto.plate ?? 'sem placa'}) atualizados por ${userName}: chassi ${maskTail(currentMoto.chassis) ?? 'vazio'} → ${maskTail(idData.chassis ?? currentMoto.chassis) ?? 'vazio'}; renavam ${maskTail(currentMoto.renavam, 2) ?? 'vazio'} → ${maskTail(idData.renavam ?? currentMoto.renavam, 2) ?? 'vazio'}.`,
          ipAddress: extractClientIp(request),
        });
      }
    }

    // COR-10: município/UF de emplacamento e documentos faltantes.
    let plateData: { plateCity?: string | null; plateState?: string | null } = {};
    if ('plateCity' in (body ?? {}) || 'plateState' in (body ?? {})) {
      const loc = parsePlateLocation(
        'plateCity' in body ? body.plateCity : currentMoto.plateCity,
        'plateState' in body ? body.plateState : currentMoto.plateState
      );
      if (!loc.ok) return NextResponse.json({ error: loc.error }, { status: 400 });
      plateData = { plateCity: loc.city, plateState: loc.state };
    }
    let docsJson: string | null | undefined;
    if ('missingDocuments' in (body ?? {})) {
      const docs = parseMissingDocuments(body.missingDocuments);
      if (!docs.ok) return NextResponse.json({ error: docs.error }, { status: 400 });
      docsJson = docs.json;
      if ((docsJson ?? null) !== (currentMoto.missingDocuments ?? null)) {
        const label = (j: string | null) => missingDocumentsList(j).map((c) => VEHICLE_DOCUMENTS[c] || c).join(', ') || 'nenhum';
        await logAudit({
          userId: auth.id,
          action: 'MOTO_DOCUMENTOS',
          entity: 'Motorcycle',
          entityId: id,
          details: `Documentos faltantes da moto ${currentMoto.brand} ${currentMoto.model} (${currentMoto.plate ?? 'sem placa'}): ${label(currentMoto.missingDocuments)} → ${label(docsJson ?? null)} por ${userName}.`,
          ipAddress: extractClientIp(request),
        });
      }
    }

    // Se o status mudou, registrar no histórico imutável (PRD 03)
    if (status && status !== currentMoto.status) {
      await prisma.motorcycleStatusHistory.create({
        data: {
          motorcycleId: id,
          fromStatus: currentMoto.status,
          toStatus: status,
          reason: statusReason || 'Alteração manual de situação',
          userName: userName || 'Sistema',
        },
      });

      await logAudit({
        userId: auth.id,
        action: leavingReview ? 'MOTO_APROVADA' : 'STATUS_CHANGE',
        entity: 'Motorcycle',
        entityId: id,
        details: `Status da moto ${currentMoto.brand} ${currentMoto.model} (${currentMoto.plate}) alterado de ${currentMoto.status} para ${status}. Motivo: "${statusReason || 'Não especificado'}" por ${userName || 'Usuário'}.`,
        ipAddress: extractClientIp(request),
      });
    }

    // Se o preço de venda mudou, auditar (PRD 10)
    if (newPrice !== undefined) {
      // Histórico de preço na ficha da moto (antes/depois, quem e por quê).
      await prisma.motorcycleStatusHistory.create({
        data: {
          motorcycleId: id,
          fromStatus: currentMoto.status,
          toStatus: status || currentMoto.status,
          reason: `Preço público: R$ ${currentMoto.publicPrice.toLocaleString('pt-BR')} → R$ ${newPrice.toLocaleString('pt-BR')}. Motivo: ${String(priceReason).trim().slice(0, 300)}`,
          userName: userName || 'Gestor',
        },
      });
      await logAudit({
        userId: auth.id,
        action: 'PRICE_CHANGE',
        entity: 'Motorcycle',
        entityId: id,
        details: `Preço público de venda da moto ${currentMoto.brand} ${currentMoto.model} (${currentMoto.plate ?? 'sem placa'}) alterado de R$ ${currentMoto.publicPrice.toLocaleString('pt-BR')} para R$ ${newPrice.toLocaleString('pt-BR')} por ${userName || 'Gestor'}. Motivo: "${String(priceReason).trim().slice(0, 300)}".`,
        ipAddress: extractClientIp(request),
      });
    }

    if (typeof isPublic === 'boolean' && isPublic !== currentMoto.isPublic) {
      await logAudit({
        userId: auth.id,
        action: isPublic ? 'PUBLISH' : 'UNPUBLISH',
        entity: 'Motorcycle',
        entityId: id,
        details: `Moto ${currentMoto.brand} ${currentMoto.model} ${isPublic ? 'publicada na' : 'retirada da'} vitrine por ${userName}.`,
        ipAddress: extractClientIp(request),
      });
    }

    const updated = await prisma.motorcycle.update({
      where: { id },
      data: {
        status: status || undefined,
        publicPrice: newPrice,
        mileage: mileage !== undefined ? Number(mileage) : undefined,
        location: location || undefined,
        condition: condition || undefined,
        ownership: ownership || undefined,
        description: description !== undefined ? description : undefined,
        imageUrl: imageUrl || undefined,
        fipeValue: fipeValue !== undefined ? Number(fipeValue) : undefined,
        fipeCode: fipeCode !== undefined ? fipeCode : undefined,
        fipeRefMonth: fipeRefMonth !== undefined ? fipeRefMonth : undefined,
        features: features ? (typeof features === 'string' ? features : JSON.stringify(features)) : undefined,
        isPublic: typeof isPublic === 'boolean' ? isPublic : undefined,
        ...plateData,
        ...idData,
        missingDocuments: docsJson,
      },
      include: {
        costs: true,
        tasks: true,
        statusHistory: true,
      },
    });

    return NextResponse.json(redactMotoForRole(updated, canViewFinancialCosts(auth.role)));
  } catch (error: any) {
    logError('Erro ao atualizar moto:', error);
    return NextResponse.json({ error: publicMessage(error, 'Erro ao atualizar moto') }, { status: 500 });
  }
}

async function DELETE_handler(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireUser(['ADMIN', 'GERENTE']);
  if (auth instanceof NextResponse) return auth;

  try {
    const { id } = await params;
    
    // Regra PRD 03: se houver movimentação/venda, não permitir exclusão física, arquivar
    const hasSale = await prisma.sale.findFirst({ where: { motorcycleId: id } });
    if (hasSale) {
      // Arquivar
      await prisma.motorcycle.update({
        where: { id },
        data: { status: 'ARQUIVADA', isPublic: false },
      });
      return NextResponse.json({ message: 'Moto arquivada devido a histórico de venda existente.' });
    }

    await prisma.motorcycle.delete({ where: { id } });
    return NextResponse.json({ message: 'Moto removida com sucesso.' });
  } catch (error: any) {
    logError('Erro ao deletar moto:', error);
    return NextResponse.json({ error: publicMessage(error, 'Erro ao deletar moto') }, { status: 500 });
  }
}

export const GET = withRequest(GET_handler);
export const PATCH = withRequest(PATCH_handler);
export const DELETE = withRequest(DELETE_handler);
