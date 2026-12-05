// Paper-account strategies: conditional orders (limit, stop market, trailing stop
// limit, trailing stop market) and rebalancing within a band around target weights.
// Pure functions, so the maths can be unit-tested. They run inside the app (see
// checkStrategies in src/lib/strategyRun.ts) and, ported to Java, in the background
// job (native/java/Strategies.java); never on a live account.
import { applyOrder, breakdown, type Account, type Order } from './paper';
import { localChanged } from './mirror';
import { read, write } from './store';

// limit: buy at or below / sell at or above the price.
// market: a stop. Buy at the quote once the price rises to the trigger, sell once it falls to it.
// trailMarket: a stop that follows the best price seen (the high for a sell, the low for a buy) at a set distance.
// trailLimit: as trailMarket, but when triggered it sets a limit `offset` dollars past the stop and fills only at or better than that.
export type OrderType = 'limit' | 'market' | 'trailLimit' | 'trailMarket';
export interface OrderRule {
  id: string; kind: 'order'; symbol: string; side: 'buy' | 'sell'; type: OrderType;
  qty: number | null; // shares; null = the whole position (sells only)
  price: number | null; // limit price (limit) or trigger price (market)
  trail: number | null; trailPct: boolean; // trailing distance, in dollars or percent of the best price
  offset: number | null; // trailLimit: dollars between the stop and the limit it sets
  peak?: number; // trailing: best price seen while the rule has been active
  limit?: number; // trailLimit: the limit set when the stop was hit
  group?: string; // one cancels the other: when a rule in the group fills, the others stop
  on: boolean; created: number;
}
export interface Target { symbol: string; weight: number } // weight: % of account value
export interface RebalanceRule {
  id: string; kind: 'rebalance'; targets: Target[];
  drift: number; // band: percentage points a holding may stray from its target before an automatic rebalance
  auto: boolean; on: boolean; created: number; last?: number;
}
export type Rule = OrderRule | RebalanceRule;
export interface Fired { ruleId: string; text: string; time: number; ok: boolean; bg?: boolean } // bg: done by the background job

// Target-price rules from earlier versions become a limit sell and a stop that cancel each other.
export function migrateRules(raw: any[]): Rule[] {
  const out: Rule[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (r?.kind !== 'price') { out.push(r); continue; }
    const both = r.takeProfit != null && r.stopLoss != null;
    const common = { kind: 'order' as const, symbol: r.symbol, side: 'sell' as const, qty: r.qty ?? null, trail: null, trailPct: false, offset: null, on: !!r.on, created: r.created ?? 0, ...(both ? { group: r.id } : {}) };
    if (r.takeProfit != null) out.push({ ...common, id: `${r.id}t`, type: 'limit', price: r.takeProfit });
    if (r.stopLoss != null) out.push({ ...common, id: `${r.id}s`, type: 'market', price: r.stopLoss });
  }
  return out;
}
export const loadRules = (): Rule[] => migrateRules(read<any[]>('ta.rules', []));
export const saveRules = (r: Rule[]) => { write('ta.rules', r); localChanged(); };
export const loadLog = (): Fired[] => read<Fired[]>('ta.rulelog', []);
export const saveLog = (l: Fired[]) => { write('ta.rulelog', l.slice(0, 30)); localChanged(); };

export const ruleSymbols = (rules: Rule[]) =>
  [...new Set(rules.filter((r) => r.on).flatMap((r) => (r.kind === 'order' ? [r.symbol] : r.targets.map((t) => t.symbol))))];

// ---------- Conditional orders ----------

const cents = (v: number) => Math.round(v * 100) / 100;
export const isTrailing = (t: OrderType) => t === 'trailLimit' || t === 'trailMarket';

/** Where a trailing rule's stop sits for a given best price. */
export function trailStop(r: Pick<OrderRule, 'side' | 'trail' | 'trailPct'>, peak: number): number {
  const dist = r.trailPct ? (peak * (r.trail ?? 0)) / 100 : (r.trail ?? 0);
  return cents(r.side === 'sell' ? peak - dist : peak + dist);
}

/**
 * Checks one order rule against the latest price. Returns the rule with any updated trailing
 * state, and the order to place when it triggers. Sells need a long stock position and wait without one.
 */
export function checkOrder(r: OrderRule, a: Account, price: number | undefined): { rule: OrderRule; order?: Order; why?: string } {
  if (!r.on || !(price && price > 0)) return { rule: r };
  const sell = r.side === 'sell';
  const held = a.positions[r.symbol];
  const long = held && !held.future && held.qty > 0 ? held.qty : 0;
  if (sell && !long) return { rule: r };
  let rule = r;
  let hit = false;
  let why = '';
  if (r.type === 'limit') {
    hit = r.price !== null && (sell ? price >= r.price : price <= r.price);
    why = `${sell ? 'rose' : 'fell'} to limit ${r.price}`;
  } else if (r.type === 'market') {
    hit = r.price !== null && (sell ? price <= r.price : price >= r.price);
    why = `${sell ? 'fell' : 'rose'} to stop ${r.price}`;
  } else {
    if (rule.limit === undefined) {
      const peak = rule.peak === undefined ? price : sell ? Math.max(rule.peak, price) : Math.min(rule.peak, price);
      if (peak !== rule.peak) rule = { ...rule, peak };
      const stop = trailStop(rule, peak);
      const triggered = sell ? price <= stop : price >= stop;
      if (triggered && r.type === 'trailMarket') {
        hit = true;
        why = `hit trailing stop ${stop.toFixed(2)}`;
      } else if (triggered) {
        rule = { ...rule, limit: cents(sell ? stop - (r.offset ?? 0) : stop + (r.offset ?? 0)) };
      }
    }
    if (r.type === 'trailLimit' && rule.limit !== undefined) {
      hit = sell ? price >= rule.limit : price <= rule.limit;
      why = `trailing stop triggered, limit ${rule.limit.toFixed(2)}`;
    }
  }
  if (!hit) return { rule };
  const qty = sell ? Math.min(long, r.qty ?? long) : r.qty ?? 0;
  return { rule, order: { symbol: r.symbol, side: r.side, qty, price }, why };
}

// ---------- Rebalance ----------

export interface Plan { orders: Order[]; drift: number; missing: string[]; rows: { symbol: string; now: number; target: number }[] }

/**
 * Whole-share orders that bring the listed holdings to their target weights.
 * Holdings not listed are left alone. Sells come first so their cash pays for the buys;
 * buys are trimmed if cash still falls short.
 */
export function rebalancePlan(a: Account, targets: Target[], prices: Record<string, number | undefined>): Plan {
  const b = breakdown(a, prices);
  const missing = targets.filter((t) => !(prices[t.symbol] && prices[t.symbol]! > 0)).map((t) => t.symbol);
  const rows = targets.map((t) => {
    const p = a.positions[t.symbol];
    const price = prices[t.symbol] ?? 0;
    const value = p && !p.future && p.qty > 0 ? p.qty * price : 0;
    return { symbol: t.symbol, now: b.equity > 0 ? (value / b.equity) * 100 : 0, target: t.weight };
  });
  const drift = rows.reduce((m, r) => Math.max(m, Math.abs(r.now - r.target)), 0);
  if (missing.length || b.equity <= 0) return { orders: [], drift, missing, rows };

  const sells: Order[] = [];
  const buys: Order[] = [];
  for (const t of targets) {
    const price = prices[t.symbol]!;
    const held = a.positions[t.symbol];
    const have = held && !held.future && held.qty > 0 ? held.qty : 0;
    const want = Math.floor((b.equity * t.weight) / 100 / price);
    if (want < have) sells.push({ symbol: t.symbol, side: 'sell', qty: have - want, price });
    if (want > have) buys.push({ symbol: t.symbol, side: 'buy', qty: want - have, price });
  }
  let cash = a.cash + sells.reduce((s, o) => s + o.qty * o.price, 0);
  const fitted: Order[] = [];
  for (const o of buys) {
    const qty = Math.min(o.qty, Math.floor(cash / o.price));
    if (qty > 0) { fitted.push({ ...o, qty }); cash -= qty * o.price; }
  }
  return { orders: [...sells, ...fitted], drift, missing, rows };
}

// ---------- Running the rules ----------

/** Runs every active rule against the latest prices. Returns the new account, rules and log entries.
 *  `changed` is true when any rule's state moved (a trailing high or low), even if nothing filled. */
export function runRules(a: Account, rules: Rule[], prices: Record<string, number | undefined>, now = Date.now(), manual?: string): { account: Account; rules: Rule[]; fired: Fired[]; changed: boolean } {
  let account = a;
  const fired: Fired[] = [];
  const next: Rule[] = rules.map((r) => ({ ...r }));
  let changed = false;
  for (let i = 0; i < next.length; i++) {
    const r = next[i];
    if (r.kind === 'order') {
      const res = checkOrder(r, account, prices[r.symbol]);
      if (res.rule !== r) { next[i] = res.rule; changed = true; }
      if (!res.order) continue;
      const o = res.order;
      const sell = o.side === 'sell';
      try {
        account = applyOrder(account, { ...o, time: now }, prices);
        fired.push({ ruleId: r.id, ok: true, time: now, text: `${sell ? 'Sold' : 'Bought'} ${o.qty} ${r.symbol} at ${o.price.toFixed(2)}: ${res.why}.` });
      } catch (e) {
        fired.push({ ruleId: r.id, ok: false, time: now, text: `${r.symbol} ${res.why}, but the ${sell ? 'sale' : 'purchase'} failed: ${e instanceof Error ? e.message : e}` });
      }
      // An order fires once; others in its group are cancelled.
      next[i] = { ...next[i], on: false } as OrderRule;
      if (r.group) for (let j = 0; j < next.length; j++) {
        const x = next[j];
        if (j !== i && x.kind === 'order' && x.group === r.group && x.on) next[j] = { ...x, on: false };
      }
      changed = true;
    } else {
      if (!r.on) continue;
      const plan = rebalancePlan(account, r.targets, prices);
      const due = manual === r.id || (r.auto && plan.drift >= r.drift);
      if (!due) continue;
      if (plan.missing.length) {
        if (manual === r.id) fired.push({ ruleId: r.id, ok: false, time: now, text: `Rebalance skipped: no price for ${plan.missing.join(', ')}.` });
        continue;
      }
      let done = 0;
      for (const o of plan.orders) {
        try { account = applyOrder(account, { ...o, time: now }, prices); done++; } catch { /* the rest still runs */ }
      }
      r.last = now;
      changed = true;
      fired.push({ ruleId: r.id, ok: true, time: now, text: done ? `Rebalanced with ${done} ${done === 1 ? 'order' : 'orders'} (largest drift was ${plan.drift.toFixed(1)} points).` : 'Rebalance checked: already on target.' });
    }
  }
  return { account, rules: next, fired, changed };
}
