import { describe, expect, it } from 'vitest';
import { applyOrder, breakdown, newAccount } from '../src/lib/paper';
import { holdingFor } from '../src/lib/store';
import {
  accrued, bondCoupons, bondSymbol, couponDates, dirtyPrice, isBond, maturedBonds, newIssue, parseBond, priceBond, yieldAt, type Curve,
} from '../src/lib/treasury';

const day = (s: string) => Date.parse(`${s}T00:00:00Z`);
const curve: Curve = [[0.25, 3.6], [5, 3.9], [10, 4.2], [30, 4.7]];

describe('Treasury symbols and dates', () => {
  it('round-trips a symbol and labels it', () => {
    const s = bondSymbol(4.125, day('2036-11-15'));
    expect(s).toBe('UST-4.125-2036-11-15');
    expect(isBond(s)).toBe(true);
    expect(isBond('AAPL')).toBe(false);
    expect(parseBond(s)).toEqual({ symbol: s, coupon: 4.125, maturity: day('2036-11-15') });
    expect(holdingFor(s)).toMatchObject({ label: 'UST 4.125% Nov 2036', name: 'US Treasury, 4.125% coupon, matures Nov 15, 2036' });
  });

  it('counts coupon dates back from maturity every six months', () => {
    const b = parseBond('UST-4-2028-02-29')!; // month-end maturity: the August coupon falls on the 29th, February's on the last day
    expect(couponDates(b, day('2026-12-01'), b.maturity).map((t) => new Date(t).toISOString().slice(0, 10)))
      .toEqual(['2027-02-28', '2027-08-29', '2028-02-29']);
    expect(couponDates(b, day('2027-02-28'), day('2027-08-29'))).toEqual([day('2027-08-29')]); // after `from`, up to `to`
  });
});

describe('Treasury pricing', () => {
  it('reads yields off straight lines between curve points', () => {
    expect(yieldAt(curve, 0.1)).toBe(3.6);
    expect(yieldAt(curve, 7.5)).toBeCloseTo(4.05);
    expect(yieldAt(curve, 20)).toBeCloseTo(4.45);
    expect(yieldAt(curve, 40)).toBe(4.7);
  });

  it('prices a bond at par when its coupon equals its yield on a coupon date', () => {
    const b = parseBond('UST-4.2-2036-11-15')!;
    expect(dirtyPrice(b, 4.2, day('2026-11-15'))).toBeCloseTo(1, 4);
    expect(dirtyPrice(b, 5.2, day('2026-11-15'))).toBeLessThan(0.93); // higher yield, lower price
    expect(dirtyPrice(b, 3.2, day('2026-11-15'))).toBeGreaterThan(1.07);
    expect(dirtyPrice(b, 4.2, b.maturity)).toBe(1);
  });

  it('adds accrued interest between coupons, which the coupon then pays out', () => {
    const b = parseBond('UST-4-2030-05-15')!;
    const mid = day('2027-02-13'); // about half way from 15 Nov to 15 May
    expect(accrued(b, mid)).toBeCloseTo(0.01, 3);
    const p = priceBond(b, [[0.25, 4], [30, 4]], mid);
    expect(p.dirty - p.clean).toBeCloseTo(accrued(b, mid), 9);
    expect(p.clean).toBeCloseTo(1, 2); // a 4% bond at a 4% yield trades near par, clean
  });

  it('issues new notes like an auction: dated the last 15th, coupon rounded down to an eighth', () => {
    const b = newIssue(10, curve, day('2026-12-05'));
    expect(b.maturity).toBe(day('2036-11-15'));
    expect(b.coupon).toBe(4.125); // 4.2% rounded down
    expect(accrued(b, day('2026-12-05'))).toBeCloseTo(0.04125 / 2 * (20 / 181), 6); // 20 days since issue
    expect(newIssue(5, curve, day('2026-12-20')).maturity).toBe(day('2031-12-15'));
    const q = priceBond(b, curve, day('2026-12-05'));
    expect(q.clean).toBeLessThan(1); // coupon below yield
    expect(q.clean).toBeGreaterThan(0.99);
  });
});

describe('Treasuries in the paper account', () => {
  const sym = 'UST-4-2028-05-15';
  const bought = () => applyOrder(newAccount(), { symbol: sym, side: 'buy', qty: 10_000, price: 0.99, time: day('2026-12-01') });

  it('holds face value bought at a price per $1', () => {
    const a = bought();
    expect(a.cash).toBe(newAccount().cash - 9900);
    const row = breakdown(a, { [sym]: 1.01 }).rows[0];
    expect(row.exposure).toBeCloseTo(10_100, 6);
    expect(row.pnl).toBeCloseTo(200, 6);
  });

  it('pays coupons after the position was opened, once', () => {
    const a0 = { ...bought(), couponAt: day('2026-11-01') };
    const r = bondCoupons(a0, day('2027-05-20'));
    expect(r.items.map((i) => [i.time, i.amount])).toEqual([[day('2027-05-15'), 200]]); // 4% / 2 on $10,000
    expect(bondCoupons({ ...a0, couponAt: r.couponAt }, day('2027-06-01')).items).toEqual([]);
    expect(bondCoupons(bought(), day('2027-05-20'))).toEqual({ items: [], couponAt: day('2027-05-20') }); // first call starts the clock
  });

  it('finds bonds that have matured', () => {
    expect(maturedBonds(bought(), day('2028-05-14'))).toEqual([]);
    expect(maturedBonds(bought(), day('2028-05-15'))).toEqual([sym]);
  });
});
