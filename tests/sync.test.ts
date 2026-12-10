import { beforeEach, describe, expect, it, vi } from 'vitest';

const prefs = new Map<string, string>();
vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    set: async ({ key, value }: { key: string; value: string }) => { prefs.set(key, value); },
    get: async ({ key }: { key: string }) => ({ value: prefs.get(key) ?? null }),
    remove: async ({ key }: { key: string }) => { prefs.delete(key); },
  },
}));

import { driveApi, GoogleError, type Drive } from '../src/lib/google';
import { applyOrder, newAccount, type Account } from '../src/lib/paper';
import { hasLocalChanges, loadSyncState, plan, runsAutomation, signOut, syncData, syncNow, hashData, type Deps } from '../src/lib/sync';

// Each phone has its own storage; the Drive belongs to the Google account.
const mem = (): Storage => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } } as Storage;
};
(globalThis as any).window = { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} };

class FakeDrive {
  files = new Map<string, { name: string; text: string; t: number }>();
  offline = false;
  onRead?: () => void;
  onWrite?: () => void;
  n = 0;
  constructor(public sub: string, public email: string) {}
  api(): Drive {
    const gate = () => { if (this.offline) throw new GoogleError('offline', 'No connection. Sync will retry.'); };
    return {
      whoAmI: async () => { gate(); return { sub: this.sub, email: this.email }; },
      list: async (prefix) => { gate(); return [...this.files].filter(([, f]) => f.name.includes(prefix)).sort((a, b) => b[1].t - a[1].t).map(([id, f]) => ({ id, name: f.name, modifiedTime: new Date(f.t).toISOString() })); },
      read: async (id) => { gate(); this.onRead?.(); return this.files.get(id)!.text; },
      create: async (name, text) => { gate(); const id = `f${++this.n}`; this.files.set(id, { name, text, t: Date.now() + this.n }); return id; },
      update: async (id, text) => { gate(); this.onWrite?.(); this.files.set(id, { ...this.files.get(id)!, text, t: Date.now() + ++this.n }); },
    };
  }
  doc() { return JSON.parse([...this.files.values()].find((f) => f.name === 'midas-portfolio.json')!.text); }
}

let drive: FakeDrive;
const revoked: string[] = [];
const deps = (): Deps => ({ auth: { token: async () => 'tok', revoke: async (e) => { revoked.push(e); } }, drive: () => drive.api() });
const phone = (s: Storage) => { (globalThis as any).localStorage = s; };
const paper = (): Account => JSON.parse(localStorage.getItem('ta.paper') ?? 'null') ?? newAccount();
const setPaper = (a: Account) => localStorage.setItem('ta.paper', JSON.stringify(a));
const buy = (sym: string, qty: number, price: number) => setPaper(applyOrder(paper(), { symbol: sym, side: 'buy', qty, price, time: 1 }));

let A: Storage, B: Storage;
beforeEach(() => {
  drive = new FakeDrive('google-sub-1', 'me@example.com');
  A = mem(); B = mem();
  prefs.clear();
});

describe('portfolio sync through Google Drive', () => {
  it('uploads the first phone, restores it on a second phone, and keeps keys off Drive', async () => {
    phone(A);
    localStorage.setItem('ta.settings', JSON.stringify({ finnhubKey: 'SECRET-FH', ibkrUrl: 'https://gw.example', notify: true, bgStrategies: true, currency: 'MYR' }));
    localStorage.setItem('ta.watchlist', JSON.stringify([{ symbol: 'AAPL' }]));
    buy('AAPL', 10, 100);
    const sold = applyOrder(paper(), { symbol: 'AAPL', side: 'sell', qty: 4, price: 110, time: 2 });
    setPaper(sold);
    localStorage.setItem('ta.rules', JSON.stringify([{ id: 'r1', kind: 'rebalance', on: true, auto: true, drift: 5, targets: [] }]));
    expect(await syncNow({ interactive: true }, deps())).toBe('uploaded');
    const text = [...drive.files.values()][0].text;
    expect(text).not.toContain('SECRET-FH');
    expect(text).not.toContain('gw.example');
    expect(drive.doc()).toMatchObject({ owner: 'google-sub-1', data: { 'ta.settings': { currency: 'MYR' } } });
    expect(drive.doc().data['ta.settings']).not.toHaveProperty('notify');
    expect(runsAutomation()).toBe(true);

    phone(B);
    localStorage.setItem('ta.settings', JSON.stringify({ finnhubKey: 'B-KEY', currency: '' }));
    expect(await syncNow({ interactive: true }, deps())).toBe('downloaded');
    const b = paper();
    expect(b).toEqual(sold); // holdings, cash, trades and realized P/L match
    expect(b.realized).toBeCloseTo(40);
    expect(JSON.parse(localStorage.getItem('ta.rules')!)).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem('ta.settings')!)).toMatchObject({ finnhubKey: 'B-KEY', currency: 'MYR' });
    expect(runsAutomation()).toBe(false); // the first phone keeps running strategies
    expect(hasLocalChanges()).toBe(false);
  });

  it('keeps offline changes and uploads them when the connection returns', async () => {
    phone(A); buy('MSFT', 1, 400); await syncNow({ interactive: true }, deps());
    phone(B); await syncNow({ interactive: true }, deps());
    drive.offline = true;
    buy('NVDA', 5, 100);
    await expect(syncNow({}, deps())).rejects.toThrow(/No connection/);
    expect(loadSyncState().error).toMatch(/No connection/);
    expect(hasLocalChanges()).toBe(true);
    expect(paper().positions.NVDA.qty).toBe(5);
    drive.offline = false;
    expect(await syncNow({}, deps())).toBe('uploaded');
    expect(loadSyncState().error).toBeUndefined();
    phone(A);
    expect(await syncNow({}, deps())).toBe('downloaded');
    expect(paper().positions.NVDA.qty).toBe(5);
    expect(await syncNow({}, deps())).toBe('none');
  });

  it('asks when both phones changed, and saves the copy not kept', async () => {
    phone(A); buy('MSFT', 1, 400); await syncNow({ interactive: true }, deps());
    phone(B); await syncNow({ interactive: true }, deps());
    buy('AMD', 2, 100);
    phone(A); buy('TSLA', 3, 200); await syncNow({}, deps());
    phone(B);
    expect(await syncNow({}, deps())).toBe('ask');
    expect(loadSyncState().ask).toMatchObject({ why: 'both' });
    expect(paper().positions.AMD).toBeDefined(); // nothing changed yet
    expect(await syncNow({ resolve: 'cloud' }, deps())).toBe('downloaded');
    expect(paper().positions.TSLA.qty).toBe(3);
    expect(paper().positions.AMD).toBeUndefined();
    const kept = [...drive.files.values()].filter((f) => f.name.startsWith('midas-replaced-'));
    expect(kept).toHaveLength(1);
    const backup = JSON.parse(kept[0].text);
    expect(backup).toMatchObject({ app: 'Midas', kind: 'backup', version: 1 });
    expect(backup.data['ta.paper'].positions.AMD.qty).toBe(2);
    expect(loadSyncState().ask).toBeUndefined();
  });

  it('asks before linking a used phone to an account that already has a portfolio', async () => {
    phone(A); buy('MSFT', 1, 400); await syncNow({ interactive: true }, deps());
    phone(B); buy('IBM', 7, 100);
    expect(await syncNow({ interactive: true }, deps())).toBe('ask');
    expect(loadSyncState().ask?.why).toBe('first');
    expect(await syncNow({ resolve: 'local' }, deps())).toBe('uploaded');
    expect(drive.doc().data['ta.paper'].positions.IBM.qty).toBe(7);
    const kept = JSON.parse([...drive.files.values()].find((f) => f.name.startsWith('midas-replaced-'))!.text);
    expect(kept.data['ta.paper'].positions.MSFT.qty).toBe(1);
  });

  it('refuses a Drive copy that names another account, and treats a new account as a new link', async () => {
    phone(A); buy('MSFT', 1, 400); await syncNow({ interactive: true }, deps());
    const doc = drive.doc();
    drive.files.set('f1', { name: 'midas-portfolio.json', text: JSON.stringify({ ...doc, owner: 'someone-else' }), t: Date.now() });
    phone(B);
    await expect(syncNow({ interactive: true }, deps())).rejects.toThrow(/different Google account/);
    expect(localStorage.getItem('ta.paper')).toBeNull();

    // Phone A signs in as another account with its own, empty Drive.
    drive = new FakeDrive('google-sub-2', 'other@example.com');
    phone(A);
    expect(await syncNow({ interactive: true }, deps())).toBe('uploaded');
    expect(loadSyncState()).toMatchObject({ sub: 'google-sub-2', owner: 'google-sub-2' });
  });

  it('does not lose a background fill that lands while Drive is being read', async () => {
    phone(A); buy('MSFT', 1, 400); await syncNow({ interactive: true }, deps());
    phone(B); await syncNow({ interactive: true }, deps());
    phone(A); buy('AAPL', 1, 100); await syncNow({}, deps());
    phone(B);
    drive.onRead = () => { drive.onRead = undefined; buy('XOM', 9, 100); };
    // Drive changed, then the phone changed mid-sync: nothing is overwritten.
    expect(await syncNow({}, deps())).toBe('retry');
    expect(paper().positions.XOM.qty).toBe(9);
    expect(await syncNow({}, deps())).toBe('ask');
  });

  it('a fill during an upload stays marked for the next upload', async () => {
    phone(A); buy('MSFT', 1, 400); await syncNow({ interactive: true }, deps());
    buy('GE', 1, 100);
    drive.onWrite = () => { drive.onWrite = undefined; buy('F', 3, 10); };
    expect(await syncNow({}, deps())).toBe('uploaded');
    expect(drive.doc().data['ta.paper'].positions.F).toBeUndefined();
    expect(hasLocalChanges()).toBe(true);
    expect(await syncNow({}, deps())).toBe('uploaded');
    expect(drive.doc().data['ta.paper'].positions.F.qty).toBe(3);
  });

  it('moves strategy running to another phone on request', async () => {
    phone(A); await syncNow({ interactive: true }, deps());
    phone(B); await syncNow({ interactive: true }, deps());
    expect(runsAutomation()).toBe(false);
    expect(await syncNow({ claim: true }, deps())).toBe('uploaded');
    expect(runsAutomation()).toBe(true);
    phone(A); await syncNow({}, deps());
    expect(runsAutomation()).toBe(false);
  });

  it('signs out keeping or removing the data', async () => {
    phone(A); buy('MSFT', 1, 400); await syncNow({ interactive: true }, deps());
    await signOut(false, deps());
    expect(revoked).toContain('me@example.com');
    expect(loadSyncState()).toEqual({});
    expect(paper().positions.MSFT).toBeDefined();
    expect(runsAutomation()).toBe(true);
    expect(await syncNow({}, deps())).toBe('signed-out');
    await syncNow({ interactive: true }, deps()); // same data: links again without asking
    expect(loadSyncState().ask).toBeUndefined();
    await signOut(true, deps());
    expect(localStorage.getItem('ta.paper')).toBeNull();
  });

  it('plans from the stamp and content last matched', () => {
    const data = syncData(() => null);
    const h = hashData(data);
    const cloud = { app: 'Midas', kind: 'sync', version: 1, owner: 's', stamp: 'x', savedAt: '', device: 'd', runner: 'd', data } as const;
    expect(plan({}, 's', null, h, true)).toBe('push');
    expect(plan({ owner: 's', baseStamp: 'x', baseHash: h }, 's', cloud, h, true)).toBe('none');
    expect(plan({ owner: 's', baseStamp: 'x', baseHash: 'old' }, 's', cloud, h, true)).toBe('push');
    expect(plan({ owner: 's', baseStamp: 'y', baseHash: h }, 's', cloud, h, true)).toBe('adopt');
    expect(plan({ owner: 's', baseStamp: 'y', baseHash: 'old' }, 's', { ...cloud, data: { a: 1 } }, h, false)).toBe('ask-both');
    expect(hashData({ a: { x: 1, y: 2 } })).toBe(hashData({ a: { y: 2, x: 1 } }));
  });
});

describe('Drive requests', () => {
  it('replaces a refused token once and maps errors', async () => {
    const seen: string[] = [];
    let calls = 0;
    const f = (async (_url: string, init: RequestInit) => {
      seen.push((init.headers as any).Authorization);
      calls++;
      if (calls === 1) return new Response('', { status: 401 });
      return new Response(JSON.stringify({ sub: 'abc', email: 'me@example.com', email_verified: true }), { status: 200 });
    }) as typeof fetch;
    const api = driveApi(async (fresh) => (fresh ? 'new' : 'old'), f);
    expect(await api.whoAmI()).toEqual({ sub: 'abc', email: 'me@example.com' });
    expect(seen).toEqual(['Bearer old', 'Bearer new']);
    const off = driveApi(async () => 't', (async () => new Response(JSON.stringify({ error: { errors: [{ reason: 'accessNotConfigured' }] } }), { status: 403 })) as typeof fetch);
    await expect(off.list('x')).rejects.toThrow(/Drive API is turned off/);
  });
});
