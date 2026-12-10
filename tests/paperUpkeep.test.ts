import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { httpGet } from '../src/lib/http';
import { applyOrder, breakdown, newAccount, START_CASH } from '../src/lib/paper';
import { paperPrice, priceSymbols } from '../src/lib/paperUpkeep';
import { loadPaper, savePaper } from '../src/lib/store';
import { checkStrategies } from '../src/lib/strategyRun';

vi.mock('../src/lib/http', () => ({ httpGet: vi.fn() }));
vi.mock('@capacitor/preferences', () => ({
  Preferences: { get: async () => ({ value: null }), set: async () => {} },
}));

const time = Date.UTC(2026, 11, 10, 14); // ESZ26 rolls at this time.
const opening = { symbol: 'ES=F', side: 'buy' as const, qty: 1, price: 6000, mult: 50, future: true, contract: 'ESZ26.CME', time: time - 1000 };
function chart(symbol: string, price: number, quotedAt = time / 1000) {
  return { chart: { result: [{ meta: { symbol, regularMarketPrice: price, regularMarketTime: quotedAt } }] } };
}

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal('window', new EventTarget());
  vi.useFakeTimers();
  vi.setSystemTime(time);
  vi.mocked(httpGet).mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('requires the exact dated quote for a paper fill and for strategy valuation', async () => {
  const held = applyOrder(newAccount(), opening);
  vi.mocked(httpGet).mockResolvedValue(chart('ES=F', 6015));
  await expect(paperPrice('ES=F', held.positions['ES=F'], 'key')).rejects.toThrow('ESZ26.CME');
  expect(await priceSymbols(held, ['ES=F'], 'key')).toEqual({});
  vi.mocked(httpGet).mockResolvedValue(chart('ESZ26.CME', 0));
  await expect(paperPrice('ES=F', held.positions['ES=F'], '')).rejects.toThrow();
  vi.mocked(httpGet).mockResolvedValue(chart('ESZ26.CME', 6010, 0));
  await expect(paperPrice('ES=F', held.positions['ES=F'], '')).rejects.toThrow();
  expect(vi.mocked(httpGet).mock.calls.every(([url]) => url.includes('/ESZ26.CME?'))).toBe(true);
  vi.mocked(httpGet).mockResolvedValue(chart('ESH27.CME', 6050));
  expect(await paperPrice('ES=F', undefined, 'key')).toBe(6050);
  expect(httpGet).toHaveBeenLastCalledWith(expect.stringContaining('/ESH27.CME?'), 'json');
});

it('waits for both deliveries, then rolls once even without any strategy rules', async () => {
  const account = applyOrder(newAccount(), opening);
  savePaper(account);
  let incoming = 'ES=F';
  vi.mocked(httpGet).mockImplementation(async (url) => {
    if (url.includes('/ESZ26.CME?')) return chart('ESZ26.CME', 6010);
    if (url.includes('/ESH27.CME?')) return chart(incoming, 6050);
    throw new Error('No quote');
  });
  expect(await checkStrategies('')).toEqual([]);
  expect(loadPaper().positions).toEqual(account.positions);
  expect(loadPaper().trades).toEqual(account.trades);

  incoming = 'ESH27.CME';
  expect(await checkStrategies('')).toMatchObject([{ text: expect.stringContaining('Rolled 1 ESZ26 into ESH27') }]);
  const rolled = loadPaper();
  expect(rolled).toMatchObject({ cash: START_CASH + 500, realized: 500 });
  expect(rolled.positions['ES=F']).toMatchObject({ qty: 1, mult: 50, avgCost: 6050, contract: 'ESH27.CME' });
  expect(rolled.trades).toMatchObject([
    { side: 'buy', price: 6050, note: 'Roll into ESH27' },
    { side: 'sell', price: 6010, note: 'Roll out of ESZ26', pnl: 500 },
    account.trades[0],
  ]);
  expect(breakdown(rolled, { 'ES=F': 6050 }).equity).toBe(breakdown(account, { 'ES=F': 6010 }).equity);
  expect(await checkStrategies('')).toEqual([]);
  expect(loadPaper()).toEqual(rolled);
});
