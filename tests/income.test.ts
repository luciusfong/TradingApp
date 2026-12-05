import { describe, expect, it } from 'vitest';
import { contractOf, crudeLastTrade, frontContract, parseContract, rollTime } from '../src/lib/futures';
import { orderSize, percentBudget } from '../src/lib/orderSize';
import { applyOrder, breakdown, newAccount, payDividends, payInterest, rollPosition, shortStockValue } from '../src/lib/paper';

const day = (s: string) => Date.parse(`${s}T00:00:00Z`);
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

describe('futures contract calendar', () => {
  it('names contracts the way Yahoo quotes them', () => {
    expect(contractOf('CL', 2027, 1).yahoo).toBe('CLF27.NYM');
    expect(contractOf('ES', 2026, 12).yahoo).toBe('ESZ26.CME');
    expect(contractOf('GC', 2027, 2).yahoo).toBe('GCG27.CMX');
    expect(contractOf('ZN', 2027, 3).yahoo).toBe('ZNH27.CBT');
    expect(parseContract('UBM27.CBT')).toMatchObject({ root: 'UB', year: 2027, month: 6 });
    expect(parseContract('XYZF27')).toBeNull();
  });

  it('finds WTI last trading days from the 25th of the month before', () => {
    expect(ymd(crudeLastTrade(2027, 1).getTime())).toBe('2026-12-22'); // holidays are ignored: 25 Dec 2026 counts as a business day
    expect(ymd(crudeLastTrade(2026, 12).getTime())).toBe('2026-11-20'); // 25 Nov 2026 is a Wednesday
    expect(ymd(crudeLastTrade(2027, 3).getTime())).toBe('2027-02-22'); // 25 Feb 2027 is a Thursday
  });

  it('rolls equity index futures eight days before the third Friday', () => {
    // December 2026: third Friday is the 18th, roll on Thursday the 10th.
    expect(ymd(rollTime(contractOf('ES', 2026, 12)))).toBe('2026-12-10');
    expect(frontContract('ES', day('2026-12-05')).code).toBe('ESZ26');
    expect(frontContract('NQ', day('2026-12-11')).code).toBe('NQH27');
  });

  it('rolls gold and Treasuries before first notice and skips months not traded', () => {
    // GC Feb 2027: first notice 29 Jan 2027 (Friday), roll three business days earlier.
    expect(ymd(rollTime(contractOf('GC', 2027, 2)))).toBe('2027-01-26');
    expect(frontContract('GC', day('2026-12-05')).code).toBe('GCG27');
    expect(frontContract('GC', day('2027-01-27')).code).toBe('GCJ27');
    expect(frontContract('HG', day('2026-12-05')).code).toBe('HGH27'); // December's roll date has passed
    expect(frontContract('ZN', day('2026-12-05')).code).toBe('ZNH27');
    expect(frontContract('CL', day('2026-12-05')).code).toBe('CLF27');
    expect(frontContract('CL', day('2026-12-16')).code).toBe('CLG27'); // CLF27 rolls 15 Dec, five business days before its last trade
  });
});

describe('paper futures rolls', () => {
  const opened = () => applyOrder(newAccount(), { symbol: 'CL=F', side: 'buy', qty: 2, price: 70, mult: 1000, future: true, contract: 'CLF27.NYM', time: 1 });

  it('keeps the contract an order opened', () => {
    expect(opened().positions['CL=F']).toMatchObject({ qty: 2, contract: 'CLF27.NYM', since: 1 });
    const added = applyOrder(opened(), { symbol: 'CL=F', side: 'buy', qty: 1, price: 71, mult: 1000, future: true, contract: 'CLG27.NYM' });
    expect(added.positions['CL=F'].contract).toBe('CLF27.NYM');
  });

  it('books the old contract and reopens at the new one', () => {
    const a = rollPosition(opened(), 'CL=F', 72, 72.5, 'CLG27.NYM', 5);
    expect(a.positions['CL=F']).toMatchObject({ qty: 2, avgCost: 72.5, contract: 'CLG27.NYM', future: true, mult: 1000 });
    expect(a.realized).toBe(4000);
    expect(a.cash).toBe(newAccount().cash + 4000);
    expect(a.trades.slice(0, 2).map((t) => [t.side, t.qty, t.price, t.note])).toEqual([
      ['buy', 2, 72.5, 'Roll into CLG27'], ['sell', 2, 72, 'Roll out of CLF27'],
    ]);
    // Account value is unchanged by the roll itself.
    expect(breakdown(a, { 'CL=F': 72.5 }).equity).toBe(breakdown(opened(), { 'CL=F': 72 }).equity);
  });

  it('rolls shorts the other way', () => {
    const s = applyOrder(newAccount(), { symbol: 'ES=F', side: 'sell', qty: 1, price: 6000, mult: 50, future: true, contract: 'ESZ26.CME' });
    const a = rollPosition(s, 'ES=F', 5990, 6040, 'ESH27.CME');
    expect(a.trades[0]).toMatchObject({ side: 'sell', note: 'Roll into ESH27' });
    expect(a.trades[1]).toMatchObject({ side: 'buy', pnl: 500 });
    expect(a.positions['ES=F']).toMatchObject({ qty: -1, avgCost: 6040 });
  });
});

describe('percent of portfolio sizing', () => {
  it('turns a percentage of account value into a budget', () => {
    expect(percentBudget('5', 10_000_000)).toBe('500000.00');
    expect(percentBudget('0.5', 123_456.78)).toBe('617.28');
    expect(percentBudget('0', 1000)).toBeNull();
    expect(percentBudget('5', 0)).toBeNull();
    expect(percentBudget('abc', 1000)).toBeNull();
  });

  it('sizes whole shares and contracts from it', () => {
    expect(orderSize('percent', '10', 250, 1, 100_000)).toEqual({ qty: 40, amount: 10_000 });
    expect(orderSize('percent', '1', 70, 1000, 10_000_000)).toEqual({ qty: 1, amount: 70_000 });
    expect(orderSize('percent', '0.1', 70, 1000, 10_000_000)).toEqual({ qty: 0, amount: 0 });
  });
});

describe('dividends and interest', () => {
  const longShort = () => {
    let a = applyOrder(newAccount(), { symbol: 'KO', side: 'buy', qty: 100, price: 60, time: day('2026-11-01') });
    a = applyOrder(a, { symbol: 'T', side: 'sell', qty: 50, price: 25, time: day('2026-11-01') });
    return a;
  };

  it('starts the clock without back-paying', () => {
    const a = payDividends(longShort(), { KO: [{ date: day('2026-11-10'), amount: 0.51 }] }, day('2026-11-20'));
    expect(a.income ?? []).toEqual([]);
    expect(a.divAt).toBe(day('2026-11-20'));
  });

  it('pays longs and charges shorts for ex-dates after the last check', () => {
    const a0 = { ...longShort(), divAt: day('2026-11-05') };
    const divs = {
      KO: [{ date: day('2026-12-01'), amount: 0.51 }, { date: day('2026-09-01'), amount: 0.51 }],
      T: [{ date: day('2026-11-28'), amount: 0.2775 }],
    };
    const a = payDividends(a0, divs, day('2026-12-02'));
    expect(a.income!.map((i) => [i.symbol, i.amount])).toEqual([['KO', 51], ['T', -13.88]]);
    expect(a.cash).toBeCloseTo(a0.cash + 51 - 13.88, 2);
    expect(a.incomeTotal).toBeCloseTo(37.12, 2);
    // Already paid: a second check pays nothing more.
    expect(payDividends(a, divs, day('2026-12-03')).income).toHaveLength(2);
  });

  it('does not pay a dividend whose ex-date came before the position was opened', () => {
    const a0 = { ...longShort(), divAt: day('2026-10-01') };
    const a = payDividends(a0, { KO: [{ date: day('2026-10-15'), amount: 0.51 }] }, day('2026-11-02'));
    expect(a.income ?? []).toEqual([]);
  });

  it('pays daily interest on cash, leaving out short-sale proceeds', () => {
    const a0 = { ...longShort(), interestAt: day('2026-12-01') };
    const short = shortStockValue(a0, { T: 26 });
    expect(short).toBe(1300);
    const a = payInterest(a0, 3.65, short, day('2026-12-03') + 3600e3);
    const balance = a0.cash - 1300;
    expect(a.income![0]).toMatchObject({ kind: 'interest', amount: Math.round(balance * 0.0365 * (2 / 365) * 100) / 100 });
    expect(a.interestAt).toBe(day('2026-12-03'));
    // Same day again: nothing more.
    expect(payInterest(a, 3.65, short, day('2026-12-03') + 7200e3)).toBe(a);
  });

  it('waits when there is no usable rate', () => {
    const a0 = { ...newAccount(), interestAt: day('2026-12-01') };
    expect(payInterest(a0, NaN, 0, day('2026-12-05'))).toBe(a0);
  });
});
