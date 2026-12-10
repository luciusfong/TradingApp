import { useEffect, useState } from 'react';
import { errorText } from './lib/http';
import type { Account, Order } from './lib/paper';
import { orderSize, type PortfolioAtQuote } from './lib/orderSize';
import { bondLabel, bondPrice, FACE_STEP, isBond, loadCurve, newIssue, parseBond, priceBond, TERMS, type Curve } from './lib/treasury';

const usd = (v: number) => v.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const per100 = (p: number) => (p * 100).toFixed(3);
const CURVE_NAMES: Record<number, string> = { 0.25: '3m', 5: '5y', 10: '10y', 30: '30y' };

/** Buy a newly issued Treasury note or bond, or sell one held. Priced from the yield curve; see treasury.ts. */
export function TreasuryOrder({ positions, portfolioAt, info, onFill }: {
  positions: Account['positions']; portfolioAt: PortfolioAtQuote; info: boolean; onFill: (order: Order) => string;
}) {
  const [curve, setCurve] = useState<Curve | null>(null);
  const [curveErr, setCurveErr] = useState('');
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [term, setTerm] = useState(10);
  const [mode, setMode] = useState<'face' | 'percent'>('face');
  const [input, setInput] = useState('');
  const [sellSym, setSellSym] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const held = Object.entries(positions).filter(([s, p]) => isBond(s) && p.qty > 0).map(([s]) => s);

  useEffect(() => {
    loadCurve().then(setCurve).catch((e) => setCurveErr(errorText(e)));
  }, []);
  useEffect(() => { if (!held.includes(sellSym)) setSellSym(held[0] ?? ''); }, [held.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  const now = Date.now();
  const bond = side === 'buy' ? (curve ? newIssue(term, curve, now) : null) : parseBond(sellSym);
  const quote = bond && curve ? priceBond(bond, curve, now) : null;
  function faceAt(price: number, equity: number, heldFace: number) {
    const inputFace = Number(input.replace(/,/g, ''));
    const lots = mode === 'percent' ? orderSize('percent', input, price, FACE_STEP, equity)?.qty ?? 0
      : Number.isFinite(inputFace) && inputFace > 0 ? Math.floor(inputFace / FACE_STEP) : 0;
    const face = lots * FACE_STEP;
    return side === 'sell' ? Math.min(face, Math.max(0, heldFace)) : face;
  }
  const equity = bond && quote ? portfolioAt(bond.symbol, quote.dirty).equity : 0;
  const face = bond && quote ? faceAt(quote.dirty, equity, positions[bond.symbol]?.qty ?? 0) : 0;

  const place = async () => {
    if (!bond || !face || busy) return;
    setBusy(true);
    try {
      const price = await bondPrice(bond.symbol);
      const atFill = portfolioAt(bond.symbol, price);
      const finalFace = faceAt(price, atFill.equity, atFill.position?.qty ?? 0);
      if (!finalFace) throw new Error('The current portfolio and price allow less than $1,000 of face value.');
      const verb = onFill({ symbol: bond.symbol, side, qty: finalFace, price });
      setMsg(`${verb === 'Bought' ? 'Bought' : 'Sold'} $${finalFace.toLocaleString('en-US')} face of ${bondLabel(bond)} at ${per100(price)} per 100. ${side === 'buy' ? 'Paid' : 'Received'} ${usd(finalFace * price)}.`);
      setInput('');
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="section-h"><h2>Treasury bonds</h2><span className="hint">Priced from the yield curve</span></div>
      <fieldset className="order" disabled={busy} aria-label="Treasury order">
        {curve && <div className="curve num">{curve.map(([y, v]) => <span key={y}>{CURVE_NAMES[y]} <b>{v.toFixed(2)}%</b></span>)}</div>}
        {curveErr && <p className="order-feedback">{curveErr} <button className="link" onClick={() => { setCurveErr(''); loadCurve().then(setCurve).catch((e) => setCurveErr(errorText(e))); }}>Retry</button></p>}
        {held.length > 0 && (
          <div className="order-pcts" role="group" aria-label="Buy or sell">
            <button type="button" aria-pressed={side === 'buy'} onClick={() => { setSide('buy'); setMsg(''); }}>Buy new issue</button>
            <button type="button" aria-pressed={side === 'sell'} onClick={() => { setSide('sell'); setMsg(''); }}>Sell held</button>
          </div>
        )}
        {side === 'buy' ? (
          <label>Term
            <span className="order-pcts" role="group" aria-label="Term">
              {TERMS.map((t) => <button key={t} type="button" aria-pressed={term === t} onClick={() => { setTerm(t); setMsg(''); }}>{t}y</button>)}
            </span>
          </label>
        ) : (
          <label>Bond
            <select value={sellSym} onChange={(e) => { setSellSym(e.target.value); setMsg(''); }}>
              {held.map((s) => <option key={s} value={s}>{bondLabel(parseBond(s)!)}, ${positions[s].qty.toLocaleString('en-US')} face</option>)}
            </select>
          </label>
        )}
        <div className="order-size">
          <label>Size by
            <select value={mode} onChange={(e) => { setMode(e.target.value === 'percent' ? 'percent' : 'face'); setInput(''); setMsg(''); }}>
              <option value="face">Face value (USD)</option>
              <option value="percent">% of portfolio</option>
            </select>
          </label>
          <label>{mode === 'face' ? 'Face value' : '% of account value'}
            <input value={input} onChange={(e) => { setInput(e.target.value); setMsg(''); }} inputMode="decimal" placeholder={mode === 'face' ? '10000' : '5'} />
          </label>
        </div>
        {bond && quote && (
          <div className="order-preview num" role="status">
            <span><b>{bondLabel(bond)}</b>, {quote.ytm.toFixed(2)}% yield</span>
            <span>Price {per100(quote.clean)} per 100{quote.dirty - quote.clean > 0.000005 ? ` plus ${per100(quote.dirty - quote.clean)} accrued interest` : ''}</span>
            {face > 0
              ? <strong>${face.toLocaleString('en-US')} face · {usd(face * quote.dirty)}{equity > 0 ? ` · ${((face * quote.dirty / equity) * 100).toFixed(2)}% of account` : ''} · coupons {usd(face * bond.coupon / 100)} a year</strong>
              : input && <span>Enter at least $1,000 of face value{mode === 'percent' ? ` (about ${usd(quote.dirty * FACE_STEP)})` : ''}.</span>}
          </div>
        )}
        <div className="order-actions">
          <button className={side === 'buy' ? 'btn' : 'btn sell'} disabled={!face || busy || !quote} onClick={place}>{side === 'buy' ? 'Buy' : 'Sell'}</button>
        </div>
        {msg && <p className="order-feedback" role="status">{msg}</p>}
        {info && <p className="fine">Treasuries are bought in $1,000s of face value. A new issue is the latest one for its term: dated the most recent 15th and maturing that many years later, with its coupon set like an auction's: today's yield for that term rounded down to the nearest 1/8%. Prices are estimates from four yield indices (13-week, 5, 10 and 30-year): yields in between are read off a straight line, and there is no bid/ask spread. Coupons are paid into cash every six months and the face value at maturity; the price you pay includes the interest accrued since the last coupon, as it does at a broker.</p>}
      </fieldset>
    </>
  );
}
