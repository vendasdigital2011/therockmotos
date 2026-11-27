// Regras da venda com troca (PRD 19, COR-04). Funções puras, testáveis.

export type TradeIn = {
  brand: string;
  model: string;
  year: number;
  color: string;
  mileage: number;
  plate: string | null;
  chassis: string | null;
  amount: number; // valor de avaliação
  ownerName: string | null; // proprietário (vazio = o próprio comprador)
  ownerDocument: string | null;
  debtsAmount: number; // débitos conhecidos (multas, IPVA, quitação)
  debtsDescription: string | null;
};

export type SaleSettlement = {
  netPrice: number; // preço da venda menos descontos
  tradeInValue: number;
  cashAmount: number; // diferença a receber em dinheiro
};

const round2 = (n: number) => Math.round(n * 100) / 100;

function num(value: unknown): number {
  if (value === null || value === undefined || value === '') return NaN;
  return typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
}

function text(value: unknown, max = 80): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

/** Placa brasileira antiga (ABC1234) ou Mercosul (ABC1D23). */
export function normalizePlate(value: unknown): string | null {
  const t = text(value, 10);
  if (!t) return null;
  return t.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidPlate(plate: string): boolean {
  return /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plate);
}

/**
 * Lê os dados da moto recebida na troca. Sem valores inventados: o que é
 * obrigatório e falta vira erro; quilometragem ausente vira 0 (a revisar).
 */
export function parseTradeIn(body: any, nowYear = new Date().getFullYear()):
  { ok: true; tradeIn: TradeIn | null } | { ok: false; error: string } {
  const amount = num(body?.tradeInAmount);
  const hasTrade = body?.paymentType === 'TROCA' || (Number.isFinite(amount) && amount > 0);
  if (!hasTrade) return { ok: true, tradeIn: null };

  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Informe o valor de avaliação da moto recebida na troca.' };
  }

  const brand = text(body?.tradeInBrand);
  const model = text(body?.tradeInModel);
  const color = text(body?.tradeInColor, 40);
  const year = num(body?.tradeInYear);
  const faltando = [!brand && 'marca', !model && 'modelo', !Number.isFinite(year) && 'ano', !color && 'cor'].filter(Boolean);
  if (faltando.length) {
    return { ok: false, error: `Dados da moto da troca incompletos: ${faltando.join(', ')}.` };
  }
  if (!Number.isInteger(year) || year < 1950 || year > nowYear + 1) {
    return { ok: false, error: 'Ano da moto da troca inválido.' };
  }

  const mileageRaw = num(body?.tradeInMileage);
  const mileage = Number.isFinite(mileageRaw) ? Math.round(mileageRaw) : 0;
  if (mileage < 0 || mileage > 2_000_000) return { ok: false, error: 'Quilometragem da moto da troca inválida.' };

  const plate = normalizePlate(body?.tradeInPlate);
  if (plate && !isValidPlate(plate)) return { ok: false, error: 'Placa da moto da troca inválida.' };

  const debtsRaw = num(body?.tradeInDebtsAmount);
  const debtsAmount = Number.isFinite(debtsRaw) ? round2(debtsRaw) : 0;
  if (debtsAmount < 0) return { ok: false, error: 'Valor de débitos da moto da troca inválido.' };

  return {
    ok: true,
    tradeIn: {
      brand: brand!,
      model: model!,
      year,
      color: color!,
      mileage,
      plate,
      chassis: text(body?.tradeInChassis, 30)?.toUpperCase() ?? null,
      amount: round2(amount),
      ownerName: text(body?.tradeInOwnerName, 120),
      ownerDocument: text(body?.tradeInOwnerDocument, 20),
      debtsAmount,
      debtsDescription: text(body?.tradeInDebtsDescription, 300),
    },
  };
}

/** diferença = preço da venda − valor da troca − descontos. */
export function computeSettlement(salePrice: unknown, tradeInValue: number, discount: unknown):
  { ok: true; settlement: SaleSettlement } | { ok: false; error: string } {
  const price = num(salePrice);
  if (!Number.isFinite(price) || price <= 0) return { ok: false, error: 'Valor de venda inválido.' };
  const disc = discount === undefined || discount === null || discount === '' ? 0 : num(discount);
  if (!Number.isFinite(disc) || disc < 0) return { ok: false, error: 'Desconto inválido.' };
  if (disc >= price) return { ok: false, error: 'O desconto não pode ser maior ou igual ao preço.' };
  const netPrice = round2(price - disc);
  if (tradeInValue > netPrice) {
    return { ok: false, error: 'O valor da troca não pode ser maior que o preço da venda com desconto.' };
  }
  return { ok: true, settlement: { netPrice, tradeInValue: round2(tradeInValue), cashAmount: round2(netPrice - tradeInValue) } };
}
