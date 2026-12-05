// Individual US Treasury notes and bonds for the paper account.
//
// No free source quotes single Treasuries, so each one is priced from Yahoo's Treasury
// yield indices (13-week ^IRX, 5-year ^FVX, 10-year ^TNX, 30-year ^TYX): the yield for
// the bond's remaining life is read off a straight line between those points (flat
// before 13 weeks and after 30 years) and its remaining coupons and principal are
// discounted at that yield, compounded twice a year. The result is an estimate, not a
// dealer quote: yields between the four points are interpolated, and there is no
// bid/ask spread.
//
// A position's quantity is face value in dollars (whole $1,000s) and its price is per
// $1 of face, the full ("dirty") price including accrued interest, so the value of a
// position is quantity × price like a stock. Coupons are paid into cash every six months
// and the face value at maturity.

import { getQuote } from './market';
import type { Account, Income } from './paper';

export const FACE_STEP = 1000;
const DAY = 864e5;
const YEAR = 365.25 * DAY;
export const CURVE_SYMBOLS: [string, number][] = [['^IRX', 0.25], ['^FVX', 5], ['^TNX', 10], ['^TYX', 30]];
export const TERMS = [2, 3, 5, 7, 10, 20, 30];

export interface Bond { symbol: string; coupon: number; maturity: number } // coupon: % a year; maturity: ms UTC
export type Curve = [number, number][]; // [years, yield %], sorted by years

// ---------- Symbols ----------

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const BOND_RE = /^UST-(\d+(?:\.\d+)?)-(\d{4})-(\d{2})-(\d{2})$/;
export const isBond = (symbol: string) => BOND_RE.test(symbol);
export function bondSymbol(coupon: number, maturity: number) {
  return `UST-${Number(coupon.toFixed(3))}-${iso(maturity)}`;
}
export function parseBond(symbol: string): Bond | null {
  const m = BOND_RE.exec(symbol);
  if (!m) return null;
  const maturity = Date.UTC(Number(m[2]), Number(m[3]) - 1, Number(m[4]));
  return Number.isFinite(maturity) ? { symbol, coupon: Number(m[1]), maturity } : null;
}
const monthYear = (t: number) => new Date(t).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const dayMonthYear = (t: number) => new Date(t).toLocaleString('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const bondLabel = (b: Bond) => `UST ${b.coupon}% ${monthYear(b.maturity)}`;
export const bondName = (b: Bond) => `US Treasury, ${b.coupon}% coupon, matures ${dayMonthYear(b.maturity)}`;

// ---------- Dates ----------

function addMonths(t: number, months: number): number {
  const d = new Date(t);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Date.UTC(y, m, Math.min(d.getUTCDate(), last));
}
/** Coupon dates after `from` and up to `to`, counting back from maturity in six-month steps. */
export function couponDates(b: Bond, from: number, to: number): number[] {
  const out: number[] = [];
  for (let k = 0; ; k++) {
    const d = addMonths(b.maturity, -6 * k);
    if (d <= from) break;
    if (d <= to) out.push(d);
  }
  return out.reverse();
}
/** The coupon dates either side of `now`. */
function couponPeriod(b: Bond, now: number): [number, number] {
  let next = b.maturity;
  for (let k = 1; ; k++) {
    const prev = addMonths(b.maturity, -6 * k);
    if (prev <= now) return [prev, next];
    next = prev;
  }
}

// ---------- Pricing ----------

/** Yield in percent for a remaining life in years, by straight lines between curve points. */
export function yieldAt(curve: Curve, years: number): number {
  if (!curve.length) return NaN;
  if (years <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [x1, y1] = curve[i];
    if (years <= x1) {
      const [x0, y0] = curve[i - 1];
      return y0 + ((y1 - y0) * (years - x0)) / (x1 - x0);
    }
  }
  return curve[curve.length - 1][1];
}

/** Full price per $1 of face: remaining coupons and principal discounted at `ytm` percent, semiannual. */
export function dirtyPrice(b: Bond, ytm: number, now: number): number {
  if (now >= b.maturity) return 1;
  const y = ytm / 100;
  let pv = 0;
  for (const d of couponDates(b, now, b.maturity)) {
    const cf = b.coupon / 100 / 2 + (d === b.maturity ? 1 : 0);
    pv += cf / Math.pow(1 + y / 2, (2 * (d - now)) / YEAR);
  }
  return Math.round(pv * 1e6) / 1e6;
}
/** Interest built up since the last coupon, per $1 of face. Quoted prices leave it out. */
export function accrued(b: Bond, now: number): number {
  if (now >= b.maturity) return 0;
  const [prev, next] = couponPeriod(b, now);
  return (b.coupon / 100 / 2) * ((now - prev) / (next - prev));
}
export const yearsLeft = (b: Bond, now: number) => Math.max(0, (b.maturity - now) / YEAR);
export function priceBond(b: Bond, curve: Curve, now: number) {
  const ytm = yieldAt(curve, yearsLeft(b, now));
  const dirty = dirtyPrice(b, ytm, now);
  return { ytm, dirty, clean: dirty - accrued(b, now) };
}

/** The latest issue for a term: dated the most recent 15th and maturing `years` after it, with its
 *  coupon set like an auction's, the yield rounded down to the nearest eighth (at least 1/8%). */
export function newIssue(years: number, curve: Curve, now: number): Bond {
  const d = new Date(now);
  const month = d.getUTCMonth() - (d.getUTCDate() < 15 ? 1 : 0);
  const maturity = Date.UTC(d.getUTCFullYear() + years, month, 15);
  const coupon = Math.max(0.125, Math.floor(yieldAt(curve, years) * 8) / 8);
  return { symbol: bondSymbol(coupon, maturity), coupon, maturity };
}

// ---------- Curve ----------

let cache: { curve: Curve; at: number } | null = null;
/** Today's curve from Yahoo's yield indices, cached for five minutes. Needs at least two points. */
export async function loadCurve(now = Date.now()): Promise<Curve> {
  if (cache && now - cache.at < 5 * 60_000) return cache.curve;
  const res = await Promise.allSettled(CURVE_SYMBOLS.map(([s]) => getQuote(s, '')));
  const curve: Curve = [];
  res.forEach((r, i) => {
    if (r.status !== 'fulfilled') return;
    let y = r.value.price;
    if (y > 25) y /= 10; // older feeds quoted ten times the yield
    if (y > 0 && y < 25) curve.push([CURVE_SYMBOLS[i][1], y]);
  });
  if (curve.length < 2) throw new Error('Treasury yields are not available right now.');
  cache = { curve, at: now };
  return curve;
}
export async function bondPrice(symbol: string, now = Date.now()): Promise<number> {
  const b = parseBond(symbol);
  if (!b) throw new Error('Not a Treasury.');
  if (now >= b.maturity) return 1;
  return priceBond(b, await loadCurve(now), now).dirty;
}

// ---------- Coupons and maturity ----------

/** Coupons falling after the last check and after each position was opened, at its current
 *  face value. The first call only starts the clock. */
export function bondCoupons(a: Account, now: number): { items: Income[]; couponAt: number } {
  if (a.couponAt === undefined) return { items: [], couponAt: now };
  const items: Income[] = [];
  for (const [symbol, p] of Object.entries(a.positions)) {
    const b = parseBond(symbol);
    if (!b || p.qty === 0) continue;
    for (const d of couponDates(b, Math.max(a.couponAt, p.since ?? 0), now)) {
      const amount = Math.round(p.qty * (b.coupon / 100 / 2) * 100) / 100;
      if (amount) items.push({ kind: 'coupon', symbol, amount, time: d, text: `${bondLabel(b)} coupon on $${p.qty.toLocaleString('en-US')} face` });
    }
  }
  return { items, couponAt: now };
}
/** Bonds held past maturity, to be redeemed at face value. */
export const maturedBonds = (a: Account, now: number) =>
  Object.keys(a.positions).filter((s) => { const b = parseBond(s); return !!b && now >= b.maturity; });
