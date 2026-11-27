import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { isValidDocument, maskDocument } from '@/lib/documents-br';
import { logAudit, extractClientIp } from '@/lib/audit';
import { logError } from '@/lib/logger';
import { withRequest } from '@/lib/request-context';
import { composeAddress, describeChanges, normalizeCep, normalizeUf } from '@/lib/person-rules';

// PRD 19 COR-07/COR-08: consultar, editar e arquivar pessoa.
// Arquivar = inativar (active=false). Nada é apagado: vendas, contratos e títulos
// continuam ligados à pessoa e consultáveis por perfil autorizado.
const SEE_FULL_DOCUMENT = ['ADMIN', 'GERENTE', 'FINANCEIRO'];
const CAN_ARCHIVE = ['ADMIN', 'GERENTE'];
const ROLES_OK = /^(CLIENTE|FORNECEDOR|OFICINA|DESPACHANTE|PARCEIRO)(,(CLIENTE|FORNECEDOR|OFICINA|DESPACHANTE|PARCEIRO))*$/;

type Ctx = { params: Promise<{ id: string }> };

async function GET_handler(_request: Request, { params }: Ctx) {
  const auth = await requireUser();
  if (auth instanceof NextResponse) return auth;
  try {
    const { id } = await params;
    const canSeeDoc = SEE_FULL_DOCUMENT.includes(auth.role);
    const person = await prisma.customer.findUnique({
      where: { id },
      include: {
        sales: { select: { id: true, saleDate: true, salePrice: true, motorcycle: { select: { brand: true, model: true, plate: true } } } },
        leads: { select: { id: true, stage: true, source: true, createdAt: true } },
      },
    });
    // Pessoa arquivada só aparece para quem vê o cadastro completo.
    if (!person || (!person.active && !canSeeDoc)) {
      return NextResponse.json({ error: 'Pessoa não encontrada.' }, { status: 404 });
    }
    return NextResponse.json(canSeeDoc ? person : { ...person, document: maskDocument(person.document) });
  } catch (error) {
    logError('Erro ao buscar pessoa:', error);
    return NextResponse.json({ error: 'Erro ao buscar pessoa' }, { status: 500 });
  }
}

async function PATCH_handler(request: Request, { params }: Ctx) {
  const auth = await requireUser(['ADMIN', 'GERENTE', 'FINANCEIRO', 'VENDEDOR']);
  if (auth instanceof NextResponse) return auth;
  try {
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });

    const current = await prisma.customer.findUnique({ where: { id } });
    if (!current || (!current.active && !CAN_ARCHIVE.includes(auth.role))) {
      return NextResponse.json({ error: 'Pessoa não encontrada.' }, { status: 404 });
    }
    const canSeeDoc = SEE_FULL_DOCUMENT.includes(auth.role);

    const data: Record<string, any> = {};
    const str = (v: unknown, max: number) => (typeof v === 'string' ? (v.trim() ? v.trim().slice(0, max) : null) : undefined);

    if ('name' in body) {
      const name = str(body.name, 120);
      if (!name || name.length < 2) return NextResponse.json({ error: 'Informe o nome.' }, { status: 400 });
      data.name = name;
    }
    if ('tradeName' in body) data.tradeName = str(body.tradeName, 120) ?? null;
    if ('personType' in body) {
      if (!['PF', 'PJ'].includes(body.personType)) return NextResponse.json({ error: 'Tipo de pessoa inválido.' }, { status: 400 });
      data.personType = body.personType;
    }
    if ('roles' in body) {
      if (typeof body.roles !== 'string' || !ROLES_OK.test(body.roles)) {
        return NextResponse.json({ error: 'Papel na operação inválido.' }, { status: 400 });
      }
      data.roles = body.roles;
    }
    if ('phone' in body) {
      const phone = str(body.phone, 30);
      if (!phone || phone.replace(/\D/g, '').length < 10) return NextResponse.json({ error: 'Telefone inválido.' }, { status: 400 });
      const dup = await prisma.customer.findFirst({ where: { phone, id: { not: id } } });
      if (dup) return NextResponse.json({ error: 'Já existe outro cadastro com este telefone.' }, { status: 409 });
      data.phone = phone;
    }
    if ('email' in body) {
      const email = str(body.email, 120)?.toLowerCase() ?? null;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'E-mail inválido.' }, { status: 400 });
      data.email = email;
    }
    // Documento: só quem vê o documento completo altera (vendedor vê mascarado).
    if ('document' in body) {
      if (!canSeeDoc) return NextResponse.json({ error: 'Seu perfil não altera CPF/CNPJ.' }, { status: 403 });
      const doc = str(body.document, 20) ?? null;
      if (doc && !isValidDocument(doc)) return NextResponse.json({ error: 'CPF/CNPJ inválido.' }, { status: 400 });
      if (doc) {
        const dup = await prisma.customer.findFirst({ where: { document: doc, id: { not: id } } });
        if (dup) return NextResponse.json({ error: 'Já existe outro cadastro com este CPF/CNPJ.' }, { status: 409 });
      }
      data.document = doc;
    }
    if ('postalCode' in body) {
      const cep = normalizeCep(body.postalCode);
      if (cep === 'INVALIDO') return NextResponse.json({ error: 'CEP inválido (8 dígitos).' }, { status: 400 });
      data.postalCode = cep;
    }
    if ('street' in body || 'number' in body || 'complement' in body) {
      data.address = composeAddress(body.street, body.number, body.complement);
    } else if ('address' in body) {
      data.address = str(body.address, 200) ?? null;
    }
    if ('neighborhood' in body) data.neighborhood = str(body.neighborhood, 80) ?? null;
    if ('city' in body) data.city = str(body.city, 80) ?? null;
    if ('state' in body) {
      const uf = normalizeUf(body.state);
      if (uf === 'INVALIDO') return NextResponse.json({ error: 'UF inválida.' }, { status: 400 });
      data.state = uf;
    }
    if ('notes' in body) data.notes = str(body.notes, 1000) ?? null;

    const changes = describeChanges(current, data);
    if (changes.length === 0) {
      return NextResponse.json(canSeeDoc ? current : { ...current, document: maskDocument(current.document) });
    }

    const updated = await prisma.customer.update({ where: { id }, data });
    await logAudit({
      userId: auth.id,
      action: 'PERSON_UPDATE',
      entity: 'Customer',
      entityId: id,
      details: `Cadastro de ${current.name} alterado por ${auth.name}: ${changes.join('; ')}.`,
      ipAddress: extractClientIp(request),
    });
    return NextResponse.json(canSeeDoc ? updated : { ...updated, document: maskDocument(updated.document) });
  } catch (error) {
    logError('Erro ao editar pessoa:', error);
    return NextResponse.json({ error: 'Erro ao editar pessoa' }, { status: 500 });
  }
}

// Arquivar / reativar.
async function POST_handler(request: Request, { params }: Ctx) {
  const auth = await requireUser(['ADMIN', 'GERENTE']);
  if (auth instanceof NextResponse) return auth;
  try {
    const { id } = await params;
    const body = await request.json().catch(() => null);
    const action = body?.action;
    if (action !== 'archive' && action !== 'unarchive') {
      return NextResponse.json({ error: 'Ação não reconhecida.' }, { status: 400 });
    }
    const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
    if (action === 'archive' && reason.length < 3) {
      return NextResponse.json({ error: 'Informe o motivo do arquivamento.' }, { status: 400 });
    }
    const current = await prisma.customer.findUnique({
      where: { id },
      include: { _count: { select: { sales: true, financialEntries: true, leads: true } } },
    });
    if (!current) return NextResponse.json({ error: 'Pessoa não encontrada.' }, { status: 404 });

    const active = action === 'unarchive';
    if (current.active === active) {
      return NextResponse.json({ error: active ? 'O cadastro já está ativo.' : 'O cadastro já está arquivado.' }, { status: 409 });
    }
    const updated = await prisma.customer.update({ where: { id }, data: { active } });
    await logAudit({
      userId: auth.id,
      action: active ? 'PERSON_UNARCHIVE' : 'PERSON_ARCHIVE',
      entity: 'Customer',
      entityId: id,
      details: `Cadastro de ${current.name} ${active ? 'reativado' : 'arquivado'} por ${auth.name}${reason ? `. Motivo: "${reason}"` : ''}. Vínculos preservados: ${current._count.sales} venda(s), ${current._count.financialEntries} título(s), ${current._count.leads} lead(s).`,
      ipAddress: extractClientIp(request),
    });
    return NextResponse.json({ success: true, active: updated.active });
  } catch (error) {
    logError('Erro ao arquivar pessoa:', error);
    return NextResponse.json({ error: 'Erro ao arquivar pessoa' }, { status: 500 });
  }
}

export const GET = withRequest(GET_handler);
export const PATCH = withRequest(PATCH_handler);
export const POST = withRequest(POST_handler);
