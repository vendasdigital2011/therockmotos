// Regras do cadastro de pessoa (PRD 19: COR-07 e COR-08). Funções puras, sem imports,
// para rodar direto no node --test.

/** CPF/CNPJ com só os 2 últimos dígitos visíveis (mesma regra de documents-br). */
function maskDoc(value: string): string {
  const d = value.replace(/\D/g, '');
  return d.length <= 2 ? '••' : '•'.repeat(d.length - 2) + d.slice(-2);
}

/** Campos que um cadastro de pessoa pode ter alterados. */
export const EDITABLE_FIELDS = [
  'name',
  'tradeName',
  'personType',
  'roles',
  'document',
  'phone',
  'email',
  'postalCode',
  'address',
  'neighborhood',
  'city',
  'state',
  'notes',
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

const UFS = new Set([
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
]);

export function normalizeCep(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const d = value.replace(/\D/g, '');
  return d.length === 8 ? `${d.slice(0, 5)}-${d.slice(5)}` : 'INVALIDO';
}

export function normalizeUf(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const uf = value.trim().toUpperCase();
  return UFS.has(uf) ? uf : 'INVALIDO';
}

/**
 * Monta o logradouro com número e complemento no campo `address`
 * (o schema guarda o endereço numa coluna; número e complemento vão junto).
 */
export function composeAddress(street: unknown, number: unknown, complement: unknown): string | null {
  const s = typeof street === 'string' ? street.trim() : '';
  const n = typeof number === 'string' || typeof number === 'number' ? String(number).trim() : '';
  const c = typeof complement === 'string' ? complement.trim() : '';
  if (!s) return null;
  return `${s}${n ? `, ${n}` : ', s/n'}${c ? ` - ${c}` : ''}`.slice(0, 200);
}

/** Inverso de composeAddress, para editar um endereço já salvo. */
export function splitAddress(address: string | null | undefined): { street: string; number: string; complement: string } {
  if (!address) return { street: '', number: '', complement: '' };
  const m = address.match(/^(.*?), (s\/n|[^,]+?)(?: - (.*))?$/);
  if (!m) return { street: address, number: '', complement: '' };
  return { street: m[1], number: m[2] === 's/n' ? '' : m[2], complement: m[3] ?? '' };
}

/** Lista "campo: antes → depois" só do que mudou. Documento e telefone saem mascarados. */
export function describeChanges(before: Record<string, any>, after: Record<string, any>): string[] {
  const out: string[] = [];
  for (const f of EDITABLE_FIELDS) {
    if (!(f in after)) continue;
    const a = before[f] ?? null;
    const b = after[f] ?? null;
    if (a === b) continue;
    const show = (v: any) => {
      if (v === null || v === '') return '(vazio)';
      if (f === 'document') return maskDoc(String(v));
      if (f === 'phone') return `••••${String(v).slice(-2)}`;
      return String(v).slice(0, 80);
    };
    out.push(`${f}: ${show(a)} → ${show(b)}`);
  }
  return out;
}
