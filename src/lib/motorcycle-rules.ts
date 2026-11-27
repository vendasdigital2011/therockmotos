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
