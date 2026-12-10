import { useEffect, useMemo, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { breakdown, type Account } from './lib/paper';
import { BOND_ETFS, cleanSymbol, holdingFor, isFuture, LARGE_CAPS, loadSettings } from './lib/store';
import { TickerInput } from './TickerInput';
import { isBond } from './lib/treasury';
import { isTrailing, loadLog, loadRules, rebalancePlan, saveRules, trailStop, type OrderRule, type OrderType, type Plan, type RebalanceRule, type Rule, type Target } from './lib/strategy';
import { checkStrategies, PAPER_EVENT } from './lib/strategyRun';
import { runsAutomation } from './lib/sync';

const fmt = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const when = (t: number) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const id = () => Math.random().toString(36).slice(2, 10);
const numOrNull = (s: string) => (s.trim() === '' ? null : Number(s));
const decimal = (s: string) => s.replace(/[^\d.]/g, '');

const TYPES: { type: OrderType; label: string }[] = [
  { type: 'limit', label: 'Limit' },
  { type: 'market', label: 'Market (stop)' },
  { type: 'trailLimit', label: 'Trailing limit' },
  { type: 'trailMarket', label: 'Trailing market' },
];
const typeLabel = (t: OrderType) => TYPES.find((x) => x.type === t)!.label;

export function Strategies({ acct, prices, finnhubKey, info }: { acct: Account; prices: Record<string, number>; finnhubKey: string; info: boolean }) {
  const [rules, setRules] = useState<Rule[]>(loadRules);
  const [log, setLog] = useState(loadLog);
  const [form, setForm] = useState<'' | 'order' | 'rebalance'>('');
  const [busy, setBusy] = useState('');
  const [notificationHint, setNotificationHint] = useState('');
  useEffect(() => {
    const reload = () => { setRules(loadRules()); setLog(loadLog()); };
    window.addEventListener(PAPER_EVENT, reload);
    return () => window.removeEventListener(PAPER_EVENT, reload);
  }, []);
  const save = (r: Rule[]) => { setRules(r); saveRules(r); };
  const saveRebalance = async (rule: RebalanceRule) => {
    save([rule, ...rules.filter((r) => r.kind !== 'rebalance')]);
    setForm('');
    setNotificationHint('');
    if (!rule.auto || !loadSettings().bgStrategies || Capacitor.getPlatform() !== 'android') return;
    try {
      const { display } = await LocalNotifications.requestPermissions();
      if (display === 'granted') return;
    } catch { /* The rule is saved even if the permission dialog is unavailable. */ }
    setNotificationHint('Allow Midas notifications in Android settings to receive background rebalance alerts.');
  };
  const held = Object.entries(acct.positions).filter(([s, p]) => p.qty > 0 && !p.future && !isBond(s)).map(([s]) => s);

  const runNow = async (ruleId?: string) => {
    setBusy(ruleId ?? 'all');
    await checkStrategies(finnhubKey, ruleId).catch(() => undefined);
    setRules(loadRules());
    setLog(loadLog());
    setBusy('');
  };

  return (
    <>
      <div className="section-h">
        <h2>Strategies</h2>
        {rules.some((r) => r.on) && <button onClick={() => runNow()}>{busy === 'all' ? 'Checking' : 'Check now'}</button>}
      </div>
      <div className="row2 pad">
        <button className="btn sell" aria-pressed={form === 'order'} onClick={() => setForm(form === 'order' ? '' : 'order')}>+ Order</button>
        <button className="btn sell" aria-pressed={form === 'rebalance'} onClick={() => setForm(form === 'rebalance' ? '' : 'rebalance')}>+ Rebalance</button>
      </div>
      {form === 'order' && <OrderForm held={held} acct={acct} prices={prices} info={info} onCancel={() => setForm('')} onSave={(r) => { save([...r, ...rules]); setForm(''); }} />}
      {form === 'rebalance' && <RebalanceForm acct={acct} prices={prices} onCancel={() => setForm('')} onSave={saveRebalance} />}
      {notificationHint && <p className="note" role="status">{notificationHint}</p>}
      {rules.some((r) => r.on) && !runsAutomation() && <p className="note">These run on your other phone signed in to Google, so nothing fills twice. Change that in Profile, Account.</p>}

      {rules.length === 0 && !form && <p className="note">No strategies yet. An order waits for a price: limit, stop, or a stop that trails the price. A rebalance keeps holdings within a band around their target shares of the account.</p>}
      {rules.length > 0 && (
        <ul className="ledger">
          {rules.map((r) => (
            <li key={r.id} className="trade rule">
              <span>
                {r.kind === 'order' ? <OrderText r={r} price={prices[r.symbol]} /> : <RebalanceText r={r} acct={acct} prices={prices} onBand={(drift) => save(rules.map((x) => (x.id === r.id ? { ...x, drift } : x)))} />}
                <br />
                <span className={r.on ? 'pos' : 'flat'}>{r.on ? 'Active' : r.kind === 'order' ? 'Filled, cancelled or paused' : 'Paused'}</span>
                {r.kind === 'rebalance' && r.last && <span className="flat"> · last rebalanced {when(r.last)}</span>}
              </span>
              <span className="acts">
                {r.kind === 'rebalance' && r.on && <button className="link" disabled={busy !== ''} onClick={() => runNow(r.id)}>{busy === r.id ? 'Working' : 'Rebalance now'}</button>}
                <button className="link" onClick={() => save(rules.map((x) => (x.id === r.id ? resume(x) : x)))}>{r.on ? 'Pause' : 'Resume'}</button>
                <button className="link danger" onClick={() => save(rules.filter((x) => x.id !== r.id))}>Delete</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {log.length > 0 && (
        <>
          <div className="section-h"><h2>Strategy activity</h2></div>
          <ul className="ledger">
            {log.slice(0, 8).map((f, i) => (
              <li key={`${f.time}-${i}`} className="trade num"><span className={f.ok ? '' : 'neg'}>{f.text}</span><span className="flat">{when(f.time)}{f.bg ? ' · background' : ''}</span></li>
            ))}
          </ul>
        </>
      )}
      {info && (
        <div className="fine pad">
          <p><b>Limit</b> buys at or below your price, or sells at or above it. <b>Market (stop)</b> waits for a trigger price, then fills at the quote: a sell stop below the price (stop loss), a buy stop above it (breakout).
            <b> Trailing market</b> moves its stop with the best price since you set it (the high for a sell, the low for a buy), a set dollar or percent distance away, and fills at the quote when the price comes back to the stop.
            <b> Trailing limit</b> does the same, but when the stop is hit it sets a limit a few dollars beyond it and fills only at that limit or better, so a sudden gap can leave it unfilled.
            A rebalance trades back to the targets when any holding strays outside its band; drag the band to change how far.</p>
          <p>Strategies act on the paper account only. They are checked every minute while the app is open and, if background strategies are on
            in Profile, about once an hour while it is closed (Android may delay that by hours when the phone is idle), so a trailing stop only
            sees the prices at those checks. Each fills at the quote at that moment, which can be well past your price. For real money, place the
            order with your broker: the broker watches every tick even when your phone is off.</p>
        </div>
      )}
    </>
  );
}

// Stocks and bond ETFs to suggest: holdings first, then bond ETFs, then large caps.
const stockChoices = (held: string[]) => [...new Set([...held, ...Object.keys(BOND_ETFS), ...LARGE_CAPS])].map(holdingFor);

// A trailing rule that is resumed starts trailing afresh from the next price.
const resume = (x: Rule): Rule => (x.kind === 'order' && !x.on && isTrailing(x.type) ? { ...x, on: true, peak: undefined, limit: undefined } : { ...x, on: !x.on });

function OrderText({ r, price }: { r: OrderRule; price?: number }) {
  const sell = r.side === 'sell';
  const size = r.qty === null ? 'whole position' : `${r.qty} shares`;
  let detail = '';
  if (r.type === 'limit') detail = `limit ${fmt(r.price!)} (${sell ? 'at or above' : 'at or below'})`;
  else if (r.type === 'market') detail = `stop ${fmt(r.price!)} (${sell ? 'when it falls to' : 'when it rises to'}), then at market`;
  else {
    const dist = r.trailPct ? `${r.trail}%` : `$${fmt(r.trail ?? 0)}`;
    detail = `trail ${dist}${r.type === 'trailLimit' ? `, limit $${fmt(r.offset ?? 0)} beyond the stop` : ''}`;
    if (r.limit !== undefined) detail += ` · triggered, waiting for ${fmt(r.limit)} or better`;
    else if (r.peak !== undefined) detail += ` · stop now ${fmt(trailStop(r, r.peak))} (${sell ? 'high' : 'low'} ${fmt(r.peak)})`;
    else if (price) detail += ` · stop would start at ${fmt(trailStop(r, price))}`;
  }
  return <><b className={sell ? 'neg' : 'pos'}>{sell ? 'Sell' : 'Buy'}</b> <b>{r.symbol}</b> · {typeLabel(r.type)}: {detail}; {size}{r.group ? ' · one cancels other' : ''}</>;
}

function OrderForm({ held, acct, prices, info, onSave, onCancel }: {
  held: string[]; acct: Account; prices: Record<string, number>; info: boolean; onSave: (r: OrderRule[]) => void; onCancel: () => void;
}) {
  const [side, setSide] = useState<'buy' | 'sell'>(held.length ? 'sell' : 'buy');
  const [type, setType] = useState<OrderType>('limit');
  const [symbol, setSymbol] = useState(held[0] ?? '');
  const [price, setPrice] = useState('');
  const [trail, setTrail] = useState('');
  const [trailPct, setTrailPct] = useState(true);
  const [offset, setOffset] = useState('');
  const [stop, setStop] = useState(''); // sell limit: optional stop that cancels it
  const [qty, setQty] = useState('');
  const [err, setErr] = useState('');
  const sell = side === 'sell';
  const sym = cleanSymbol(symbol);
  const now = prices[sym];
  const trailing = isTrailing(type);

  const submit = () => {
    const p = numOrNull(price);
    const t = numOrNull(trail);
    const off = numOrNull(offset);
    const sl = sell && type === 'limit' ? numOrNull(stop) : null;
    const q = numOrNull(qty);
    if (!sym) return setErr(sell ? 'Choose a holding.' : 'Enter a ticker.');
    if (isFuture(sym)) return setErr('Strategy orders cover stocks and ETFs.');
    if (!trailing && !(p !== null && p > 0)) return setErr(type === 'limit' ? 'Enter a limit price above zero.' : 'Enter a trigger price above zero.');
    if (trailing && !(t !== null && t > 0)) return setErr('Enter how far the stop trails, above zero.');
    if (trailing && trailPct && t! >= 100) return setErr('A trailing percentage must be below 100.');
    if (type === 'trailLimit' && !(off !== null && off >= 0)) return setErr('Enter the limit offset in dollars (0 or more).');
    if (sl !== null && !(sl > 0 && sl < p!)) return setErr('The stop loss must be above zero and below the limit.');
    if (q !== null && !(Number.isInteger(q) && q > 0)) return setErr('Shares must be a whole number.');
    if (!sell && q === null) return setErr('Enter how many shares to buy.');
    if (now && !trailing) {
      // Catch orders that would fill on the next check by mistake.
      const fillsNow = type === 'limit' ? (sell ? now >= p! : now <= p!) : (sell ? now <= p! : now >= p!);
      if (fillsNow && !err.startsWith('Fills')) return setErr(`Fills straight away: ${sym} is at ${fmt(now)}. Tap Save again to keep it.`);
    }
    const group = sl !== null ? id() : undefined;
    const base: OrderRule = {
      id: id(), kind: 'order', symbol: sym, side, type, qty: q, price: trailing ? null : p,
      trail: trailing ? t : null, trailPct, offset: type === 'trailLimit' ? off : null,
      ...(group ? { group } : {}), on: true, created: Date.now(),
    };
    onSave(sl !== null ? [base, { ...base, id: id(), type: 'market', price: sl }] : [base]);
  };
  const reset = () => setErr('');

  return (
    <div className="wform card">
      <div className="seg" role="group" aria-label="Side">
        <button aria-pressed={side === 'buy'} onClick={() => { setSide('buy'); setSymbol(''); reset(); }}>Buy</button>
        <button aria-pressed={side === 'sell'} onClick={() => { setSide('sell'); setSymbol(held[0] ?? ''); reset(); }}>Sell</button>
      </div>
      {sell && held.length ? (
        <label>Holding
          <select value={symbol} onChange={(e) => { setSymbol(e.target.value); reset(); }}>{held.map((s) => <option key={s} value={s}>{s}, {acct.positions[s].qty} shares, avg {fmt(acct.positions[s].avgCost)}</option>)}</select>
        </label>
      ) : <TickerInput label={sell ? 'Ticker you will buy' : 'Ticker'} value={symbol} choices={stockChoices(held)} onChange={(v) => { setSymbol(v); reset(); }} />}
      {now ? <span className="flat num">{sym} now {fmt(now)}</span> : null}
      <div className="chips" role="group" aria-label="Order type">
        {TYPES.map((x) => <button key={x.type} aria-pressed={type === x.type} onClick={() => { setType(x.type); reset(); }}>{x.label}</button>)}
      </div>
      {info && <span className="flat">{typeHelp(type, sell)}</span>}
      {type === 'limit' && <label>{sell ? 'Sell at or above' : 'Buy at or below'}<input value={price} onChange={(e) => { setPrice(decimal(e.target.value)); reset(); }} inputMode="decimal" placeholder="Limit price" /></label>}
      {type === 'market' && <label>{sell ? 'Sell at market when the price falls to' : 'Buy at market when the price rises to'}<input value={price} onChange={(e) => { setPrice(decimal(e.target.value)); reset(); }} inputMode="decimal" placeholder="Trigger price" /></label>}
      {trailing && (
        <label>Trail the {sell ? 'high' : 'low'} by
          <span className="inline">
            <input value={trail} onChange={(e) => { setTrail(decimal(e.target.value)); reset(); }} inputMode="decimal" placeholder={trailPct ? '5' : '10.00'} />
            <span className="seg small" role="group" aria-label="Trail unit">
              <button aria-pressed={trailPct} onClick={() => setTrailPct(true)}>%</button>
              <button aria-pressed={!trailPct} onClick={() => setTrailPct(false)}>$</button>
            </span>
          </span>
        </label>
      )}
      {type === 'trailLimit' && <label>Limit, in dollars {sell ? 'below' : 'above'} the stop<input value={offset} onChange={(e) => { setOffset(decimal(e.target.value)); reset(); }} inputMode="decimal" placeholder="0.50" /></label>}
      {trailing && now && Number(trail) > 0 && (
        <span className="flat num">Stop would start at {fmt(trailStop({ side, trail: Number(trail), trailPct }, now))}{type === 'trailLimit' && offset ? `, limit ${fmt(trailStop({ side, trail: Number(trail), trailPct }, now) + (sell ? -1 : 1) * Number(offset))}` : ''}</span>
      )}
      {sell && type === 'limit' && <label>Stop loss, optional (one cancels the other)<input value={stop} onChange={(e) => { setStop(decimal(e.target.value)); reset(); }} inputMode="decimal" placeholder="Sell at market if it falls to" /></label>}
      <label>Shares<input value={qty} onChange={(e) => { setQty(e.target.value.replace(/\D/g, '')); reset(); }} inputMode="numeric" placeholder={sell ? 'Blank = whole position' : 'Shares to buy'} /></label>
      {err && <div className={err.startsWith('Fills') ? 'help warn flush' : 'err flush'}>{err}</div>}
      <div className="row2"><button className="btn" onClick={submit}>Save order</button><button className="btn quiet" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

function typeHelp(t: OrderType, sell: boolean) {
  if (t === 'limit') return sell ? 'Sells once the price is at or above your limit.' : 'Buys once the price is at or below your limit.';
  if (t === 'market') return sell ? 'A stop loss: once the price falls to the trigger, sells at the quote.' : 'A buy stop: once the price rises to the trigger, buys at the quote.';
  if (t === 'trailMarket') return sell ? 'The stop follows the highest price below it and sells at the quote when the price drops back to it.' : 'The stop follows the lowest price above it and buys at the quote when the price climbs back to it.';
  return sell ? 'As trailing market, but when the stop is hit it only sells at the limit or better.' : 'As trailing market, but when the stop is hit it only buys at the limit or better.';
}

// ---------- Rebalance band ----------

/** Each target with its band and where the holding is now. Dots outside the band are what a rebalance would trade. */
function BandChart({ targets, band, plan }: { targets: Target[]; band: number; plan: Plan }) {
  const top = Math.min(100, Math.max(10, ...targets.map((t) => t.weight + band), ...plan.rows.map((r) => r.now)) * 1.15);
  const at = (v: number) => `${Math.max(0, Math.min(100, (v / top) * 100))}%`;
  return (
    <div className="bands">
      {targets.map((t) => {
        const row = plan.rows.find((r) => r.symbol === t.symbol);
        const out = row && !plan.missing.includes(t.symbol) && Math.abs(row.now - t.weight) > band;
        return (
          <div key={t.symbol} className="band-row num">
            <span className="band-sym">{t.symbol}</span>
            <span className="band-track" aria-label={`${t.symbol}: target ${t.weight}%, band ${Math.max(0, t.weight - band).toFixed(1)} to ${(t.weight + band).toFixed(1)}%, now ${row ? row.now.toFixed(1) : '?'}%`}>
              <i className="band-zone" style={{ left: at(t.weight - band), width: `calc(${at(t.weight + band)} - ${at(t.weight - band)})` }} />
              <i className="band-target" style={{ left: at(t.weight) }} />
              {row && !plan.missing.includes(t.symbol) && <i className={`band-now${out ? ' out' : ''}`} style={{ left: at(row.now) }} />}
            </span>
            <span className={`band-val${out ? ' neg' : ''}`}>{row && !plan.missing.includes(t.symbol) ? `${row.now.toFixed(1)}%` : '—'}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Drag to set the band. Saves when the drag ends, not on every step. */
function BandSlider({ value, onCommit, onLive }: { value: number; onCommit: (v: number) => void; onLive?: (v: number) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => { if (v !== value) onCommit(v); };
  return (
    <label className="band-slider">
      <span>Band ± <b className="num">{v} points</b></span>
      <input type="range" min={0.5} max={25} step={0.5} value={v}
        onChange={(e) => { const n = Number(e.target.value); setV(n); onLive?.(n); }}
        onPointerUp={commit} onKeyUp={commit} onTouchEnd={commit} onBlur={commit} />
    </label>
  );
}

function RebalanceText({ r, acct, prices, onBand }: { r: RebalanceRule; acct: Account; prices: Record<string, number>; onBand: (v: number) => void }) {
  const plan = useMemo(() => rebalancePlan(acct, r.targets, prices), [acct, r.targets, prices]);
  const [band, setBand] = useState(r.drift);
  useEffect(() => setBand(r.drift), [r.drift]);
  return (
    <>
      <b>Rebalance</b>: {r.targets.map((t) => `${t.symbol} ${t.weight}%`).join(', ')}
      {r.auto ? `; automatic outside the band` : '; manual'}
      {!plan.missing.length && <span className={plan.drift > band ? 'neg' : 'flat'}> · largest drift {plan.drift.toFixed(1)} points</span>}
      <BandChart targets={r.targets} band={band} plan={plan} />
      <BandSlider value={r.drift} onLive={setBand} onCommit={onBand} />
    </>
  );
}

function RebalanceForm({ acct, prices, onSave, onCancel }: { acct: Account; prices: Record<string, number>; onSave: (r: RebalanceRule) => void; onCancel: () => void }) {
  // Starts from the current holdings and their weights.
  const start = breakdown(acct, prices).rows.filter((r) => !r.future && !r.short && !isBond(r.symbol)).map((r) => ({ symbol: r.symbol, weight: String(Math.round(r.weight)) }));
  const [rows, setRows] = useState(start.length ? start : [{ symbol: '', weight: '' }]);
  const [band, setBand] = useState(5);
  const [auto, setAuto] = useState(true);
  const [err, setErr] = useState('');
  const total = rows.reduce((s, r) => s + (Number(r.weight) || 0), 0);
  const set = (i: number, k: 'symbol' | 'weight', v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const targets = rows.filter((r) => r.symbol.trim()).map((r) => ({ symbol: cleanSymbol(r.symbol), weight: Number(r.weight) || 0 }));
  const plan = useMemo(() => rebalancePlan(acct, targets, prices), [acct, prices, JSON.stringify(targets)]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = () => {
    if (!targets.length) return setErr('Add at least one holding.');
    if (targets.some((t) => !t.symbol || !(t.weight > 0))) return setErr('Each line needs a ticker and a weight above 0.');
    if (targets.some((t) => isFuture(t.symbol))) return setErr('Rebalancing covers stocks and ETFs, not futures.');
    if (new Set(targets.map((t) => t.symbol)).size !== targets.length) return setErr('Each ticker can appear once.');
    if (targets.reduce((s, t) => s + t.weight, 0) > 100) return setErr('Weights add up to more than 100%.');
    onSave({ id: id(), kind: 'rebalance', targets, drift: band, auto, on: true, created: Date.now() });
  };
  return (
    <div className="wform card">
      <span className="flat">Drag each target share of the account, then the band around it. What is not allocated stays in cash. Holdings not listed are left alone.</span>
      {rows.map((r, i) => (
        <div key={i} className="weight-row">
          <input value={r.symbol} onChange={(e) => set(i, 'symbol', e.target.value)} placeholder="Ticker" autoCapitalize="characters" aria-label="Ticker" />
          <input type="range" min={0} max={100} step={1} value={Number(r.weight) || 0} onChange={(e) => set(i, 'weight', e.target.value)} aria-label={`Target weight for ${r.symbol || 'this holding'}`} />
          <input className="num" value={r.weight} onChange={(e) => set(i, 'weight', decimal(e.target.value))} inputMode="decimal" placeholder="%" aria-label="Weight in percent" />
          <button className="link danger" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove">✕</button>
        </div>
      ))}
      <button className="link" onClick={() => setRows([...rows, { symbol: '', weight: '' }])}>+ Add holding</button>
      <span className={total > 100 ? 'neg' : 'flat'}>Allocated {total.toFixed(0)}%, cash {Math.max(0, 100 - total).toFixed(0)}%</span>
      <BandSlider value={band} onLive={setBand} onCommit={setBand} />
      {targets.some((t) => t.weight > 0) && <BandChart targets={targets.filter((t) => t.weight > 0)} band={band} plan={plan} />}
      <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Automatic when a holding leaves its band (otherwise only when you tap Rebalance now)</label>
      {err && <div className="err flush">{err}</div>}
      <div className="row2"><button className="btn" onClick={submit}>Save strategy</button><button className="btn quiet" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}
