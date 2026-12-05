export type OrderSizeMode = 'quantity' | 'amount';

// Keep the decimal quote exact until whole shares or contracts have been counted.
// Dividing binary floats directly would give two shares for $0.30 at $0.10.
function decimalParts(value: string) {
  const [mantissa, exponent = '0'] = value.toLowerCase().split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { digits: BigInt(whole + fraction), places: fraction.length - Number(exponent) };
}

export function orderSize(mode: OrderSizeMode, input: string, price: number, multiplier = 1): { qty: number; amount: number } | null {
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
