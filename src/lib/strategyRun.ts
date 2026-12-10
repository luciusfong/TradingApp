// Runs the paper strategies against fresh quotes and saves the result.
// Called when the app opens, every minute while it is open, and on demand.
import { syncWidgetPaper } from './native';
import { paperUpkeep, priceSymbols } from './paperUpkeep';
import { loadPaper, savePaper } from './store';
import { loadLog, loadRules, ruleSymbols, runRules, saveLog, saveRules } from './strategy';
import { runsAutomation } from './sync';

export { PAPER_EVENT } from './mirror';
import { adoptBackground, PAPER_EVENT } from './mirror';
let running = false;

export async function checkStrategies(finnhubKey: string, manual?: string): Promise<{ text: string }[]> {
  if (running) return [];
  running = true;
  try {
    // First take over anything the background job did while the app was closed.
    const bg = (await adoptBackground()).map((f) => ({ text: `While the app was closed: ${f.text}` }));
    // With Google sync, one phone per account (the strategy phone) changes the account on its
    // own, so two phones never fill the same order or roll the same future. Elsewhere only a
    // tapped "Rebalance now" runs, and only that rule.
    const auto = runsAutomation();
    if (!auto && !manual) return bg;
    // Futures rolls, dividends and interest.
    const kept = auto ? await paperUpkeep(finnhubKey).catch(() => []) : [];
    const before = [...bg, ...kept];
    const all = loadRules();
    const rules = auto ? all : all.filter((r) => r.id === manual);
    const symbols = ruleSymbols(rules);
    if (!symbols.length) return before;
    // Held positions are priced as held (futures by their dated contract); other holdings
    // are priced too, so margin checks see the whole account.
    const acct = loadPaper();
    const want = [...new Set([...symbols, ...Object.keys(acct.positions)])];
    const prices = await priceSymbols(acct, want, finnhubKey);
    // A fill, settings edit or account sync can land while network requests are in flight.
    if (JSON.stringify(loadPaper()) !== JSON.stringify(acct) || JSON.stringify(loadRules()) !== JSON.stringify(all)) return before;

    const out = runRules(acct, rules, prices, Date.now(), manual);
    if (!out.changed && !out.fired.length) return before;
    // Trailing highs and lows are saved even when nothing filled.
    saveRules(auto ? out.rules : all.map((r) => out.rules.find((x) => x.id === r.id) ?? r));
    if (!out.fired.length) { window.dispatchEvent(new Event(PAPER_EVENT)); return before; }
    savePaper(out.account);
    syncWidgetPaper(out.account);
    saveLog([...out.fired, ...loadLog()]);
    window.dispatchEvent(new Event(PAPER_EVENT));
    return [...before, ...out.fired];
  } finally {
    running = false;
  }
}
