import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { logAudit, extractClientIp } from '@/lib/audit';
import { logError } from '@/lib/logger';
import { withRequest } from '@/lib/request-context';

// COR-05: contas financeiras (caixa, banco ou PIX) usadas na baixa de títulos.
const ACCOUNT_TYPES = ['CAIXA', 'BANCO', 'PIX'] as const;

async function GET_handler() {
  const auth = await requireUser(['ADMIN', 'GERENTE', 'FINANCEIRO']);
  if (auth instanceof NextResponse) return auth;

  try {
    const accounts = await prisma.financialAccount.findMany({
      where: { active: true },
      orderBy: { name: 'asc' },
    });
    return NextResponse.json({ accounts });
  } catch (error) {
    logError('Erro ao listar contas financeiras:', error);
    return NextResponse.json({ error: 'Erro ao listar contas financeiras' }, { status: 500 });
  }
}

async function POST_handler(request: Request) {
  const auth = await requireUser(['ADMIN', 'FINANCEIRO']);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json().catch(() => null);
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const type = typeof body?.type === 'string' ? body.type.toUpperCase() : '';
    const bankName = typeof body?.bankName === 'string' && body.bankName.trim() ? body.bankName.trim().slice(0, 80) : null;
    const initialBalance = body?.initialBalance === undefined || body?.initialBalance === '' ? 0 : Number(body.initialBalance);

    if (name.length < 2 || name.length > 80) {
      return NextResponse.json({ error: 'Informe o nome da conta (2 a 80 caracteres).' }, { status: 400 });
    }
    if (!(ACCOUNT_TYPES as readonly string[]).includes(type)) {
      return NextResponse.json({ error: 'Tipo de conta inválido. Use CAIXA, BANCO ou PIX.' }, { status: 400 });
    }
    if (!Number.isFinite(initialBalance) || Math.abs(initialBalance) > 100_000_000) {
      return NextResponse.json({ error: 'Saldo inicial inválido.' }, { status: 400 });
    }

    const duplicate = await prisma.financialAccount.findFirst({
      where: { active: true, name: { equals: name, mode: 'insensitive' } },
    });
    if (duplicate) {
      return NextResponse.json({ error: 'Já existe uma conta ativa com esse nome.' }, { status: 409 });
    }

    const account = await prisma.financialAccount.create({
      data: {
        name,
        type,
        bankName,
        currentBalance: Math.round(initialBalance * 100) / 100,
      },
    });

    await logAudit({
      userId: auth.id,
      action: 'FINANCIAL_ACCOUNT_CREATE',
      entity: 'FinancialAccount',
      entityId: account.id,
      details: `Conta financeira "${account.name}" (${account.type}) criada por ${auth.name} com saldo inicial de R$ ${account.currentBalance.toLocaleString('pt-BR')}.`,
      ipAddress: extractClientIp(request),
    });

    return NextResponse.json(account, { status: 201 });
  } catch (error) {
    logError('Erro ao criar conta financeira:', error);
    return NextResponse.json({ error: 'Erro ao criar conta financeira' }, { status: 500 });
  }
}

export const GET = withRequest(GET_handler);
export const POST = withRequest(POST_handler);
