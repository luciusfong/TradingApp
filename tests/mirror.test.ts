import { describe, expect, it, vi } from 'vitest';

const prefs = new Map<string, string>();
vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    set: async ({ key, value }: { key: string; value: string }) => { prefs.set(key, value); },
    get: async ({ key }: { key: string }) => ({ value: prefs.get(key) ?? null }),
    remove: async ({ key }: { key: string }) => { prefs.delete(key); },
  },
}));

import { adoptBackground, localChanged, mirrorStrategies } from '../src/lib/mirror';
import { loadLog, loadRules } from '../src/lib/strategy';
import { loadPaper } from '../src/lib/store';

describe('background strategy hand-off', () => {
  it('adopts only newer state written by the background job', async () => {
    const mem = new Map<string, string>();
    (globalThis as any).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
    (globalThis as any).window ??= { dispatchEvent: () => true };

    const legacy = { start: 100_000, cash: 99_000, realized: 25,
      positions: { AAPL: { qty: 10, avgCost: 100 } }, trades: [{ symbol: 'AAPL', side: 'buy', qty: 10, price: 100, time: 10 }] };
    mem.set('ta.paper', JSON.stringify(legacy));
    const upgraded = { ...legacy, start: 10_000_000, cash: 9_999_000 };
    expect(loadPaper()).toEqual(upgraded);
    expect(loadPaper()).toEqual(upgraded);
    localChanged(); // rev 1
    await mirrorStrategies(true, false);
    const copy = JSON.parse(prefs.get('strategy.state')!);
    expect(copy).toMatchObject({ rev: 1, from: 'app', bg: true, autoRoll: false, paper: upgraded });
    expect(await adoptBackground()).toEqual([]); // the app's own copy is not adopted

    const bg = { ...copy, rev: 2, from: 'bg', rules: [{ id: 'p', kind: 'price', symbol: 'AAPL', takeProfit: 1, stopLoss: null, qty: null, on: false, created: 0 }],
      log: [{ ruleId: 'p', text: 'Sold 5 AAPL at 2.00: reached target 1.', time: 99, ok: true, bg: true }],
      paper: { ...legacy, cash: 99_250 } };
    prefs.set('strategy.state', JSON.stringify(bg));
    const fresh = await adoptBackground();
    expect(fresh.map((f) => f.text)).toEqual(['Sold 5 AAPL at 2.00: reached target 1.']);
    expect(loadPaper().cash).toBe(9_999_250);
    expect(loadRules()[0].on).toBe(false);
    expect(loadLog()).toHaveLength(1);
    expect(await adoptBackground()).toEqual([]); // only once

    localChanged(); // the app moved on (rev 3): an old background copy is ignored
    prefs.set('strategy.state', JSON.stringify({ ...bg, rev: 3, paper: { ...bg.paper, cash: 1 } }));
    expect(await adoptBackground()).toEqual([]);
    expect(loadPaper().cash).toBe(9_999_250);
  });
});
