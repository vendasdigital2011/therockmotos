import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import {
  generateSaleContractHtml,
  generateWarrantyTermHtml,
  generateDepositReceiptHtml,
  generateTrafficResponsibilityHtml,
} from '@/lib/documents';
import { logAudit, extractClientIp } from '@/lib/audit';
import { logError } from '@/lib/logger';
import { publicMessage } from '@/lib/errors';
import { withRequest } from '@/lib/request-context';
import { maskDocument } from '@/lib/documents-br';
import { maskTail } from '@/lib/motorcycle-rules';

// Perfis que veem chassi/renavam completos e o documento do cliente.
const SEE_VEHICLE_IDS = ['ADMIN', 'GERENTE', 'FINANCEIRO'];

// Para os demais perfis: chassi e renavam mascarados também dentro do HTML já salvo
// (um contrato gerado pelo gerente não pode expô-los ao vendedor) e documento do
// cliente mascarado no JSON.
function redactDocument(doc: any, canSee: boolean) {
  const moto = doc.motorcycle || {};
  const { chassis, renavam, ...motoPublic } = moto;
  if (canSee) return { ...doc, motorcycle: doc.motorcycle ? motoPublic : doc.motorcycle };
  let html: string = doc.contentHtml || '';
  if (chassis && chassis.length >= 6) html = html.split(chassis).join(maskTail(chassis) as string);
  if (renavam && renavam.length >= 6) html = html.split(renavam).join(maskTail(renavam, 2) as string);
  const sale = doc.sale
    ? { ...doc.sale, customer: doc.sale.customer ? { ...doc.sale.customer, document: maskDocument(doc.sale.customer.document) } : doc.sale.customer }
    : doc.sale;
  return { ...doc, contentHtml: html, motorcycle: doc.motorcycle ? motoPublic : doc.motorcycle, sale };
}

async function GET_handler(request: Request) {
  const auth = await requireUser(['ADMIN', 'GERENTE', 'VENDEDOR', 'FINANCEIRO']);
  if (auth instanceof NextResponse) return auth;

  try {
    const { searchParams } = new URL(request.url);
    const saleId = searchParams.get('saleId');
    const motorcycleId = searchParams.get('motorcycleId');
    const type = searchParams.get('type');

    const whereClause: any = {};
    if (saleId) whereClause.saleId = saleId;
    if (motorcycleId) whereClause.motorcycleId = motorcycleId;
    if (type && type !== 'ALL') whereClause.type = type;

    const documents = await prisma.documentContract.findMany({
      where: whereClause,
      include: {
        motorcycle: {
          select: {
            id: true,
            brand: true,
            model: true,
            plate: true,
            color: true,
            yearMfg: true,
            yearModel: true,
            chassis: true,
            renavam: true,
          },
        },
        sale: {
          include: {
            customer: true,
            seller: {
              select: { id: true, name: true, email: true },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const canSee = SEE_VEHICLE_IDS.includes(auth.role);
    return NextResponse.json({ documents: documents.map((d) => redactDocument(d, canSee)) });
  } catch (error) {
    logError('Erro ao listar documentos:', error);
    return NextResponse.json({ error: 'Erro ao listar documentos' }, { status: 500 });
  }
}

async function POST_handler(request: Request) {
  const auth = await requireUser(['ADMIN', 'GERENTE', 'VENDEDOR', 'FINANCEIRO']);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    const {
      type, // CONTRATO_VENDA, TERMO_GARANTIA, RECIBO_SINAL, TERMO_RESPONSABILIDADE
      saleId,
      motorcycleId,
      buyerName,
      buyerDoc,
      buyerRg,
      buyerPhone,
      buyerEmail,
      buyerAddress,
      buyerCity,
      buyerState,
      salePrice,
      entryAmount,
      entryMethod,
      financedAmount,
      tradeInAmount,
      tradeInPlate,
      tradeInModel,
      depositAmount,
      reservationDeadlineDays,
      sellerName,
    } = body;

    let motoData: any = null;
    let customerData: any = null;
    let saleData: any = null;

    if (saleId) {
      saleData = await prisma.sale.findUnique({
        where: { id: saleId },
        include: {
          motorcycle: true,
          customer: true,
          seller: { select: { id: true, name: true, email: true } },
        },
      });
      if (saleData) {
        motoData = saleData.motorcycle;
        customerData = saleData.customer;
      }
    } else if (motorcycleId) {
      motoData = await prisma.motorcycle.findUnique({
        where: { id: motorcycleId },
      });
    }

    if (saleData?.status === 'CANCELADA' && type !== 'RECIBO_SINAL') {
      return NextResponse.json({ error: 'Venda cancelada: não é possível emitir documentos para ela.' }, { status: 409 });
    }

    if (!motoData) {
      return NextResponse.json({ error: 'Motocicleta não localizada para geração do documento' }, { status: 400 });
    }

    const canSeeVehicleIds = SEE_VEHICLE_IDS.includes(auth.role);

    // COR-09: dados da moto recebida na troca (proprietário e débitos conhecidos).
    let tradeInfo: { owner: string; debtsAmount: number; debtsDescription: string } | null = null;
    if (saleData?.id && Number(saleData.tradeInAmount || 0) > 0) {
      const costs = await prisma.motorcycleCost.findMany({
        where: { description: { contains: saleData.id } },
        include: { supplier: { select: { name: true } } },
      });
      const acq = costs.find((c) => c.category === 'AQUISICAO');
      const debts = costs.filter((c) => c.category !== 'AQUISICAO');
      tradeInfo = {
        owner: acq?.supplier?.name || '',
        debtsAmount: debts.reduce((t, c) => t + c.amount, 0),
        debtsDescription: debts.map((c) => c.description.replace(/^Débitos conhecidos na troca (venda [^)]+): /, '')).join('; '),
      };
    }

    const buyer = {
      name: buyerName || customerData?.name || 'Comprador Não Informado',
      document: buyerDoc || customerData?.document || '',
      rg: buyerRg || '',
      phone: buyerPhone || customerData?.phone || '',
      email: buyerEmail || customerData?.email || '',
      address: buyerAddress || customerData?.address || '',
      neighborhood: customerData?.neighborhood || '',
      city: buyerCity || customerData?.city || '',
      state: buyerState || customerData?.state || '',
      zipCode: customerData?.postalCode || '',
    };

    const vehicle = {
      brand: motoData.brand,
      model: motoData.model,
      version: motoData.version || '',
      yearFab: motoData.yearMfg,
      yearModel: motoData.yearModel,
      color: motoData.color,
      plate: motoData.plate,
      // Renavam e chassi completos só no contrato de compra e venda e para perfis autorizados.
      renavam: canSeeVehicleIds && type === 'CONTRATO_VENDA' ? motoData.renavam || '' : '',
      chassi: canSeeVehicleIds && type === 'CONTRATO_VENDA' ? motoData.chassis || '' : '',
      mileage: motoData.mileage,
    };

    const financial = {
      salePrice: Number(salePrice || saleData?.salePrice || motoData.publicPrice || 0),
      entryAmount: Number(entryAmount || saleData?.entryAmount || 0),
      entryMethod: entryMethod || 'PIX / Transferência',
      financedAmount: Number(financedAmount || saleData?.financedAmount || 0),
      tradeInAmount: Number(tradeInAmount || saleData?.tradeInAmount || 0),
      tradeInPlate: tradeInPlate || saleData?.tradeInPlate || '',
      tradeInModel: tradeInModel || saleData?.tradeInModel || '',
      tradeInOwner: tradeInfo?.owner || '',
      tradeInDebtsAmount: tradeInfo?.debtsAmount || 0,
      tradeInDebtsDescription: tradeInfo?.debtsDescription || '',
      paymentType: saleData?.paymentType || 'A_VISTA',
      depositAmount: Number(depositAmount || 0),
      reservationDeadlineDays: Number(reservationDeadlineDays || 5),
    };

    let title = 'Documento';
    let contentHtml = '';

    switch (type) {
      case 'CONTRATO_VENDA':
        title = `Contrato de Compra e Venda - ${motoData.brand} ${motoData.model} (${motoData.plate ?? 'sem placa'})`;
        contentHtml = generateSaleContractHtml(buyer, vehicle, financial, sellerName || saleData?.seller?.name);
        break;

      case 'TERMO_GARANTIA':
        title = `Termo de Entrega & Garantia 90D - ${motoData.brand} ${motoData.model} (${motoData.plate ?? 'sem placa'})`;
        contentHtml = generateWarrantyTermHtml(buyer, vehicle);
        break;

      case 'RECIBO_SINAL':
        title = `Recibo de Sinal & Reserva - ${motoData.brand} ${motoData.model} (${motoData.plate ?? 'sem placa'})`;
        contentHtml = generateDepositReceiptHtml(buyer, vehicle, financial);
        break;

      case 'TERMO_RESPONSABILIDADE':
        title = `Termo de Responsabilidade sobre Multas - ${motoData.brand} ${motoData.model} (${motoData.plate ?? 'sem placa'})`;
        contentHtml = generateTrafficResponsibilityHtml(buyer, vehicle);
        break;

      default:
        return NextResponse.json({ error: 'Tipo de documento inválido' }, { status: 400 });
    }

    const doc = await prisma.documentContract.create({
      data: {
        type,
        title,
        saleId: saleData?.id || null,
        motorcycleId: motoData.id,
        customerId: customerData?.id || null,
        sellerId: saleData?.sellerId || null,
        contentHtml,
        status: 'GERADO',
      },
      include: {
        motorcycle: true,
        sale: {
          include: { customer: true },
        },
      },
    });

    await logAudit({
      userId: auth.id,
      action: 'DOCUMENT_GENERATE',
      entity: 'DocumentContract',
      entityId: doc.id,
      details: `Documento oficial emitido: "${doc.title}" (Tipo: ${doc.type}).`,
      ipAddress: extractClientIp(request),
    });

    return NextResponse.json(redactDocument(doc, canSeeVehicleIds), { status: 201 });
  } catch (error: any) {
    logError('Erro ao gerar documento:', error);
    return NextResponse.json({ error: publicMessage(error, 'Erro ao gerar documento') }, { status: 500 });
  }
}

async function PATCH_handler(request: Request) {
  const auth = await requireUser(['ADMIN', 'GERENTE', 'VENDEDOR', 'FINANCEIRO']);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    const { id, status, witness1Name, witness1Doc, witness2Name, witness2Doc } = body;

    if (!id) {
      return NextResponse.json({ error: 'ID do documento é obrigatório' }, { status: 400 });
    }

    const updated = await prisma.documentContract.update({
      where: { id },
      data: {
        status: status || undefined,
        signDate: status === 'ASSINADO' ? new Date() : undefined,
        witness1Name: witness1Name !== undefined ? witness1Name : undefined,
        witness1Doc: witness1Doc !== undefined ? witness1Doc : undefined,
        witness2Name: witness2Name !== undefined ? witness2Name : undefined,
        witness2Doc: witness2Doc !== undefined ? witness2Doc : undefined,
      },
    });

    if (status === 'ASSINADO') {
      await logAudit({
        userId: auth.id,
        action: 'DOCUMENT_SIGN',
        entity: 'DocumentContract',
        entityId: updated.id,
        details: `Documento "${updated.title}" registrado como ASSINADO pelas partes.`,
        ipAddress: extractClientIp(request),
      });
    }

    return NextResponse.json(updated);
  } catch (error: any) {
    return NextResponse.json({ error: publicMessage(error, 'Erro ao atualizar documento') }, { status: 500 });
  }
}

async function DELETE_handler(request: Request) {
  const auth = await requireUser(['ADMIN', 'GERENTE']);
  if (auth instanceof NextResponse) return auth;

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'ID do documento é obrigatório' }, { status: 400 });
    }

    await prisma.documentContract.delete({
      where: { id },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: 'Erro ao excluir documento' }, { status: 500 });
  }
}

export const GET = withRequest(GET_handler);
export const POST = withRequest(POST_handler);
export const PATCH = withRequest(PATCH_handler);
export const DELETE = withRequest(DELETE_handler);
