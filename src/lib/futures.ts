// Futures contract months and roll dates for the paper account.
//
// The watchlist shows continuous "main" series (CL=F and so on). A paper futures
// position is held in one dated contract instead, priced from that contract's own
// Yahoo symbol (CLF27.NYM: root, month code, two-digit year, exchange), and rolled
// into the next contract a few days before the old one stops trading or reaches
// first notice. Exchange holidays are ignored: only weekends are skipped, so a
// roll can land a day early or late around a holiday.

export const MONTH_CODES = 'FGHJKMNQUVXZ'; // January to December

interface Spec {
  exch: string; // Yahoo exchange suffix
  months: number[]; // listed months traded for rolling, 1-12
  // Roll date as [year, month (0-11), day] in UTC for a contract delivering in year y, month m (1-12).
  roll: (y: number, m: number) => Date;
}

const utc = (y: number, m0: number, d: number) => new Date(Date.UTC(y, m0, d));
const weekend = (d: Date) => d.getUTCDay() === 0 || d.getUTCDay() === 6;
function addBusinessDays(d: Date, n: number): Date {
  const out = new Date(d.getTime());
  const step = n < 0 ? -1 : 1;
  for (let left = Math.abs(n); left > 0;) {
    out.setUTCDate(out.getUTCDate() + step);
    if (!weekend(out)) left--;
  }
  return out;
}
// Last business day of the month before delivery: first notice for gold, copper and Treasuries.
function lastBusinessDayBefore(y: number, m: number): Date {
  const d = utc(y, m - 1, 0); // day 0 of the delivery month is the last day of the month before
  while (weekend(d)) d.setUTCDate(d.getUTCDate() - 1);
  return d;
}
// Third Friday of the month: equity index futures expire then.
function thirdFriday(y: number, m: number): Date {
  const d = utc(y, m - 1, 1);
  while (d.getUTCDay() !== 5) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCDate(d.getUTCDate() + 14);
  return d;
}
// WTI: trading ends 3 business days before the 25th of the month before delivery
// (counted from the business day before the 25th when the 25th is not one).
export function crudeLastTrade(y: number, m: number): Date {
  const ref = utc(y, m - 2, 25);
  while (weekend(ref)) ref.setUTCDate(ref.getUTCDate() - 1);
  return addBusinessDays(ref, -3);
}

const QUARTERS = [3, 6, 9, 12];
const SPECS: Record<string, Spec> = {
  CL: { exch: 'NYM', months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], roll: (y, m) => addBusinessDays(crudeLastTrade(y, m), -5) },
  // CME's roll date: the Thursday eight days before expiry.
  ES: { exch: 'CME', months: QUARTERS, roll: (y, m) => new Date(thirdFriday(y, m).getTime() - 8 * 864e5) },
  NQ: { exch: 'CME', months: QUARTERS, roll: (y, m) => new Date(thirdFriday(y, m).getTime() - 8 * 864e5) },
  GC: { exch: 'CMX', months: [2, 4, 6, 8, 10, 12], roll: (y, m) => addBusinessDays(lastBusinessDayBefore(y, m), -3) },
  HG: { exch: 'CMX', months: [3, 5, 7, 9, 12], roll: (y, m) => addBusinessDays(lastBusinessDayBefore(y, m), -3) },
  ZN: { exch: 'CBT', months: QUARTERS, roll: (y, m) => addBusinessDays(lastBusinessDayBefore(y, m), -3) },
  UB: { exch: 'CBT', months: QUARTERS, roll: (y, m) => addBusinessDays(lastBusinessDayBefore(y, m), -3) },
};
// Rolls happen at 14:00 UTC on the roll date, during US trading hours.
const ROLL_HOUR_MS = 14 * 3600e3;

/** 'CL' for 'CL=F', or null when the app has no contract calendar for it. */
export function rootOf(symbol: string): string | null {
  const m = /^([A-Z0-9]+)=F$/.exec(symbol);
  return m && SPECS[m[1]] ? m[1] : null;
}
export const canRoll = (symbol: string) => rootOf(symbol) !== null;

export interface Contract { root: string; year: number; month: number; code: string; yahoo: string }

export function contractOf(root: string, year: number, month: number): Contract {
  const code = `${root}${MONTH_CODES[month - 1]}${String(year % 100).padStart(2, '0')}`;
  return { root, year, month, code, yahoo: `${code}.${SPECS[root].exch}` };
}
/** Reads 'CLF27.NYM' (or 'CLF27'). Two-digit years are taken as 20xx. */
export function parseContract(s: string): Contract | null {
  const m = /^([A-Z0-9]+?)([FGHJKMNQUVXZ])(\d{2})(?:\.[A-Z]+)?$/.exec(s);
  if (!m || !SPECS[m[1]]) return null;
  return contractOf(m[1], 2000 + Number(m[3]), MONTH_CODES.indexOf(m[2]) + 1);
}
export function rollTime(c: Contract): number {
  return SPECS[c.root].roll(c.year, c.month).getTime() + ROLL_HOUR_MS;
}
/** The contract to hold at `now`: the first listed month whose roll time has not passed. */
export function frontContract(root: string, now = Date.now()): Contract {
  const spec = SPECS[root];
  const d = new Date(now);
  let year = d.getUTCFullYear();
  let month = d.getUTCMonth() + 1;
  for (let i = 0; i < 40; i++) {
    if (spec.months.includes(month)) {
      const c = contractOf(root, year, month);
      if (rollTime(c) > now) return c;
    }
    month++;
    if (month > 12) { month = 1; year++; }
  }
  throw new Error(`No contract found for ${root}.`);
}
export const contractLabel = (c: Contract) =>
  `${new Date(Date.UTC(c.year, c.month - 1, 1)).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })} (${c.code})`;
