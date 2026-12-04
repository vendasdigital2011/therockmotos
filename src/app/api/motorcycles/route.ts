import { NextResponse } from 'next/server';
import { requireUser, canViewFinancialCosts, type UserRole } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { logError } from '@/lib/logger';
import { publicMessage } from '@/lib/errors';
import { withRequest } from '@/lib/request-context';
import { logAudit, extractClientIp } from '@/lib/audit';

import { REVIEW_STATUS, parsePublicPrice, redactMotoForRole, parseMissingDocuments, parsePlateLocation, parseChassis, parseRenavam } from '@/lib/motorcycle-rules';

// COR-02: perfis que podem cadastrar moto. VENDEDOR faz pré-cadastro, que fica
// AGUARDANDO_REVISAO até ADMIN/GERENTE aprovar (fora da vitrine nesse meio tempo).
const CAN_CREATE: UserRole[] = ['ADMIN', 'GERENTE', 'ESTOQUE', 'VENDEDOR'];
const INITIAL_STATUSES = ['DISPONIVEL', 'EM_PREPARACAO', 'AVALIACAO', REVIEW_STATUS];

async function GET_handler(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const isPublicOnly = searchParams.get('public') === 'true';

    if (isPublicOnly) {
      // Retorna apenas dados públicos para a vitrine (sem custos internos e sem dados sensíveis como chassi/renavam)
      const motorcycles = await prisma.motorcycle.findMany({
        where: {
          isPublic: true,
          status: { in: ['DISPONIVEL', 'RESERVADA'] },
        },
        select: {
          id: true,
          brand: true,
          model: true,
          version: true,
          yearMfg: true,
          yearModel: true,
          color: true,
          mileage: true,
          displacement: true,
          fuel: true,
          condition: true,
          status: true,
          publicPrice: true,
          fipeValue: true,
          features: true,
          description: true,
          imageUrl: true,
          images: true,
          isFeatured: true,
        },
        orderBy: { entryDate: 'desc' },
      });
      return NextResponse.json(motorcycles);
    }

    // Painel interno: exige login. Custos só para perfis com acesso financeiro.
    const auth = await requireUser();
    if (auth instanceof NextResponse) return auth;

    // Painel interno: retorna dados completos com custos, tarefas/pendências, fornecedor e histórico
    const motorcycles = await prisma.motorcycle.findMany({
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
        supplier: {
          select: { id: true, name: true, tradeName: true, document: true, phone: true },
        },
        statusHistory: {
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { entryDate: 'desc' },
    });

    const canViewCosts = canViewFinancialCosts(auth.role);
    return NextResponse.json(motorcycles.map((m) => redactMotoForRole(m, canViewCosts)));
  } catch (error) {
    logError('Erro ao listar motos:', error);
    return NextResponse.json({ error: 'Erro ao listar motos' }, { status: 500 });
  }
}

async function POST_handler(request: Request) {
  const auth = await requireUser(CAN_CREATE);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    const branch = await prisma.branch.findFirst();

    if (!branch) {
      return NextResponse.json({ error: 'Nenhuma filial cadastrada' }, { status: 400 });
    }

    const {
      plate,
      brand,
      model,
      version,
      yearMfg,
      yearModel,
      color,
      mileage,
      fuel = 'Gasolina',
      displacement,
      chassis,
      renavam,
      ownership = 'PROPRIA',
      condition = 'SEMINOVA',
      status: requestedStatus = 'DISPONIVEL',
      publicPrice,
      fipeCode,
      fipeValue,
      fipeRefMonth,
      location = 'Showroom',
      imageUrl,
      images,
      features,
      description = '',
      supplierId,
      acquisitionCost,
      isPublic: wantPublic,
    } = body;

    const missing = ['brand', 'model', 'yearMfg', 'yearModel', 'color', 'publicPrice'].filter(
      (f) => body?.[f] === undefined || body?.[f] === null || body?.[f] === ''
    );
    if (missing.length) {
      return NextResponse.json({ error: `Campos obrigatórios ausentes: ${missing.join(', ')}` }, { status: 400 });
    }

    const parsedPrice = parsePublicPrice(publicPrice);
    if (!parsedPrice.ok) {
      return NextResponse.json({ error: parsedPrice.error }, { status: 400 });
    }
    const price = parsedPrice.price;

    // COR-10: município/UF de emplacamento e documentos faltantes.
    const plateLoc = parsePlateLocation(body?.plateCity, body?.plateState);
    if (!plateLoc.ok) return NextResponse.json({ error: plateLoc.error }, { status: 400 });
    const docs = parseMissingDocuments(body?.missingDocuments);
    if (!docs.ok) return NextResponse.json({ error: docs.error }, { status: 400 });

    // Chassi e Renavam: informados por gestor/estoque (vendedor não informa), validados.
    let cleanChassis: string | null = null;
    let cleanRenavam: string | null = null;
    if (auth.role !== 'VENDEDOR') {
      const ch = parseChassis(chassis);
      if (!ch.ok) return NextResponse.json({ error: ch.error }, { status: 400 });
      const rv = parseRenavam(renavam);
      if (!rv.ok) return NextResponse.json({ error: rv.error }, { status: 400 });
      cleanChassis = ch.chassis;
      cleanRenavam = rv.renavam;
      if (cleanChassis && (await prisma.motorcycle.findFirst({ where: { chassis: cleanChassis } }))) {
        return NextResponse.json({ error: 'Já existe um veículo cadastrado com este chassi.' }, { status: 400 });
      }
    }

    const isSeller = auth.role === 'VENDEDOR';
    // Vendedor sempre cria pré-cadastro. Demais perfis escolhem entre status de entrada válidos.
    const status = isSeller
      ? REVIEW_STATUS
      : INITIAL_STATUSES.includes(requestedStatus) ? requestedStatus : 'DISPONIVEL';

    // Pré-cadastro pode não ter placa: salva como null, sem inventar identificador.
    const cleanPlate = typeof plate === 'string' && plate.trim() ? plate.toUpperCase().trim() : null;

    // Validar se placa já existe (só quando informada)
    if (cleanPlate) {
      const existing = await prisma.motorcycle.findUnique({
        where: { plate: cleanPlate },
      });
      if (existing) {
        return NextResponse.json({ error: 'Já existe um veículo cadastrado com esta placa.' }, { status: 400 });
      }
    }

    const moto = await prisma.motorcycle.create({
      data: {
        branchId: branch.id,
        // Nova moto nasce fora da vitrine. Só ADMIN e GERENTE podem publicar já no cadastro.
        isPublic: ['ADMIN', 'GERENTE'].includes(auth.role) && wantPublic === true,
        plate: cleanPlate,
        plateCity: plateLoc.city,
        plateState: plateLoc.state,
        missingDocuments: docs.json,
        brand,
        model,
        version,
        yearMfg: Number(yearMfg),
        yearModel: Number(yearModel),
        color,
        mileage: Number(mileage) || 0, // pré-cadastro pode não ter quilometragem ainda
        fuel,
        displacement: displacement ? Number(displacement) : null,
        // Vendedor não informa nem vê dados privados (chassi, renavam, custo, fornecedor).
        chassis: cleanChassis,
        renavam: cleanRenavam,
        ownership,
        condition,
        status,
        publicPrice: price,
        fipeCode: fipeCode || null,
        fipeValue: fipeValue ? Number(fipeValue) : null,
        fipeRefMonth: fipeRefMonth || null,
        location,
        imageUrl: imageUrl || 'https://images.unsplash.com/photo-1558981403-c5f9899a28bc?q=80&w=800&auto=format&fit=crop',
        images: images ? (typeof images === 'string' ? images : JSON.stringify(images)) : null,
        features: features ? (typeof features === 'string' ? features : JSON.stringify(features)) : null,
        description,
        supplierId: isSeller ? null : supplierId || null,
        costs: !isSeller && acquisitionCost
          ? {
              create: [
                {
                  category: 'AQUISICAO',
                  description: 'Valor de compra / aquisição do veículo',
                  amount: Number(acquisitionCost),
                  supplierId: supplierId || null,
                  createdByName: auth.name,
                },
              ],
            }
          : undefined,
        statusHistory: {
          create: [
            {
              fromStatus: 'AGUARDANDO_ENTRADA',
              toStatus: status,
              reason: isSeller
                ? `Pré-cadastro feito por ${auth.name} (vendedor), aguardando revisão.`
                : 'Cadastro inicial de entrada no sistema.',
              userName: auth.name,
            },
          ],
        },
      },
      include: {
        costs: true,
        tasks: true,
        statusHistory: true,
      },
    });

    await logAudit({
      userId: auth.id,
      action: isSeller ? 'MOTO_PRECADASTRO' : 'CREATE',
      entity: 'Motorcycle',
      entityId: moto.id,
      details: `${isSeller ? 'Pré-cadastro' : 'Cadastro'} da moto ${moto.brand} ${moto.model}${moto.plate ? ` (${moto.plate})` : ''} por ${auth.name} (${auth.role}), status ${status}.`,
      ipAddress: extractClientIp(request),
    });

    return NextResponse.json(redactMotoForRole(moto, canViewFinancialCosts(auth.role)), { status: 201 });
  } catch (error: any) {
    logError('Erro ao cadastrar moto:', error);
    return NextResponse.json({ error: publicMessage(error, 'Erro ao cadastrar moto') }, { status: 500 });
  }
}

export const GET = withRequest(GET_handler);
export const POST = withRequest(POST_handler);
