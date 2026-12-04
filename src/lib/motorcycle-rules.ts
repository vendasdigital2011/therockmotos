// Regras de moto compartilhadas pelas rotas (PRD 19: COR-02 e COR-03).

export const REVIEW_STATUS = 'AGUARDANDO_REVISAO';
export const MAX_PUBLIC_PRICE = 5_000_000;

/** Quem aprova pré-cadastro, altera preço público e publica na vitrine. */
export const MANAGER_ROLES = ['ADMIN', 'GERENTE'];

export function isManager(role: string): boolean {
  return MANAGER_ROLES.includes(role);
}

/** Valida preço público. Retorna o número ou uma mensagem de erro segura. */
export function parsePublicPrice(value: unknown): { ok: true; price: number } | { ok: false; error: string } {
  if (value === null || value === undefined || value === '') {
    return { ok: false, error: 'Informe o preço público.' };
  }
  const price = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  if (!Number.isFinite(price)) return { ok: false, error: 'Preço público inválido.' };
  if (price <= 0) return { ok: false, error: 'O preço público precisa ser maior que zero.' };
  if (price > MAX_PUBLIC_PRICE) {
    return { ok: false, error: `O preço público não pode passar de R$ ${MAX_PUBLIC_PRICE.toLocaleString('pt-BR')}.` };
  }
  return { ok: true, price: Math.round(price * 100) / 100 };
}

// COR-10: documentos que podem faltar na moto (lista fechada, para filtro e relatório).
export const VEHICLE_DOCUMENTS: Record<string, string> = {
  CRLV: 'CRLV',
  ATPV: 'ATPV-e / recibo de transferência',
  LAUDO_VISTORIA: 'Laudo de vistoria',
  CHAVE_RESERVA: 'Chave reserva',
  MANUAL: 'Manual do proprietário',
  NOTA_FISCAL: 'Nota fiscal de compra',
  QUITACAO: 'Comprovante de quitação',
  PROCURACAO: 'Procuração',
};

/** Recebe lista de códigos (ou JSON) e devolve JSON normalizado, null se vazia, ou erro. */
export function parseMissingDocuments(value: unknown): { ok: true; json: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null || value === '') return { ok: true, json: null };
  let list: unknown = value;
  if (typeof value === 'string') {
    try { list = JSON.parse(value); } catch { return { ok: false, error: 'Lista de documentos inválida.' }; }
  }
  if (!Array.isArray(list)) return { ok: false, error: 'Lista de documentos inválida.' };
  const codes = [...new Set(list.map((c) => String(c).trim().toUpperCase()))];
  const unknown = codes.filter((c) => !(c in VEHICLE_DOCUMENTS));
  if (unknown.length) return { ok: false, error: `Documento desconhecido: ${unknown.join(', ')}.` };
  return { ok: true, json: codes.length ? JSON.stringify(codes.sort()) : null };
}

export function missingDocumentsList(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((c) => typeof c === 'string') : [];
  } catch {
    return [];
  }
}

// UFs do Brasil (mesma lista de person-rules; duplicada para manter este arquivo sem imports).
const UFS = new Set([
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
]);

/** Município e UF de emplacamento: texto livre curto e UF válida. */
export function parsePlateLocation(city: unknown, state: unknown):
  { ok: true; city: string | null; state: string | null } | { ok: false; error: string } {
  const c = typeof city === 'string' && city.trim() ? city.trim().slice(0, 80) : null;
  let uf: string | null = null;
  if (typeof state === 'string' && state.trim()) {
    uf = state.trim().toUpperCase();
    if (!UFS.has(uf)) return { ok: false, error: 'UF de emplacamento inválida.' };
  }
  return { ok: true, city: c, state: uf };
}

/**
 * Chassi (VIN): 17 caracteres, letras e números, sem I, O e Q.
 * Vazio = null (não informado). Retorna o valor normalizado ou erro.
 */
export function parseChassis(value: unknown): { ok: true; chassis: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null || String(value).trim() === '') return { ok: true, chassis: null };
  const v = String(value).toUpperCase().replace(/[\s.-]/g, '');
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) {
    return { ok: false, error: 'Chassi inválido: são 17 letras e números (sem I, O e Q).' };
  }
  return { ok: true, chassis: v };
}

/** Renavam: 9 a 11 dígitos (os antigos têm 9; hoje são 11). Vazio = null. */
export function parseRenavam(value: unknown): { ok: true; renavam: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null || String(value).trim() === '') return { ok: true, renavam: null };
  const v = String(value).replace(/\D/g, '');
  if (v.length < 9 || v.length > 11) return { ok: false, error: 'Renavam inválido: são 9 a 11 dígitos.' };
  return { ok: true, renavam: v };
}

/** Mantém só os 4 últimos caracteres (chassi). */
export function maskTail(value: string | null | undefined, keep = 4): string | null {
  if (!value) return null;
  const v = String(value);
  return v.length <= keep ? '•'.repeat(v.length) : '•'.repeat(v.length - keep) + v.slice(-keep);
}

/**
 * Remove da moto o que perfis sem acesso financeiro não podem ver:
 * custos, renavam, chassi completo e documento do fornecedor.
 */
export function redactMotoForRole<T extends Record<string, any>>(moto: T, canViewCosts: boolean): T {
  if (canViewCosts) return moto;
  return {
    ...moto,
    costs: [],
    chassis: maskTail(moto.chassis),
    renavam: null,
    supplier: moto.supplier ? { id: moto.supplier.id, name: moto.supplier.name, tradeName: moto.supplier.tradeName ?? null } : moto.supplier,
  };
}
