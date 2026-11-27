import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { logAudit, extractClientIp } from '@/lib/audit';
import { logError } from '@/lib/logger';
import { publicMessage } from '@/lib/errors';
import { withRequest } from '@/lib/request-context';

async function GET_handler(request: Request) {
  const auth = await requireUser(['ADMIN', 'GERENTE', 'FINANCEIRO']);
  if (auth instanceof NextResponse) return auth;

  try {
    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type'); // RECEITA, DESPESA
    const status = searchParams.get('status'); // PENDENTE, PAGO, CANCELADO
    const regime = searchParams.get('regime') || 'CAIXA'; // CAIXA ou COMPETENCIA

    // 1. Contas Financeiras / Bancárias
    const accounts = await prisma.financialAccount.findMany({
      where: { active: true },
      orderBy: { name: 'asc' },
    });

    // 2. Filtros de títulos
    const whereClause: any = {};
    if (type && type !== 'ALL') whereClause.type = type;
    if (status && status !== 'ALL') whereClause.status = status;

    const entries = await prisma.financialEntry.findMany({
      where: whereClause,
      include: {
        financialAccount: {
          select: { id: true, name: true, type: true, bankName: true },
        },
        customer: {
          select: { id: true, name: true, tradeName: true, roles: true, phone: true },
        },
        motorcycle: {
          select: { id: true, brand: true, model: true, plate: true },
        },
      },
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }],
    });

    // 3. Métricas de Caixa
    const now = new Date();
    const saldoTotalContas = accounts.reduce((acc, a) => acc + a.currentBalance, 0);

    const allEntries = await prisma.financialEntry.findMany();

    const totalAReceber = allEntries
      .filter((e) => e.type === 'RECEITA' && e.status === 'PENDENTE')
      .reduce((acc, e) => acc + e.amount, 0);

    const totalAPagar = allEntries
      .filter((e) => e.type === 'DESPESA' && e.status === 'PENDENTE')
      .reduce((acc, e) => acc + e.amount, 0);

    const totalAtrasado = allEntries
      .filter((e) => e.status === 'PENDENTE' && new Date(e.dueDate) < now)
      .reduce((acc, e) => acc + e.amount, 0);

    // 4. Estrutura do DRE Gerencial (Demonstrativo de Resultado)
    // Calcula com base nos registros do mês (regime de Caixa ou Competência)
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);

    const dreEntries = allEntries.filter((e) => {
      const dateToCompare = regime === 'CAIXA' ? (e.paymentDate || e.dueDate) : e.competenceDate;
      const d = new Date(dateToCompare);
      return d >= startOfMonth && d <= endOfMonth && (regime === 'CAIXA' ? e.status === 'PAGO' : e.status !== 'CANCELADO');
    });

    // (A) Receita Bruta
    const receitaVendas = dreEntries
      .filter((e) => e.type === 'RECEITA' && e.category === 'VENDA_MOTO')
      .reduce((acc, e) => acc + e.amount, 0);

    const receitaComissoesFinan = dreEntries
      .filter((e) => e.type === 'RECEITA' && e.category === 'COMISSAO_FINANCIAMENTO')
      .reduce((acc, e) => acc + e.amount, 0);

    const outrasReceitas = dreEntries
      .filter((e) => e.type === 'RECEITA' && e.category !== 'VENDA_MOTO' && e.category !== 'COMISSAO_FINANCIAMENTO')
      .reduce((acc, e) => acc + e.amount, 0);

    const receitaBrutaTotal = receitaVendas + receitaComissoesFinan + outrasReceitas;

    // (B) Deduções e Impostos
    const impostosDeducoes = dreEntries
      .filter((e) => e.type === 'DESPESA' && e.category === 'IMPOSTOS')
      .reduce((acc, e) => acc + e.amount, 0);

    // (C) Receita Líquida
    const receitaLiquida = Math.max(0, receitaBrutaTotal - impostosDeducoes);

    // (D) Custos Diretos / CMV (Custo das Mercadorias Vendidas)
    const custoAquisicaoMotos = dreEntries
      .filter((e) => e.type === 'DESPESA' && e.category === 'AQUISICAO_VEICULO')
      .reduce((acc, e) => acc + e.amount, 0);

    const custoOficinaPecas = dreEntries
      .filter((e) => e.type === 'DESPESA' && (e.category === 'OFICINA_MECANICA' || e.category === 'PECAS' || e.category === 'ESTETICA'))
      .reduce((acc, e) => acc + e.amount, 0);

    const custoDocumentacaoDetran = dreEntries
      .filter((e) => e.type === 'DESPESA' && e.category === 'DOCUMENTACAO')
      .reduce((acc, e) => acc + e.amount, 0);

    const cmvTotal = custoAquisicaoMotos + custoOficinaPecas + custoDocumentacaoDetran;

    // (E) Lucro Bruto Operacional (Margem de Contribuição)
    const lucroBruto = receitaLiquida - cmvTotal;
    const margemBrutaPercentual = receitaLiquida > 0 ? (lucroBruto / receitaLiquida) * 100 : 0;

    // (F) Despesas Operacionais Fixas & Variáveis
    const despesasAluguel = dreEntries
      .filter((e) => e.type === 'DESPESA' && e.category === 'ALUGUEL')
      .reduce((acc, e) => acc + e.amount, 0);

    const despesasMarketing = dreEntries
      .filter((e) => e.type === 'DESPESA' && e.category === 'MARKETING_ANUNCIOS')
      .reduce((acc, e) => acc + e.amount, 0);

    const despesasComissoesPessoal = dreEntries
      .filter((e) => e.type === 'DESPESA' && e.category === 'COMISSAO')
      .reduce((acc, e) => acc + e.amount, 0);

    const outrasDespesasOperacionais = dreEntries
      .filter((e) => e.type === 'DESPESA' && e.category === 'DESPESA_OPERACIONAL')
      .reduce((acc, e) => acc + e.amount, 0);

    const totalDespesasOperacionais = despesasAluguel + despesasMarketing + despesasComissoesPessoal + outrasDespesasOperacionais;

    // (G) Resultado Operacional / EBITDA Gerencial
    const resultadoOperacional = lucroBruto - totalDespesasOperacionais;

    // (H) Lucro Líquido Final
    const lucroLiquido = resultadoOperacional;
    const margemLiquidaPercentual = receitaLiquida > 0 ? (lucroLiquido / receitaLiquida) * 100 : 0;

    return NextResponse.json({
      accounts,
      entries,
      kpis: {
        saldoTotalContas,
        totalAReceber,
        totalAPagar,
        totalAtrasado,
      },
      dre: {
        periodo: `${now.toLocaleString('pt-BR', { month: 'long' })} / ${now.getFullYear()}`,
        regime,
        receitaBruta: {
          total: receitaBrutaTotal,
          vendasMotos: receitaVendas,
          comissoesFinanciamento: receitaComissoesFinan,
          outrasReceitas: outrasReceitas,
        },
        deducoesImpostos: impostosDeducoes,
        receitaLiquida,
        cmv: {
          total: cmvTotal,
          aquisicaoMotos: custoAquisicaoMotos,
          oficinaEstetica: custoOficinaPecas,
          despachanteDetran: custoDocumentacaoDetran,
        },
        lucroBruto,
        margemBrutaPercentual: margemBrutaPercentual.toFixed(1),
        despesasOperacionais: {
          total: totalDespesasOperacionais,
          aluguelShowroom: despesasAluguel,
          marketingAnuncios: despesasMarketing,
          comissoesEquipe: despesasComissoesPessoal,
          utilidadesGerais: outrasDespesasOperacionais,
        },
        resultadoOperacional,
        lucroLiquido,
        margemLiquidaPercentual: margemLiquidaPercentual.toFixed(1),
      },
    });
  } catch (error: any) {
    logError('Erro no módulo financeiro:', error);
    return NextResponse.json({ error: publicMessage(error, 'Erro ao carregar dados financeiros') }, { status: 500 });
  }
}

async function POST_handler(request: Request) {
  const auth = await requireUser(['ADMIN', 'FINANCEIRO']);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    const {
      type = 'DESPESA',
      category = 'DESPESA_OPERACIONAL',
      description,
      amount,
      dueDate,
      costCenter = 'SHOWROOM',
      paymentMethod = 'PIX',
      financialAccountId,
      customerId,
      motorcycleId,
      notes,
    } = body;

    if (!description || !amount || !dueDate) {
      return NextResponse.json({ error: 'Descrição, valor e vencimento são obrigatórios' }, { status: 400 });
    }

    const entry = await prisma.financialEntry.create({
      data: {
        type,
        category,
        description,
        amount: Number(amount),
        dueDate: new Date(dueDate),
        competenceDate: new Date(),
        costCenter,
        paymentMethod,
        financialAccountId: financialAccountId || null,
        customerId: customerId || null,
        motorcycleId: motorcycleId || null,
        notes: notes || null,
        status: 'PENDENTE',
      },
      include: {
        financialAccount: true,
        customer: true,
        motorcycle: true,
      },
    });

    await logAudit({
      userId: auth.id,
      action: 'FINANCIAL_ENTRY',
      entity: 'FinancialEntry',
      entityId: entry.id,
      details: `Novo título financeiro lançado: "${entry.description}" (${entry.type}) no valor de R$ ${entry.amount.toLocaleString('pt-BR')}.`,
      ipAddress: extractClientIp(request),
    });

    return NextResponse.json(entry, { status: 201 });
  } catch (error: any) {
    logError('Erro ao criar título financeiro:', error);
    return NextResponse.json({ error: publicMessage(error, 'Erro ao criar título financeiro') }, { status: 500 });
  }
}

async function PATCH_handler(request: Request) {
  const auth = await requireUser(['ADMIN', 'FINANCEIRO']);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    const { entryId, action, financialAccountId, paidAmount, paymentDate } = body;

    if (!entryId) {
      return NextResponse.json({ error: 'ID do lançamento não informado' }, { status: 400 });
    }

    const entry = await prisma.financialEntry.findUnique({ where: { id: entryId } });
    if (!entry) {
      return NextResponse.json({ error: 'Lançamento não encontrado' }, { status: 404 });
    }

    if (entry.status === 'PAGO' || entry.status === 'CANCELADO') {
      return NextResponse.json(
        { error: `Lançamento já está ${entry.status === 'PAGO' ? 'pago' : 'cancelado'}.` },
        { status: 400 }
      );
    }

    if (action === 'BAIXA') {
      const finalPaidAmount = paidAmount !== undefined ? Number(paidAmount) : entry.amount;
      if (!Number.isFinite(finalPaidAmount) || finalPaidAmount <= 0) {
        return NextResponse.json({ error: 'Valor pago inválido' }, { status: 400 });
      }
      // Baixa parcial: acumula em paidAmount e só marca PAGO quando o total
      // cobre o valor do título. Saldo em aberto continua PENDENTE.
      const alreadyPaid = Number(entry.paidAmount ?? 0);
      const remaining = Number(entry.amount) - alreadyPaid;
      const CENT = 0.005;
      if (finalPaidAmount > remaining + CENT) {
        return NextResponse.json(
          { error: `Valor pago maior que o saldo em aberto (R$ ${remaining.toFixed(2)}).` },
          { status: 400 }
        );
      }
      const totalPaid = Math.round((alreadyPaid + finalPaidAmount) * 100) / 100;
      const settled = totalPaid >= Number(entry.amount) - CENT;
      const remainingAfter = Math.max(0, Math.round((Number(entry.amount) - totalPaid) * 100) / 100);
      const targetAccountId = financialAccountId || entry.financialAccountId;

      // COR-05: a baixa movimenta dinheiro, então exige conta (caixa, banco ou PIX) ativa.
      if (!targetAccountId) {
        return NextResponse.json(
          { error: 'Selecione a conta (caixa, banco ou PIX) que recebeu ou pagou o valor. Se não houver nenhuma, cadastre a primeira conta.', code: 'ACCOUNT_REQUIRED' },
          { status: 400 }
        );
      }
      const account = await prisma.financialAccount.findFirst({ where: { id: targetAccountId, active: true } });
      if (!account) {
        return NextResponse.json({ error: 'Conta financeira não encontrada ou inativa.' }, { status: 400 });
      }

      // Executar baixa atômica atualizando o título e o saldo da conta financeira.
      // Trava otimista: só grava se o valor pago ainda for o lido acima. Duplo clique,
      // reenvio ou duas abas ao mesmo tempo não somam a mesma baixa duas vezes.
      const result = await prisma.$transaction(async (tx) => {
        const guarded = await tx.financialEntry.updateMany({
          where: { id: entryId, status: 'PENDENTE', paidAmount: entry.paidAmount },
          data: {
            status: settled ? 'PAGO' : 'PENDENTE',
            paidAmount: totalPaid,
            paymentDate: paymentDate ? new Date(paymentDate) : new Date(),
            financialAccountId: targetAccountId,
          },
        });
        if (guarded.count !== 1) return null;

        const delta = entry.type === 'RECEITA' ? finalPaidAmount : -finalPaidAmount;
        await tx.financialAccount.update({
          where: { id: targetAccountId },
          data: { currentBalance: { increment: delta } },
        });

        return tx.financialEntry.findUnique({ where: { id: entryId } });
      });

      if (!result) {
        return NextResponse.json(
          { error: 'Este título foi alterado por outra operação. Atualize a tela e confira o saldo antes de tentar de novo.', code: 'CONFLICT' },
          { status: 409 }
        );
      }

      await logAudit({
        userId: auth.id,
        action: 'FINANCIAL_BAIXA',
        entity: 'FinancialEntry',
        entityId: entry.id,
        details: `${settled ? 'Liquidação' : 'Baixa parcial'} no título "${entry.description}": pago agora R$ ${finalPaidAmount.toLocaleString('pt-BR')}, total pago R$ ${totalPaid.toLocaleString('pt-BR')}, saldo em aberto R$ ${remainingAfter.toLocaleString('pt-BR')}, conta "${account.name}".`,
        ipAddress: extractClientIp(request),
      });

      return NextResponse.json({ ...result, settled, remaining: remainingAfter });
    }

    if (action === 'CANCELAR') {
      const updated = await prisma.financialEntry.update({
        where: { id: entryId },
        data: { status: 'CANCELADO' },
      });

      await logAudit({
        userId: auth.id,
        action: 'FINANCIAL_CANCEL',
        entity: 'FinancialEntry',
        entityId: entry.id,
        details: `Título financeiro "${entry.description}" (R$ ${entry.amount.toLocaleString('pt-BR')}) foi CANCELADO.`,
        ipAddress: extractClientIp(request),
      });

      return NextResponse.json(updated);
    }

    return NextResponse.json({ error: 'Ação não reconhecida' }, { status: 400 });
  } catch (error: any) {
    logError('Erro ao atualizar título financeiro:', error);
    return NextResponse.json({ error: publicMessage(error, 'Erro ao atualizar título financeiro') }, { status: 500 });
  }
}

async function DELETE_handler(request: Request) {
  const auth = await requireUser(['ADMIN', 'FINANCEIRO']);
  if (auth instanceof NextResponse) return auth;

  try {
    const { searchParams } = new URL(request.url);
    const entryId = searchParams.get('id');

    if (!entryId) {
      return NextResponse.json({ error: 'ID não informado' }, { status: 400 });
    }

    await prisma.financialEntry.delete({ where: { id: entryId } });
    return NextResponse.json({ message: 'Título excluído com sucesso' });
  } catch (error: any) {
    logError('Erro ao excluir título:', error);
    return NextResponse.json({ error: publicMessage(error, 'Erro ao excluir título') }, { status: 500 });
  }
}

export const GET = withRequest(GET_handler);
export const POST = withRequest(POST_handler);
export const PATCH = withRequest(PATCH_handler);
export const DELETE = withRequest(DELETE_handler);
