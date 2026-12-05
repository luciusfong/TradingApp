import { localChanged } from './mirror';
import { newAccount, START_CASH, type Account } from './paper';
import { bondLabel, bondName, parseBond } from './treasury';
export interface Holding { symbol: string; name?: string; label?: string; q?: string; mult?: number; group?: string } // mult: dollars per point for one futures contract; group: suggestion category

// Futures and indexes: the data symbol, the label shown in the app, and the
// news search used for headlines (a ticker search finds nothing for these).
export const CATALOG: Record<string, Holding> = {
  'CL=F': { symbol: 'CL=F', mult: 1000, label: 'CLmain', name: 'Crude oil futures', q: '"crude oil" OR WTI OR OPEC when:3d' },
  'NQ=F': { symbol: 'NQ=F', mult: 20, label: 'NQmain', name: 'Nasdaq 100 futures', q: '"Nasdaq 100" OR "Nasdaq futures" OR "tech stocks" when:3d' },
  'UB=F': { symbol: 'UB=F', mult: 1000, label: 'UBmain', name: 'Ultra T-Bond futures', q: '"Treasury yields" OR "Treasury bonds" OR "30-year yield" when:3d' },
  'GC=F': { symbol: 'GC=F', mult: 100, label: 'GCmain', name: 'Gold futures', q: '"gold prices" OR "gold futures" OR bullion when:3d' },
  'DX-Y.NYB': { symbol: 'DX-Y.NYB', label: 'USDindex', name: 'US Dollar Index', q: '"dollar index" OR DXY OR "US dollar" when:3d' },
  'ES=F': { symbol: 'ES=F', mult: 50, label: 'ESmain', name: 'S&P 500 futures', q: '"S&P 500" OR "stock futures" when:3d' },
  'ZN=F': { symbol: 'ZN=F', mult: 1000, label: 'ZNmain', name: '10-year T-Note futures', q: '"10-year Treasury" OR "Treasury yields" when:3d' },
  'HG=F': { symbol: 'HG=F', mult: 25000, label: 'HGmain', name: 'Copper futures', q: '"copper prices" OR "copper futures" when:3d' },
};
const ALIAS: Record<string, string> = {
  CLMAIN: 'CL=F', NQMAIN: 'NQ=F', UBMAIN: 'UB=F', GCMAIN: 'GC=F', ESMAIN: 'ES=F', ZNMAIN: 'ZN=F', HGMAIN: 'HG=F',
  USDINDEX: 'DX-Y.NYB', DXY: 'DX-Y.NYB', USDX: 'DX-Y.NYB', DOLLARINDEX: 'DX-Y.NYB',
};
// Bond ETFs offered in the ticker suggestions, by what they hold. They trade like stocks;
// their monthly distributions are paid into the paper account as income.
const bond = (symbol: string, name: string, group: string): [string, Holding] => [symbol, { symbol, name, group: `Bonds · ${group}` }];
export const BOND_ETFS: Record<string, Holding> = Object.fromEntries([
  bond('SGOV', 'iShares 0-3 Month Treasury Bond ETF', 'T-bills'),
  bond('BIL', 'SPDR Bloomberg 1-3 Month T-Bill ETF', 'T-bills'),
  bond('SHY', 'iShares 1-3 Year Treasury Bond ETF', 'Short-term Treasuries'),
  bond('IEI', 'iShares 3-7 Year Treasury Bond ETF', 'Medium-term Treasuries'),
  bond('IEF', 'iShares 7-10 Year Treasury Bond ETF', 'Medium-term Treasuries'),
  bond('TLT', 'iShares 20+ Year Treasury Bond ETF', 'Long-term Treasuries'),
  bond('GOVT', 'iShares US Treasury Bond ETF', 'All Treasuries'),
  bond('TIP', 'iShares TIPS Bond ETF', 'Inflation-protected Treasuries'),
  bond('BND', 'Vanguard Total Bond Market ETF', 'All US bonds'),
  bond('AGG', 'iShares Core US Aggregate Bond ETF', 'All US bonds'),
  bond('LQD', 'iShares iBoxx $ Investment Grade Corporate Bond ETF', 'Corporate, investment grade'),
  bond('VCIT', 'Vanguard Intermediate-Term Corporate Bond ETF', 'Corporate, investment grade'),
  bond('HYG', 'iShares iBoxx $ High Yield Corporate Bond ETF', 'Corporate, high yield'),
  bond('JNK', 'SPDR Bloomberg High Yield Bond ETF', 'Corporate, high yield'),
  bond('MUB', 'iShares National Muni Bond ETF', 'Municipal'),
  bond('EMB', 'iShares J.P. Morgan USD Emerging Markets Bond ETF', 'Emerging markets'),
  bond('BNDX', 'Vanguard Total International Bond ETF', 'International'),
]);
export const MACRO_SET = ['NQ=F', 'ES=F', 'UB=F', 'ZN=F', 'DX-Y.NYB', 'GC=F', 'CL=F', 'HG=F'];
export const LARGE_CAPS = 'AAPL MSFT NVDA AMZN GOOGL META TSLA AVGO BRK-B JPM LLY V UNH XOM MA COST HD PG JNJ NFLX BAC CRM ORCL AMD KO PEP WMT DIS INTC BA'.split(' ');
// Futures, indexes and currencies have no company behind them.
export const isFuture = (symbol: string) => !!CATALOG[symbol] || /=F$|=X$|\.NYB$|^\^/.test(symbol);
export const labelOf = (h: Holding) => h.label ?? h.symbol;
function treasuryHolding(symbol: string): Holding | undefined {
  const b = parseBond(symbol);
  return b ? { symbol, label: bondLabel(b), name: bondName(b) } : undefined;
}
export const holdingFor = (symbol: string): Holding => CATALOG[symbol] ?? BOND_ETFS[symbol] ?? treasuryHolding(symbol) ?? { symbol };
export interface Settings {
  finnhubKey: string;
  hideLowValue: boolean;
  showInfo: boolean; // explanations of the screens and financial terms
  notify: boolean; // background alerts for new Screener matches
  ibkrUrl: string; // address of the IBKR Client Portal Gateway
  bgStrategies: boolean; // run paper strategies in the background
  currency: string; // also show prices in this currency; empty for off
  autoRoll: boolean; // roll paper futures into the next contract before expiry; off closes them instead
}
export const CURRENCIES: [string, string][] = [
  ['MYR', 'Malaysian ringgit'], ['SGD', 'Singapore dollar'], ['USD', 'US dollar'], ['EUR', 'Euro'], ['GBP', 'British pound'],
  ['JPY', 'Japanese yen'], ['AUD', 'Australian dollar'], ['CAD', 'Canadian dollar'], ['HKD', 'Hong Kong dollar'], ['CNY', 'Chinese yuan'],
  ['INR', 'Indian rupee'], ['IDR', 'Indonesian rupiah'], ['THB', 'Thai baht'], ['PHP', 'Philippine peso'], ['KRW', 'South Korean won'], ['CHF', 'Swiss franc'],
];

// The watchlist starts empty. Earlier versions pre-filled it with these.
const OLD_DEFAULTS = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'SPY', 'CL=F', 'NQ=F', 'UB=F', 'GC=F', 'DX-Y.NYB'];

export function read<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
export function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
}

export function loadWatchlist(): Holding[] {
  let list = read<Holding[]>('ta.watchlist', []);
  // One-time: clear a list that is still exactly the old pre-filled one. A list the user has edited is kept.
  if (!read<boolean>('ta.v3', false)) {
    const untouched = list.length > 0 && list.every((h) => OLD_DEFAULTS.includes(h.symbol)) && (list.length === 5 || list.length === OLD_DEFAULTS.length);
    if (untouched) { list = []; write('ta.watchlist', list); }
    write('ta.v3', true);
  }
  return list;
}
export const saveWatchlist = (w: Holding[]) => write('ta.watchlist', w);
export const loadSettings = () => ({ finnhubKey: '', hideLowValue: true, showInfo: false, notify: false, ibkrUrl: '', currency: '', bgStrategies: true, autoRoll: true, ...read<Partial<Settings>>('ta.settings', {}) });
export const saveSettings = (s: Settings) => write('ta.settings', s);

export function cleanSymbol(input: string): string {
  const s = input.trim().toUpperCase().replace(/[^A-Z0-9.\-^=]/g, '').slice(0, 12);
  return ALIAS[s] ?? s;
}

export function loadPaper(): Account {
  const account = { ...newAccount(), ...read<Partial<Account>>('ta.paper', {}) };
  if (account.start === 100_000) {
    account.cash += START_CASH - account.start;
    account.start = START_CASH;
    // Also covers restored backups and older background copies. Keep the revision so
    // a newer set of background trades can still be adopted and upgraded on read.
    write('ta.paper', account);
  }
  return account;
}
export const savePaper = (a: Account) => { write('ta.paper', a); localChanged(); };
