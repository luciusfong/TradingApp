// Google-linked sync of the paper portfolio (with its trades, income and strategies), the
// watchlist, the Screener filters and settings, so the same portfolio follows the user to
// another phone. The copy lives in one file in the hidden app-data folder of the user's own
// Google Drive (google.ts). Nothing here runs on a server.
//
// Rules:
// - The phone always keeps its own full copy and works offline. Sync compares the phone's
//   data with the Drive copy and either uploads, downloads, or, when both changed since they
//   last matched, asks which one to keep. Nothing is merged silently, and the copy not kept is
//   saved to Drive as a replaced copy that can be restored like a backup file.
// - Each upload carries a new random stamp. The phone remembers the stamp and the content it
//   last matched, which is how it tells "Drive changed", "this phone changed" and "both".
// - Automatic changes to the account (strategies, futures rolls, dividends, interest, and the
//   Android background job) run on one phone per Google account, the strategy phone named in
//   the Drive copy, so two phones can never fill the same rebalance twice. Another phone can
//   take that role over from Profile. Orders placed by hand work on any phone.
// - Keys, tokens and per-phone settings (Finnhub key, IBKR gateway, alert and background
//   switches) are never uploaded, and the Wise token lives in a separate store (native.ts).
// - The Drive copy names the Google account id it belongs to; a copy for another id is refused.
import { adoptBackground, localChanged, PAPER_EVENT } from './mirror';
import { read, write } from './store';
import { driveApi, forgetToken, GoogleError, nativeAuth, type Auth, type Drive } from './google';

export const SYNC_KEYS = ['ta.watchlist', 'ta.settings', 'ta.filters', 'ta.paper', 'ta.rules', 'ta.rulelog'] as const;
/** Settings that belong to the phone, not the account. */
export const DEVICE_ONLY = ['finnhubKey', 'ibkrUrl', 'notify', 'bgStrategies'] as const;
export const FILE = 'midas-portfolio.json';
const REPLACED = 'midas-replaced-';
export const SYNC_EVENT = 'ta-sync-changed';

export interface CloudDoc {
  app: 'Midas'; kind: 'sync'; version: 1;
  owner: string; // Google account id (OpenID "sub")
  stamp: string; savedAt: string; device: string; deviceName?: string;
  runner: string; // the phone that runs automatic strategies and account upkeep
  data: Record<string, unknown>;
}
export interface SyncState {
  sub?: string; email?: string; // the signed-in Google account
  owner?: string; // the account this phone's data is linked to
  baseStamp?: string; baseHash?: string; // the Drive copy and the content this phone last matched
  runner?: string; fileId?: string; at?: number;
  error?: string; ask?: Ask;
}
export interface Ask { why: 'first' | 'both'; cloud: string; local: string; cloudAt: string }
export type Outcome = 'signed-out' | 'none' | 'uploaded' | 'downloaded' | 'ask' | 'retry';

type Get = (key: string) => string | null;
type Set = (key: string, value: string) => void;
const STATE = 'ta.sync';
export const loadSyncState = (): SyncState => read<SyncState>(STATE, {});
const saveSyncState = (s: SyncState) => { write(STATE, s); emit(); };
const emit = () => { try { window.dispatchEvent(new Event(SYNC_EVENT)); } catch { /* tests */ } };

const randomId = () => {
  try { return crypto.randomUUID(); } catch { return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`; }
};
export function deviceId(): string {
  let id = read<string>('ta.device', '');
  if (!id) { id = randomId(); write('ta.device', id); }
  return id;
}

const parse = (t: string | null): any => { if (t === null) return undefined; try { return JSON.parse(t); } catch { return undefined; } };
const stripDevice = (s: any) => {
  if (!s || typeof s !== 'object') return s;
  const out = { ...s };
  for (const k of DEVICE_ONLY) delete out[k];
  return out;
};

/** What gets uploaded: the account's data without keys or per-phone settings. */
export function syncData(get: Get): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const k of SYNC_KEYS) {
    const v = parse(get(k));
    if (v !== undefined) data[k] = k === 'ta.settings' ? stripDevice(v) : v;
  }
  return data;
}

/** Puts downloaded data on the phone, keeping the phone's own keys and per-phone settings. */
export function applySyncData(data: Record<string, unknown>, get: Get, set: Set, remove: (k: string) => void): void {
  const mine = parse(get('ta.settings')) ?? {};
  for (const k of SYNC_KEYS) {
    if (!(k in data)) { remove(k); continue; }
    let v = data[k];
    if (k === 'ta.settings') {
      v = { ...stripDevice(v) };
      for (const d of DEVICE_ONLY) if (d in mine) (v as any)[d] = mine[d];
    }
    set(k, JSON.stringify(v));
  }
  set('ta.v3', 'true'); // a synced watchlist is the user's own
}

// Key order does not matter: settings are re-saved with defaults first.
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => (v as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
export function hashData(data: Record<string, unknown>): string {
  // FNV-1a over the canonical text; only used to tell whether content changed.
  const s = canonical(data);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${(h >>> 0).toString(16)}:${s.length}`;
}

/** A phone that has never been used: nothing to lose by taking the Drive copy. */
export function isPristine(data: Record<string, unknown>): boolean {
  const p = data['ta.paper'] as any;
  const paperUnused = !p || ((!p.trades || p.trades.length === 0) && (!p.positions || Object.keys(p.positions).length === 0) && p.cash === p.start && !(p.income?.length));
  const rules = data['ta.rules'] as any[] | undefined;
  const list = data['ta.watchlist'] as any[] | undefined;
  return paperUnused && !(rules?.length) && !(list?.length);
}

export function describeData(data: Record<string, unknown>): string {
  const p = data['ta.paper'] as any;
  const positions = p?.positions ? Object.keys(p.positions).length : 0;
  const trades = Array.isArray(p?.trades) ? p.trades.length : 0;
  const cash = typeof p?.cash === 'number' ? `$${Math.round(p.cash).toLocaleString('en-US')} cash` : 'a new paper account';
  const list = Array.isArray(data['ta.watchlist']) ? (data['ta.watchlist'] as unknown[]).length : 0;
  const rules = Array.isArray(data['ta.rules']) ? (data['ta.rules'] as unknown[]).length : 0;
  return `${cash}, ${positions} ${positions === 1 ? 'position' : 'positions'}, ${trades} ${trades === 1 ? 'trade' : 'trades'}, ${rules} ${rules === 1 ? 'strategy' : 'strategies'}, ${list} watchlist ${list === 1 ? 'ticker' : 'tickers'}`;
}

export type Plan = 'push' | 'adopt' | 'none' | 'ask-first' | 'ask-both';
/** What to do, given the phone's sync state, the Drive copy and the phone's data. */
export function plan(s: SyncState, sub: string, cloud: CloudDoc | null, localHash: string, pristine: boolean): Plan {
  if (!cloud) return 'push';
  const cloudHash = hashData(cloud.data);
  if (s.owner !== sub) {
    // First sync of this phone's data with this account.
    if (cloudHash === localHash || pristine) return 'adopt';
    return 'ask-first';
  }
  const dirty = localHash !== s.baseHash;
  if (cloud.stamp === s.baseStamp) return dirty ? 'push' : 'none';
  if (!dirty || cloudHash === localHash) return 'adopt';
  return 'ask-both';
}

/** Whether this phone runs automatic strategies and account upkeep. */
export function runsAutomation(s: SyncState = loadSyncState(), device = deviceId()): boolean {
  if (!s.sub || s.owner !== s.sub || !s.runner) return true; // not linked: the phone works alone
  return s.runner === device;
}

export interface Deps { auth: Auth; drive?: (token: (fresh: boolean) => Promise<string>) => Drive; deviceName?: string }
const defaultDeps = (): Deps => ({ auth: nativeAuth });

function driveFor(d: Deps, s: SyncState, interactive = false): Drive {
  let first = interactive;
  const token = (fresh: boolean) => {
    const t = d.auth.token({ interactive: first, email: s.email, fresh });
    first = false;
    return t;
  };
  return (d.drive ?? ((t) => driveApi(t)))(token);
}

async function readCloud(drive: Drive, sub: string): Promise<{ doc: CloudDoc | null; fileId?: string }> {
  const files = (await drive.list(FILE)).filter((f) => f.name === FILE);
  let best: { doc: CloudDoc; fileId: string } | null = null;
  // Two phones linking at the same moment could each create the file; the newest wins.
  for (const f of files) {
    const doc = parse(await drive.read(f.id)) as CloudDoc | undefined;
    if (!doc || doc.app !== 'Midas' || doc.kind !== 'sync' || typeof doc.data !== 'object' || doc.data === null) continue;
    if (doc.version !== 1) throw new GoogleError('version', 'Your Google Drive copy was saved by a newer Midas. Update the app to sync.');
    if (doc.owner !== sub) throw new GoogleError('owner', 'The Drive copy belongs to a different Google account, so it was not used.');
    if (!best || doc.savedAt > best.doc.savedAt) best = { doc, fileId: f.id };
  }
  return best ? { doc: best.doc, fileId: best.fileId } : { doc: null };
}

async function saveReplaced(drive: Drive, data: Record<string, unknown>, from: string) {
  const now = new Date();
  const backup = { app: 'Midas', kind: 'backup', version: 1, savedAt: now.toISOString(), replacedFrom: from, data };
  await drive.create(`${REPLACED}${now.toISOString().replace(/[:.]/g, '-')}.json`, JSON.stringify(backup));
}

export interface SyncOptions {
  interactive?: boolean; // the user tapped Sign in: may show Google's screens
  resolve?: 'cloud' | 'local'; // answer to an Ask
  claim?: boolean; // make this phone the strategy phone
}

let inflight: Promise<Outcome> | null = null;
/** One sync at a time; a call made during a sync waits for it and then runs. */
export function syncNow(o: SyncOptions = {}, deps: Deps = defaultDeps()): Promise<Outcome> {
  const run = async (): Promise<Outcome> => {
    try { return await sync(o, deps); } finally { inflight = null; }
  };
  const next: Promise<Outcome> = inflight ? inflight.catch(() => 'retry' as Outcome).then(run) : run();
  inflight = next;
  return next;
}

async function sync(o: SyncOptions, d: Deps): Promise<Outcome> {
  const ls = localStorage;
  const get: Get = (k) => ls.getItem(k);
  let s = loadSyncState();
  if (!o.interactive && !s.sub) return 'signed-out';
  try {
    const drive = driveFor(d, s, o.interactive);
    const who = await drive.whoAmI();
    if (s.sub && s.sub !== who.sub) {
      // A different account answered: treat it as a new sign-in, never as the old account.
      s = {};
    }
    s = { ...s, sub: who.sub, email: who.email };
    // Take over anything the background job did first, so it is part of what is compared.
    await adoptBackground().catch(() => []);
    const local = syncData(get);
    const localHash = hashData(local);
    const { doc: cloud, fileId } = await readCloud(drive, who.sub);
    let p = plan(s, who.sub, cloud, localHash, isPristine(local));
    if (p === 'ask-first' || p === 'ask-both') {
      if (!o.resolve) {
        saveSyncState({ ...s, fileId, error: undefined, ask: { why: p === 'ask-first' ? 'first' : 'both', cloud: describeData(cloud!.data), local: describeData(local), cloudAt: cloud!.savedAt } });
        return 'ask';
      }
      // The copy not kept goes to Drive as a replaced copy before anything is overwritten.
      if (o.resolve === 'cloud') { await saveReplaced(drive, local, 'phone'); p = 'adopt'; } else { await saveReplaced(drive, cloud!.data, 'drive'); p = 'push'; }
    }
    if (p === 'adopt') {
      // The phone's data changed while Drive was read (a fill, an edit): compare again later.
      if (hashData(syncData(get)) !== localHash) return 'retry';
      if (hashData(cloud!.data) !== localHash) {
        applySyncData(cloud!.data, get, (k, v) => ls.setItem(k, v), (k) => ls.removeItem(k));
        localChanged(); // new revision for the background job's copy
        try { window.dispatchEvent(new Event(PAPER_EVENT)); } catch { /* tests */ }
      }
      s = { ...s, owner: who.sub, baseStamp: cloud!.stamp, baseHash: hashData(syncData(get)), runner: cloud!.runner, fileId, at: Date.now(), error: undefined, ask: undefined };
      if (!o.claim || cloud!.runner === deviceId()) { saveSyncState(s); return hashData(cloud!.data) === localHash ? 'none' : 'downloaded'; }
      p = 'push';
    }
    if (p === 'none' && !(o.claim && cloud!.runner !== deviceId())) {
      saveSyncState({ ...s, runner: cloud!.runner, fileId, at: Date.now(), error: undefined, ask: undefined });
      return 'none';
    }
    // Upload what the phone has now.
    const data = syncData(get);
    const doc: CloudDoc = {
      app: 'Midas', kind: 'sync', version: 1, owner: who.sub, stamp: randomId(), savedAt: new Date().toISOString(),
      device: deviceId(), deviceName: d.deviceName, runner: o.claim || !cloud?.runner ? deviceId() : cloud.runner, data,
    };
    const text = JSON.stringify(doc);
    const id = fileId ?? s.fileId;
    let wrote = id;
    if (cloud && id) await drive.update(id, text); else wrote = await drive.create(FILE, text);
    saveSyncState({ ...s, owner: who.sub, baseStamp: doc.stamp, baseHash: hashData(data), runner: doc.runner, fileId: wrote, at: Date.now(), error: undefined, ask: undefined });
    return 'uploaded';
  } catch (e) {
    const err = e instanceof GoogleError ? e : new GoogleError('failed', e instanceof Error ? e.message : String(e));
    if (err.code === 'canceled' && !s.sub) return 'signed-out';
    saveSyncState({ ...loadSyncState(), error: err.message });
    throw err;
  }
}

/** Whether the phone has changes Drive does not have yet. */
export function hasLocalChanges(s: SyncState = loadSyncState(), get: Get = (k) => localStorage.getItem(k)): boolean {
  return !!s.sub && s.owner === s.sub && hashData(syncData(get)) !== s.baseHash;
}

/** Sign out. The phone keeps its data unless clear is set, and stops syncing it. */
export async function signOut(clear: boolean, deps: Deps = defaultDeps()): Promise<void> {
  const s = loadSyncState();
  const ls = localStorage;
  if (s.email) await deps.auth.revoke(s.email).catch(() => undefined);
  forgetToken();
  if (clear) {
    for (const k of SYNC_KEYS) if (k !== 'ta.settings') ls.removeItem(k);
    localChanged();
    try { window.dispatchEvent(new Event(PAPER_EVENT)); } catch { /* tests */ }
  }
  saveSyncState({});
}

export interface Replaced { id: string; savedAt: string; from: string; text: string }
/** Copies replaced by a sync choice, newest first, for restoring like a backup file. */
export async function listReplaced(deps: Deps = defaultDeps()): Promise<{ id: string; name: string; modifiedTime?: string }[]> {
  const s = loadSyncState();
  if (!s.sub) return [];
  const drive = driveFor(deps, s);
  return (await drive.list(REPLACED)).filter((f) => f.name.startsWith(REPLACED)).slice(0, 10);
}
export async function readReplaced(id: string, deps: Deps = defaultDeps()): Promise<string> {
  return driveFor(deps, loadSyncState()).read(id);
}
