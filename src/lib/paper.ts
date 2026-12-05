// Paper trading account: whole shares or contracts, long and short, filled at the
// latest quote. Pure functions so the maths can be unit-tested.
//
// Stocks settle in cash: buying spends cash, selling short adds the proceeds and
// leaves a negative position. Futures exchange no cash when opened; profit or loss
// is counted in the account value while open and moves to cash when closed.
// Margin is simplified: 100% for long stock, 50% for short stock, 10% of contract
// value for futures. There are no margin calls or forced liquidations.

// qty < 0 is short. contract: the dated futures contract held, as its Yahoo symbol (CLF27.NYM), see futures.ts.
// since: when the position was opened, so dividends with an earlier ex-date are not paid to it.
export interface Position { qty: number; avgCost: number; mult?: number; future?: boolean; contract?: string; since?: number }
export interface Trade { symbol: string; side: 'buy' | 'sell'; qty: number; price: number; time: number; pnl?: number; note?: string }
// Dividends, fund distributions (including bond-fund coupon income), Treasury coupons and interest on cash.
export interface Income { kind: 'dividend' | 'interest' | 'coupon'; symbol?: string; amount: number; time: number; text: string }
export interface Account {
  start: number; cash: number; realized: number; positions: Record<string, Position>; trades: Trade[];
  income?: Income[]; incomeTotal?: number;
  divAt?: number; // dividends with an ex-date up to this time have been paid
  interestAt?: number; // interest has been paid up to the start of this UTC day
  couponAt?: number; // Treasury coupons falling up to this time have been paid
}
export interface Order { symbol: string; side: 'buy' | 'sell'; qty: number; price: number; time?: number; mult?: number; future?: boolean; contract?: string }

export const START_CASH = 10_000_000;
export const MARGIN = { long: 1, short: 0.5, future: 0.1 };
export const newAccount = (): Account => ({ start: START_CASH, cash: START_CASH, realized: 0, positions: {}, trades: [] });
const cents = (v: number) => Math.round(v * 100) / 100;

export interface Row {
  symbol: string; qty: number; avgCost: number; price: number; priced: boolean; mult: number; future: boolean; short: boolean;
  exposure: number; // size of the position in dollars, always positive
  pnl: number; pnlPct: number; weight: number; // weight: exposure as % of account value
}
export interface Breakdown {
  rows: Row[]; cash: number; equity: number; longExp: number; shortExp: number; required: number; buyingPower: number;
  unrealized: number; realized: number; total: number; totalPct: number;
}

// Positions without a live price are valued at cost and flagged.
export function breakdown(a: Account, prices: Record<string, number | undefined>): Breakdown {
  let equity = a.cash;
  let required = 0;
  const rows: Row[] = Object.entries(a.positions).map(([symbol, p]) => {
    const live = prices[symbol];
    const priced = typeof live === 'number' && live > 0;
    const price = priced ? live : p.avgCost;
    const mult = p.mult ?? 1;
    const future = !!p.future;
    const short = p.qty < 0;
    const exposure = Math.abs(p.qty) * price * mult;
    const cost = Math.abs(p.qty) * p.avgCost * mult;
    const pnl = (price - p.avgCost) * p.qty * mult;
    equity += future ? pnl : p.qty * price;
    required += exposure * (future ? MARGIN.future : short ? MARGIN.short : MARGIN.long);
    return { symbol, qty: p.qty, avgCost: p.avgCost, price, priced, mult, future, short, exposure, pnl, pnlPct: cost ? (pnl / cost) * 100 : 0, weight: 0 };
  });
  for (const r of rows) r.weight = equity > 0 ? (r.exposure / equity) * 100 : 0;
  rows.sort((x, y) => y.exposure - x.exposure);
  const total = equity - a.start;
  return {
    rows, cash: a.cash, equity, required, buyingPower: equity - required,
    longExp: rows.reduce((s, r) => s + (r.short ? 0 : r.exposure), 0),
    shortExp: rows.reduce((s, r) => s + (r.short ? r.exposure : 0), 0),
    unrealized: rows.reduce((s, r) => s + r.pnl, 0), realized: a.realized, total, totalPct: a.start ? (total / a.start) * 100 : 0,
  };
}

// `prices` are the latest quotes for the other positions, used for the margin check.
export function applyOrder(a: Account, o: Order, prices: Record<string, number | undefined> = {}): Account {
  if (!Number.isInteger(o.qty) || o.qty <= 0) throw new Error(`Quantity must be a whole number of ${o.future ? 'contracts' : 'shares'}, 1 or more.`);
  if (!(o.price > 0)) throw new Error('No price available for this symbol.');
  const held = a.positions[o.symbol];
  const mult = held?.mult ?? o.mult ?? 1;
  const future = held?.future ?? !!o.future;
  const old = held?.qty ?? 0;
  const delta = o.side === 'buy' ? o.qty : -o.qty;
  const qty = old + delta;
  const positions = { ...a.positions };
  const trade: Trade = { symbol: o.symbol, side: o.side, qty: o.qty, price: o.price, time: o.time ?? Date.now() };
  let cash = a.cash;
  let realized = a.realized;
  let avgCost = o.price;
  let contract = held?.contract ?? o.contract;
  let since = held?.since;

  if (old !== 0 && Math.sign(old) !== Math.sign(delta)) {
    // Closing all or part of the position; anything beyond that opens the other way at this price.
    const closed = Math.min(Math.abs(old), Math.abs(delta));
    trade.pnl = cents((o.price - held.avgCost) * closed * Math.sign(old) * mult);
    realized = cents(realized + trade.pnl);
    if (future) cash = cents(cash + trade.pnl);
    if (Math.abs(delta) <= Math.abs(old)) avgCost = held.avgCost;
    else { since = trade.time; contract = o.contract ?? contract; } // went through zero: a new position
  } else if (old !== 0) {
    avgCost = (Math.abs(old) * held.avgCost + Math.abs(delta) * o.price) / Math.abs(qty);
  } else {
    since = trade.time;
  }
  if (!future) cash = cents(cash - delta * o.price);
  if (qty === 0) delete positions[o.symbol];
  else positions[o.symbol] = {
    qty, avgCost, ...(mult !== 1 ? { mult } : {}), ...(future ? { future } : {}),
    ...(future && contract ? { contract } : {}), ...(since ? { since } : {}),
  };
  const next: Account = { ...a, cash, realized, positions, trades: [trade, ...a.trades].slice(0, 100) };

  // Orders that add risk must fit within buying power; orders that only reduce it always fill.
  const marks = { ...prices, [o.symbol]: o.price };
  const before = breakdown(a, marks);
  const after = breakdown(next, marks);
  if (after.required > before.required + 0.005 && after.buyingPower < -0.005) {
    const need = after.required - before.required;
    throw new Error(`Not enough buying power. This order needs $${need.toFixed(2)} of margin and you have $${Math.max(0, before.buyingPower).toFixed(2)} available.`);
  }
  return next;
}

// ---------- Futures rolls ----------

/** Moves a futures position into the next contract: closes it at the old contract's price and
 *  reopens the same size at the new one's. The difference between the two prices (the calendar
 *  spread) is what a real roll costs or earns. Rolls never fail the margin check. */
export function rollPosition(a: Account, symbol: string, oldPrice: number, newPrice: number, next: string, time = Date.now()): Account {
  const p = a.positions[symbol];
  if (!p || !p.future) throw new Error(`${symbol} is not a futures position.`);
  if (!(oldPrice > 0) || !(newPrice > 0)) throw new Error('No price for one of the contracts.');
  const mult = p.mult ?? 1;
  const q = Math.abs(p.qty);
  const pnl = cents((oldPrice - p.avgCost) * p.qty * mult);
  const from = (p.contract ?? symbol).replace(/\.[A-Z]+$/, '');
  const to = next.replace(/\.[A-Z]+$/, '');
  const out: Trade = { symbol, side: p.qty > 0 ? 'sell' : 'buy', qty: q, price: oldPrice, time, pnl, note: `Roll out of ${from}` };
  const inn: Trade = { symbol, side: p.qty > 0 ? 'buy' : 'sell', qty: q, price: newPrice, time, note: `Roll into ${to}` };
  return {
    ...a,
    cash: cents(a.cash + pnl),
    realized: cents(a.realized + pnl),
    positions: { ...a.positions, [symbol]: { ...p, avgCost: newPrice, contract: next } },
    trades: [inn, out, ...a.trades].slice(0, 100),
  };
}

// ---------- Dividends and interest ----------

const DAY = 864e5;
export function addIncome(a: Account, items: Income[]): Account {
  if (!items.length) return a;
  const sum = items.reduce((s, i) => s + i.amount, 0);
  return {
    ...a,
    cash: cents(a.cash + sum),
    incomeTotal: cents((a.incomeTotal ?? 0) + sum),
    income: [...items.sort((x, y) => y.time - x.time), ...(a.income ?? [])].slice(0, 100),
  };
}

/** Pays (or, for a short, charges) each cash dividend whose ex-date falls after the last check and
 *  after the position was opened, at the position's current size. The first call only starts the clock. */
export function payDividends(a: Account, divs: Record<string, { date: number; amount: number }[]>, now = Date.now()): Account {
  if (a.divAt === undefined) return { ...a, divAt: now };
  const items: Income[] = [];
  for (const [symbol, p] of Object.entries(a.positions)) {
    if (p.future) continue;
    const from = Math.max(a.divAt, p.since ?? 0);
    for (const d of divs[symbol] ?? []) {
      if (d.date <= from || d.date > now) continue;
      const amount = cents(p.qty * d.amount);
      if (!amount) continue;
      const per = d.amount.toLocaleString('en-US', { maximumFractionDigits: 6 });
      items.push({
        kind: 'dividend', symbol, amount, time: d.date,
        text: p.qty > 0 ? `${symbol} dividend, $${per} × ${p.qty} shares` : `${symbol} dividend owed on ${-p.qty} shares sold short, $${per} each`,
      });
    }
  }
  return { ...addIncome(a, items), divAt: now };
}

/** Value of stock sold short at these prices. Short-sale proceeds sit in cash but earn no interest. */
export function shortStockValue(a: Account, prices: Record<string, number | undefined>): number {
  let v = 0;
  for (const [s, p] of Object.entries(a.positions)) {
    if (p.future || p.qty >= 0) continue;
    const px = prices[s];
    v += -p.qty * (typeof px === 'number' && px > 0 ? px : p.avgCost);
  }
  return v;
}

/** Daily interest on cash for each whole UTC day since the last payment, at `ratePct` a year
 *  (actual/365). Cash below zero, after leaving out short-sale proceeds, is charged the same rate.
 *  The first call only starts the clock. */
export function payInterest(a: Account, ratePct: number, shortValue: number, now = Date.now()): Account {
  const today = Math.floor(now / DAY) * DAY;
  if (a.interestAt === undefined) return { ...a, interestAt: today };
  const days = Math.round((today - a.interestAt) / DAY);
  if (days <= 0 || !(ratePct >= 0 && ratePct < 25)) return a; // nothing due, or no usable rate yet
  const balance = a.cash - shortValue;
  const amount = cents(balance * (ratePct / 100) * (days / 365));
  const next = { ...a, interestAt: today };
  if (!amount) return next;
  const text = `Interest ${amount > 0 ? 'on' : 'charged on'} $${Math.abs(balance).toLocaleString('en-US', { maximumFractionDigits: 0 })} cash for ${days} ${days === 1 ? 'day' : 'days'} at ${ratePct.toFixed(2)}%`;
  return addIncome(next, [{ kind: 'interest', amount, time: today, text }]);
}
