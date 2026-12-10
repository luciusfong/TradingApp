import { breakdown, type Account, type Position } from './paper';

export type OrderSizeMode = 'quantity' | 'amount' | 'percent';
export type PortfolioAtQuote = (symbol: string, price: number) => { equity: number; position?: Position };

export function portfolioAtQuote(account: Account, prices: Record<string, number>, symbol: string, price: number) {
  const { equity } = breakdown(account, { ...prices, [symbol]: price });
  // Size against the account's displayed cents (100 shares at $0.29 are worth $29.00).
  return { equity: Math.round(equity * 100) / 100, position: account.positions[symbol] };
}

// Keep the decimal quote exact until whole shares or contracts have been counted.
// Dividing binary floats directly would give two shares for $0.30 at $0.10.
function decimalParts(value: string) {
  const [mantissa, exponent = '0'] = value.toLowerCase().split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { digits: BigInt(whole + fraction), places: fraction.length - Number(exponent) };
}

/** Dollar budget for a percentage of the account value, rounded down to the cent, as a decimal string. */
export function percentBudget(input: string, equity: number): string | null {
  const text = input.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) || !Number.isFinite(Number(text)) || !(Number(text) > 0) || !(equity > 0) || !Number.isFinite(equity)) return null;
  const percent = decimalParts(text);
  const account = decimalParts(String(equity));
  // The percentage divisor and the dollars-to-cents factor cancel.
  const product = account.digits * percent.digits;
  const places = account.places + percent.places;
  const cents = places >= 0 ? product / 10n ** BigInt(places) : product * 10n ** BigInt(-places);
  if (cents <= 0n || cents > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

// percent: `input` is a percentage of `equity` (the paper account value). Futures count the full contract value.
export function orderSize(mode: OrderSizeMode, input: string, price: number, multiplier = 1, equity = 0): { qty: number; amount: number } | null {
  if (mode === 'percent') {
    const budget = percentBudget(input, equity);
    return budget === null ? null : orderSize('amount', budget, price, multiplier);
  }
  const text = input.trim();
  if (!Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(multiplier) || multiplier < 1) return null;
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) || !Number.isFinite(Number(text)) || Number(text) <= 0) return null;
  const quote = decimalParts(String(price));
  const unitDigits = quote.digits * BigInt(multiplier);
  let qty: number;
  if (mode === 'amount') {
    const budget = decimalParts(text);
    const places = Math.max(budget.places, quote.places);
    const budgetScaled = budget.digits * 10n ** BigInt(places - budget.places);
    const unitScaled = unitDigits * 10n ** BigInt(places - quote.places);
    qty = Number(budgetScaled / unitScaled);
  } else {
    if (!/^\d+$/.test(text)) return null;
    qty = Number(text);
  }
  if (!Number.isSafeInteger(qty)) return null;
  const amount = Number(`${unitDigits * BigInt(qty)}e${-quote.places}`);
  return Number.isFinite(amount) ? { qty, amount } : null;
}
