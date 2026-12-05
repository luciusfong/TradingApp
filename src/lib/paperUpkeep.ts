// Housekeeping for the paper account, run with the strategy check (when the app opens and
// every minute while it is open): futures rolls, dividends and interest on cash.
import { canRoll, frontContract, parseContract, rollTime, rootOf } from './futures';
import { getDividends, getQuote, type Dividend } from './market';
import { syncWidgetPaper } from './native';
import { addIncome, applyOrder, payDividends, payInterest, rollPosition, shortStockValue, type Account, type Position } from './paper';
import { PAPER_EVENT } from './mirror';
import { loadPaper, loadSettings, savePaper } from './store';
import { bondCoupons, bondPrice, isBond, maturedBonds, parseBond, bondLabel } from './treasury';

/** The symbol to quote for a paper position: its dated contract for futures that have one. */
export const quoteSymbolFor = (symbol: string, p?: Position) => (p?.future && p.contract ? p.contract : symbol);

/** Price of what the position actually holds. A dated contract falls back to the continuous series
 *  when its own quote cannot be had. Contract symbols go straight to Yahoo (Finnhub has no futures). */
export async function paperPrice(symbol: string, p: Position | undefined, finnhubKey: string): Promise<number> {
  if (isBond(symbol)) return bondPrice(symbol);
  const own = quoteSymbolFor(symbol, p);
  if (own !== symbol) {
    try {
      const q = await getQuote(own, '');
      if (q.price > 0) return q.price;
    } catch { /* fall back below */ }
  }
  const q = await getQuote(symbol, finnhubKey);
  if (!(q.price > 0)) throw new Error('No price available for this symbol.');
  return q.price;
}
/** Prices the given symbols as the account holds them; symbols without a price are left out. */
export async function priceSymbols(a: Account, symbols: string[], finnhubKey: string): Promise<Record<string, number>> {
  const res = await Promise.allSettled(symbols.map((s) => paperPrice(s, a.positions[s], finnhubKey)));
  const out: Record<string, number> = {};
  res.forEach((r, i) => { if (r.status === 'fulfilled') out[symbols[i]] = r.value; });
  return out;
}

/** The dated contract a new futures order should open, as its Yahoo symbol. */
export function contractForOrder(symbol: string, held: Position | undefined, now = Date.now()): string | undefined {
  if (held?.contract) return held.contract;
  const root = rootOf(symbol);
  return root ? frontContract(root, now).yahoo : undefined;
}

const INCOME_EVERY = 30 * 60_000;
let incomeChecked = 0;

/** Rolls or closes futures past their roll date, then pays dividends and interest.
 *  Returns messages worth showing. Saves the account when anything changed. */
export async function paperUpkeep(finnhubKey: string, now = Date.now()): Promise<{ text: string }[]> {
  const start = loadPaper();
  let a = start;
  const said: { text: string }[] = [];
  const { autoRoll } = loadSettings();

  for (const [symbol, p] of Object.entries(a.positions)) {
    if (!p.future || !canRoll(symbol)) continue;
    const root = rootOf(symbol)!;
    const held = p.contract ? parseContract(p.contract) : null;
    if (!held) {
      // Positions opened before contracts were tracked are put in today's contract as they are.
      a = { ...a, positions: { ...a.positions, [symbol]: { ...p, contract: frontContract(root, now).yahoo } } };
      continue;
    }
    if (now < rollTime(held)) continue;
    const next = frontContract(root, now);
    try {
      const oldPx = await paperPrice(symbol, p, finnhubKey);
      if (autoRoll) {
        const newPx = await paperPrice(symbol, { ...p, contract: next.yahoo }, finnhubKey);
        a = rollPosition(a, symbol, oldPx, newPx, next.yahoo, now);
        said.push({ text: `Rolled ${Math.abs(p.qty)} ${held.code} into ${next.code} (${oldPx} → ${newPx}).` });
      } else {
        a = applyOrder(a, { symbol, side: p.qty > 0 ? 'sell' : 'buy', qty: Math.abs(p.qty), price: oldPx, time: now, future: true, mult: p.mult });
        said.push({ text: `Closed ${Math.abs(p.qty)} ${held.code} at ${oldPx} on its roll date. Auto-roll is off.` });
      }
    } catch {
      // No price yet: try again on the next check.
    }
  }

  // Treasury coupons, then redemption at face value for anything past maturity.
  const coupons = bondCoupons(a, now);
  if (coupons.couponAt !== a.couponAt && (coupons.items.length || a.couponAt === undefined)) {
    a = { ...addIncome(a, coupons.items), couponAt: coupons.couponAt };
    for (const i of coupons.items) said.push({ text: `${i.text}: +$${i.amount.toFixed(2)}.` });
  }
  for (const symbol of maturedBonds(a, now)) {
    const p = a.positions[symbol];
    a = applyOrder(a, { symbol, side: p.qty > 0 ? 'sell' : 'buy', qty: Math.abs(p.qty), price: 1, time: now });
    said.push({ text: `${bondLabel(parseBond(symbol)!)} matured: $${Math.abs(p.qty).toLocaleString('en-US')} face value paid.` });
  }

  if (now - incomeChecked >= INCOME_EVERY) {
    incomeChecked = now;
    const stocks = Object.keys(a.positions).filter((s) => !a.positions[s].future && !isBond(s));
    const res = await Promise.allSettled(stocks.map((s) => getDividends(s)));
    // Only move the dividend clock when every holding's dividends were read.
    if (res.every((r) => r.status === 'fulfilled')) {
      const divs: Record<string, Dividend[]> = {};
      res.forEach((r, i) => { if (r.status === 'fulfilled') divs[stocks[i]] = r.value; });
      const old = new Set(a.income ?? []);
      a = payDividends(a, divs, now);
      for (const i of (a.income ?? []).filter((x) => !old.has(x))) said.push({ text: `${i.text}: ${i.amount > 0 ? '+' : '−'}$${Math.abs(i.amount).toFixed(2)}.` });
    }
    try {
      // 13-week Treasury bill yield, quoted in percent.
      const rate = (await getQuote('^IRX', '')).price;
      const shorts = Object.keys(a.positions).filter((s) => !a.positions[s].future && a.positions[s].qty < 0);
      a = payInterest(a, rate, shortStockValue(a, await priceSymbols(a, shorts, finnhubKey)), now);
    } catch { /* no rate: interest waits for the next check */ }
  }

  if (a !== start) {
    // A strategy or order may have changed the account while prices loaded; only save over an unchanged one.
    if (JSON.stringify(loadPaper()) !== JSON.stringify(start)) { incomeChecked = 0; return []; }
    savePaper(a);
    syncWidgetPaper(a);
    window.dispatchEvent(new Event(PAPER_EVENT));
  }
  return said;
}
