import { NextResponse } from 'next/server';
import { requireUser, canViewFinancialCosts } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { logAudit, extractClientIp } from '@/lib/audit';
import { autoRemoveSoldVehicleFromPortals } from '@/lib/portal-adapters';
import { logError } from '@/lib/logger';
import { publicMessage } from '@/lib/errors';
import { withRequest } from '@/lib/request-context';
import { parseTradeIn, computeSettlement } from '@/lib/sale-rules';
import { composeAddress, normalizeCep, normalizeUf } from '@/lib/person-rules';
import { REVIEW_STATUS, redactMotoForRole } from '@/lib/motorcycle-rules';

const PAYMENT_TYPES = ['A_VISTA', 'FINANCIAMENTO', 'TROCA', 'CONSIGNACAO'];

/** COR-09: filtros de negociação (data, cliente, placa, vendedor, tipo). Valores inválidos são ignorados. */
function buildSalesWhere(sp: URLSearchParams): Record<string, any> {
  const where: Record<string, any> = {};
  const day = (v: string | null, end = false) => {
    if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const d = new Date(`${v}T${end ? '23:59:59.999' : '00:00:00.000'}-03:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const from = day(sp.get('from'));
  const to = day(sp.get('to'), true);
  if (from || to) where.saleDate = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };

  const customer = sp.get('customer')?.trim().slice(0, 80);
  if (customer) where.customer = { name: { contains: customer, mode: 'insensitive' } };

  const plate = sp.get('plate')?.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  if (plate) where.motorcycle = { plate: { contains: plate } };

  const sellerId = sp.get('sellerId')?.trim();
  if (sellerId && /^[0-9a-f-]{8,40}$/i.test(sellerId)) where.sellerId = sellerId;

  const type = sp.get('type');
  if (type && PAYMENT_TYPES.includes(type)) where.paymentType = type;

  // Por padrão só vendas ativas; status=CANCELADA ou status=TODAS para o histórico.
  const status = sp.get('status');
  if (status === 'CANCELADA') where.status = 'CANCELADA';
  else if (status !== 'TODAS') where.status = 'ATIVA';
  return where;
}

async function GET_handler(request: Request) {
  const auth = await requireUser(['ADMIN', 'GERENTE', 'VENDEDOR', 'FINANCEIRO']);
  if (auth instanceof NextResponse) return auth;

  try {
    const sales = await prisma.sale.findMany({
      where: buildSalesWhere(new URL(request.url).searchParams),
      take: 500,
      include: {
        motorcycle: true,
        customer: true,
        seller: {
          select: { name: true, email: true },
        },
      },
      orderBy: { saleDate: 'desc' },
    });
    if (!canViewFinancialCosts(auth.role)) {
      return NextResponse.json(
        sales.map(({ costBasis, grossProfit, ...rest }) => ({ ...rest, motorcycle: redactMotoForRole(rest.motorcycle, false) }))
      );
    }
    return NextResponse.json(sales);
  } catch (error) {
    logError('Erro ao listar vendas:', error);
    return NextResponse.json({ error: 'Erro ao listar vendas' }, { status: 500 });
  }
}

async function POST_handler(request: Request) {
  const auth = await requireUser(['ADMIN', 'GERENTE', 'VENDEDOR']);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    const {
      motorcycleId,
      customerName,
      customerPhone,
      customerDocument,
      customerEmail,
      salePrice,
      paymentType, // A_VISTA, FINANCIAMENTO, TROCA
      entryAmount = 0,
      financedAmount = 0,
      discountAmount,
      notes = '',
      sellerEmail,
    } = body;

    if (!motorcycleId || !customerName || !customerPhone || !salePrice) {
      return NextResponse.json(
        { error: 'Moto, dados do cliente e valor de venda são obrigatórios.' },
        { status: 400 }
      );
    }

    // Reteste 04/12: endereço do comprador informado já na venda (vai para o cadastro e o contrato).
    const buyerCep = normalizeCep(body.customerPostalCode);
    if (buyerCep === 'INVALIDO') return NextResponse.json({ error: 'CEP do comprador inválido (8 dígitos).' }, { status: 400 });
    const buyerUf = normalizeUf(body.customerState);
    if (buyerUf === 'INVALIDO') return NextResponse.json({ error: 'UF do comprador inválida.' }, { status: 400 });
    const buyerStreet = composeAddress(body.customerStreet, body.customerNumber, body.customerComplement);
    const txt = (v: unknown, max = 80) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
    const buyerAddress = {
      postalCode: buyerCep,
      address: buyerStreet,
      neighborhood: txt(body.customerNeighborhood),
      city: txt(body.customerCity),
      state: buyerUf,
    };
    // Só os campos preenchidos (não apaga endereço já cadastrado com campos vazios).
    const buyerAddressFilled = Object.fromEntries(Object.entries(buyerAddress).filter(([, v]) => v));

    // COR-04: dados da troca validados, sem valores inventados.
    const parsedTrade = parseTradeIn(body);
    if (!parsedTrade.ok) return NextResponse.json({ error: parsedTrade.error }, { status: 400 });
    const tradeIn = parsedTrade.tradeIn;
    const settled = computeSettlement(salePrice, tradeIn?.amount ?? 0, discountAmount);
    if (!settled.ok) return NextResponse.json({ error: settled.error }, { status: 400 });
    const { netPrice, tradeInValue, cashAmount } = settled.settlement;

    if (tradeIn?.plate) {
      const dupPlate = await prisma.motorcycle.findUnique({ where: { plate: tradeIn.plate } });
      if (dupPlate) {
        return NextResponse.json({ error: 'A placa da moto da troca já está cadastrada no estoque.' }, { status: 400 });
      }
    }
    if (tradeIn?.chassis) {
      const dupChassis = await prisma.motorcycle.findFirst({ where: { chassis: tradeIn.chassis } });
      if (dupChassis) {
        return NextResponse.json({ error: 'O chassi da moto da troca já está cadastrado no estoque.' }, { status: 400 });
      }
    }

    // 1. Busca a moto e seus custos
    const moto = await prisma.motorcycle.findUnique({
      where: { id: motorcycleId },
      include: { costs: true },
    });

    if (!moto) {
      return NextResponse.json({ error: 'Moto não encontrada' }, { status: 404 });
    }

    if (moto.status === 'VENDIDA') {
      return NextResponse.json({ error: 'Esta moto já foi vendida anteriormente.' }, { status: 400 });
    }
    const activeSale = await prisma.sale.findFirst({ where: { motorcycleId: moto.id, status: 'ATIVA' } });
    if (activeSale) {
      return NextResponse.json({ error: 'Esta moto já tem uma venda ativa.' }, { status: 400 });
    }
    if (moto.status === REVIEW_STATUS) {
      return NextResponse.json({ error: 'Esta moto ainda é um pré-cadastro aguardando revisão do gerente.' }, { status: 409 });
    }

    // 2. Calcula custo real e lucro bruto
    const costBasis = moto.costs.reduce((acc, c) => acc + c.amount, 0);
    const numSalePrice = netPrice; // preço já líquido de desconto
    const grossProfit = numSalePrice - costBasis;
    const discountNote = netPrice < Number(salePrice)
      ? `Desconto concedido: R$ ${(Number(salePrice) - netPrice).toLocaleString('pt-BR')} (preço de tabela R$ ${Number(salePrice).toLocaleString('pt-BR')}).`
      : '';

    // 3. Vendedor: o próprio usuário logado. ADMIN/GERENTE podem lançar em nome de outro vendedor ativo.
    let seller = await prisma.user.findUnique({ where: { id: auth.id } });
    if (
      auth.role !== 'VENDEDOR' &&
      typeof sellerEmail === 'string' &&
      sellerEmail.trim().toLowerCase() !== auth.email
    ) {
      seller = await prisma.user.findFirst({
        where: { email: sellerEmail.trim().toLowerCase(), active: true },
      });
    }
    if (!seller) {
      return NextResponse.json({ error: 'Vendedor não encontrado ou inativo' }, { status: 400 });
    }

    // 4. Executa a transação completa
    const result = await prisma.$transaction(async (tx) => {
      // Cliente existente só é reaproveitado se telefone E (documento ou nome) baterem.
      // COR-06: telefone igual não basta — evita gravar a venda no cadastro de outra pessoa.
      const docDigits = typeof customerDocument === 'string' ? customerDocument.replace(/\D/g, '') : '';
      let customer = await tx.customer.findFirst({
        where: {
          phone: customerPhone,
          OR: [
            ...(docDigits ? [{ document: customerDocument }, { document: docDigits }] : []),
            { name: { equals: String(customerName).trim(), mode: 'insensitive' as const } },
          ],
        },
      });

      if (!customer) {
        customer = await tx.customer.create({
          data: {
            name: customerName,
            phone: customerPhone,
            document: customerDocument || null,
            email: customerEmail || null,
            ...buyerAddressFilled,
          },
        });
      } else if (Object.keys(buyerAddressFilled).length) {
        customer = await tx.customer.update({ where: { id: customer.id }, data: buyerAddressFilled });
      }

      // Registra a Venda
      const sale = await tx.sale.create({
        data: {
          motorcycleId: moto.id,
          customerId: customer.id,
          sellerId: seller.id,
          salePrice: numSalePrice,
          costBasis,
          grossProfit,
          paymentType,
          entryAmount: Number(entryAmount),
          financedAmount: Number(financedAmount),
          tradeInAmount: tradeInValue,
          tradeInPlate: tradeIn?.plate ?? null,
          tradeInModel: tradeIn ? `${tradeIn.brand} ${tradeIn.model} ${tradeIn.year}` : null,
          notes: [notes, discountNote].filter(Boolean).join(' ') || null,
        },
      });

      // Atualiza o status da moto para VENDIDA e remove da vitrine pública
      await tx.motorcycle.update({
        where: { id: moto.id },
        data: {
          status: 'VENDIDA',
          isPublic: false,
        },
      });

      // COR-04: moto recebida na troca entra como pré-cadastro AGUARDANDO_REVISAO,
      // fora da vitrine, vinculada ao proprietário e à venda (marcador da venda no custo).
      let createdTradeInMoto = null;
      if (tradeIn) {
        // Proprietário: o próprio comprador, salvo quando outro for informado.
        let owner = customer;
        if (tradeIn.ownerName && tradeIn.ownerName.toLowerCase() !== customer.name.trim().toLowerCase()) {
          owner =
            (tradeIn.ownerDocument
              ? await tx.customer.findFirst({ where: { document: tradeIn.ownerDocument } })
              : null) ??
            (await tx.customer.create({
              data: {
                name: tradeIn.ownerName,
                document: tradeIn.ownerDocument,
                phone: '',
                roles: 'FORNECEDOR',
                notes: `Proprietário de moto recebida na troca (venda ${sale.id}).`,
              },
            }));
        }

        const costs: { category: string; description: string; amount: number; status: string; supplierId: string; createdByName: string }[] = [
          {
            category: 'AQUISICAO',
            description: `Avaliação na troca da venda ${sale.id}`,
            amount: tradeIn.amount,
            status: 'PAGO',
            supplierId: owner.id,
            createdByName: auth.name,
          },
        ];
        if (tradeIn.debtsAmount > 0) {
          costs.push({
            category: 'DOCUMENTACAO',
            description: `Débitos conhecidos na troca (venda ${sale.id}): ${tradeIn.debtsDescription || 'não detalhados'}`,
            amount: tradeIn.debtsAmount,
            status: 'PREVISTO',
            supplierId: owner.id,
            createdByName: auth.name,
          });
        }

        createdTradeInMoto = await tx.motorcycle.create({
          data: {
            branchId: moto.branchId,
            plate: tradeIn.plate,
            chassis: tradeIn.chassis,
            brand: tradeIn.brand,
            model: tradeIn.model,
            yearMfg: tradeIn.year,
            yearModel: tradeIn.year,
            color: tradeIn.color,
            mileage: tradeIn.mileage,
            status: REVIEW_STATUS,
            isPublic: false,
            // Sugestão inicial a ser revista pelo gerente na aprovação do pré-cadastro.
            publicPrice: Math.round(tradeIn.amount * 1.25),
            location: 'Pátio de Entrada / Trocas',
            supplierId: owner.id,
            description: `Recebida na troca pela venda da moto ${moto.brand} ${moto.model}${moto.plate ? ` (${moto.plate})` : ''}. Proprietário: ${owner.name}.${tradeIn.debtsAmount > 0 ? ` Débitos conhecidos: R$ ${tradeIn.debtsAmount.toLocaleString('pt-BR')} (${tradeIn.debtsDescription || 'não detalhados'}).` : ''}`,
            costs: { create: costs },
            statusHistory: {
              create: [
                {
                  fromStatus: 'AGUARDANDO_ENTRADA',
                  toStatus: REVIEW_STATUS,
                  reason: `Entrada por troca na venda ${sale.id.slice(0, 8)}; aguardando revisão do gerente.`,
                  userName: auth.name,
                },
              ],
            },
          },
        });

        if (tradeIn.debtsAmount > 0) {
          await tx.financialEntry.create({
            data: {
              motorcycleId: createdTradeInMoto.id,
              type: 'DESPESA',
              category: 'DEBITOS_VEICULO',
              description: `Débitos da moto recebida na troca (${tradeIn.brand} ${tradeIn.model} ${tradeIn.plate ?? 'sem placa'}): ${tradeIn.debtsDescription || 'não detalhados'}`,
              amount: tradeIn.debtsAmount,
              dueDate: new Date(),
              status: 'PENDENTE',
              customerId: owner.id,
            },
          });
        }
      }

      // Títulos da venda: o recebimento em dinheiro é a diferença (preço líquido − troca);
      // a moto recebida na troca vira entrada PENDENTE de mesmo valor (soma = preço líquido).
      if (cashAmount > 0) {
        await tx.financialEntry.create({
          data: {
            motorcycleId: moto.id,
            type: 'RECEITA',
            category: 'VENDA_MOTO',
            description: `Venda ${moto.brand} ${moto.model} · Cliente ${customer.name}`,
            amount: cashAmount,
            dueDate: new Date(),
            paymentDate: new Date(),
            status: 'PAGO',
          },
        });
      }
      if (tradeInValue > 0) {
        await tx.financialEntry.create({
          data: {
            motorcycleId: moto.id,
            type: 'RECEITA',
            category: 'VENDA_MOTO',
            description: `Entrada pendente: moto recebida na troca (${tradeIn ? `${tradeIn.brand} ${tradeIn.model}` : 'sem modelo'} ${tradeIn?.plate ?? 'sem placa'}) · venda ${sale.id.slice(0, 8)}`,
            amount: tradeInValue,
            dueDate: new Date(),
            status: 'PENDENTE',
          },
        });
      }

      // Se houver lead com essa moto e telefone, marca como GANHO
      const relatedLead = await tx.lead.findFirst({
        where: { motorcycleId: moto.id },
      });
      if (relatedLead) {
        await tx.lead.update({
          where: { id: relatedLead.id },
          data: { stage: 'GANHO' },
        });
      }

      return { sale, customer, moto, tradeInMoto: createdTradeInMoto };
    });

    await logAudit({
      userId: auth.id,
      action: 'SALE_CREATE',
      entity: 'Sale',
      entityId: result.sale.id,
      details: `Venda formalizada: Moto ${moto.brand} ${moto.model} (${moto.plate ?? 'sem placa'}) faturada por R$ ${numSalePrice.toLocaleString('pt-BR')} para o comprador ${customerName}. Margem bruta: R$ ${grossProfit.toLocaleString('pt-BR')}.${tradeIn ? ` Troca: ${tradeIn.brand} ${tradeIn.model} ${tradeIn.year} avaliada em R$ ${tradeInValue.toLocaleString('pt-BR')} (moto ${result.tradeInMoto?.id ?? '-'}); diferença em dinheiro R$ ${cashAmount.toLocaleString('pt-BR')}.` : ''}`,
      ipAddress: extractClientIp(request),
    });

    // PRD 11: Retirada imediata de veículo vendido dos portais integrados.
    // Etapa 6: falha não some no log. Fica na trilha, o anúncio fica com status ERROR
    // e a manutenção de integrações tenta de novo (até 5 vezes, depois alerta crítico).
    try {
      const removal = await autoRemoveSoldVehicleFromPortals(moto.id, seller.name);
      const failed = (removal as any[]).filter((r) => r && 'error' in r);
      if (failed.length) {
        await logAudit({
          userId: auth.id,
          action: 'PORTAL_UNPUBLISH_FAILED',
          entity: 'Motorcycle',
          entityId: moto.id,
          details: `Retirada do anúncio da moto vendida ${moto.brand} ${moto.model} falhou em ${failed.map((f) => f.provider).join(', ')}. Nova tentativa automática agendada.`,
          ipAddress: extractClientIp(request),
        });
      }
    } catch (portalErr) {
      logError('Falha na despublicação de portais após venda', portalErr, { motorcycleId: moto.id, saleId: result.sale.id });
      await logAudit({
        userId: auth.id,
        action: 'PORTAL_UNPUBLISH_FAILED',
        entity: 'Motorcycle',
        entityId: moto.id,
        details: `Retirada dos anúncios da moto vendida ${moto.brand} ${moto.model} não pôde ser iniciada. Nova tentativa automática agendada.`,
        ipAddress: extractClientIp(request),
      });
    }

    if (!canViewFinancialCosts(auth.role)) {
      const { costBasis: _c, grossProfit: _g, ...sale } = result.sale;
      return NextResponse.json(
        {
          ...result,
          sale,
          moto: redactMotoForRole(result.moto, false),
          tradeInMoto: result.tradeInMoto ? redactMotoForRole(result.tradeInMoto, false) : null,
          settlement: settled.settlement,
        },
        { status: 201 }
      );
    }
    return NextResponse.json({ ...result, settlement: settled.settlement }, { status: 201 });
  } catch (error: any) {
    logError('Erro ao concretizar venda:', error);
    return NextResponse.json({ error: publicMessage(error, 'Erro ao concretizar venda') }, { status: 500 });
  }
}

export const GET = withRequest(GET_handler);
export const POST = withRequest(POST_handler);
