import { useEffect, useState } from 'react';
import { errorText } from './lib/http';
import { getQuote } from './lib/market';
import { orderSize, type OrderSizeMode } from './lib/orderSize';
import type { Account, Order } from './lib/paper';
import { CATALOG, LARGE_CAPS, cleanSymbol, holdingFor, isFuture, labelOf, type Holding } from './lib/store';

const usd = (value: number, digits = 2) => value.toLocaleString('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: digits,
});

type Props = {
  list: Holding[];
  positions: Account['positions'];
  finnhubKey: string;
  onFill: (order: Order) => string;
};

export function PaperOrder({ list, positions, finnhubKey, onFill }: Props) {
  const [selection, setSelection] = useState('');
  const [custom, setCustom] = useState('');
  const [mode, setMode] = useState<OrderSizeMode>('quantity');
  const [input, setInput] = useState('');
  const [quote, setQuote] = useState<{ symbol: string; price?: number; error?: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const symbol = selection === 'custom' ? cleanSymbol(custom) : selection;
  const holding = holdingFor(symbol);
  const future = positions[symbol]?.future ?? isFuture(symbol);
  const contractSize = positions[symbol]?.mult ?? holding.mult;
  const multiplier = contractSize ?? 1;
  const supported = !future || !!contractSize;
  const unit = future ? 'contract' : 'share';
  const selectedQuote = quote?.symbol === symbol ? quote : null;
  const price = selectedQuote?.price;
  const size = price ? orderSize(mode, input, price, multiplier) : null;
  const symbols = [...new Set([...list.map(h => h.symbol), ...Object.keys(positions), ...LARGE_CAPS, ...Object.keys(CATALOG)])]
    .filter(s => !isFuture(s) || holdingFor(s).mult || positions[s]?.mult);

  useEffect(() => {
    if (!symbol || !supported) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const q = await getQuote(symbol, finnhubKey);
        if (!(q.price > 0) || !Number.isFinite(q.price)) throw new Error('No price available for this ticker.');
        if (active) setQuote({ symbol, price: q.price });
      } catch (e) {
        if (active) setQuote({ symbol, error: errorText(e) });
      }
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [symbol, supported, finnhubKey, retry]);

  const place = async (side: Order['side']) => {
    if (busy || !size?.qty) return;
    setBusy(true);
    try {
      const fill = await getQuote(symbol, finnhubKey);
      const finalSize = orderSize(mode, input, fill.price, multiplier);
      if (!finalSize) throw new Error('Could not size this order at the latest price.');
      setQuote({ symbol, price: fill.price });
      if (!finalSize.qty) throw new Error(`At the latest price the amount buys less than one ${unit}.`);
      const verb = onFill({ symbol, side, qty: finalSize.qty, price: fill.price, future, mult: multiplier });
      setMessage(`${verb} ${finalSize.qty} ${labelOf(holding)} ${unit}${finalSize.qty === 1 ? '' : 's'} at ${usd(fill.price, 6)}. Order value ${usd(finalSize.amount)}.`);
      setInput('');
    } catch (e) {
      setMessage(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="section-h"><h2>Paper order</h2><span className="hint">Fills at the latest quote</span></div>
      <fieldset className="order" disabled={busy} aria-label="Paper order">
        <label>Ticker
          <select value={selection} onChange={e => { setSelection(e.target.value); setMessage(''); }}>
            <option value="">Select ticker</option>
            {symbols.map(s => {
              const h = list.find(item => item.symbol === s) ?? holdingFor(s);
              return <option key={s} value={s}>{labelOf(h)}{h.name ? ` · ${h.name}` : ''}</option>;
            })}
            <option value="custom">Enter another ticker…</option>
          </select>
        </label>
        {selection === 'custom' && <input aria-label="Custom ticker" placeholder="Ticker symbol" value={custom} onChange={e => { setCustom(e.target.value); setMessage(''); }} autoCapitalize="characters" autoCorrect="off" spellCheck={false} />}
        <div className="order-size">
          <label>Size by
            <select value={mode} onChange={e => { setMode(e.target.value === 'amount' ? 'amount' : 'quantity'); setInput(''); setMessage(''); }}>
              <option value="quantity">Quantity</option>
              <option value="amount">Amount (USD)</option>
            </select>
          </label>
          <label>{mode === 'amount' ? 'Amount (USD)' : future ? 'Contracts' : 'Shares'}
            <input value={input} onChange={e => { setInput(e.target.value); setMessage(''); }} inputMode={mode === 'amount' ? 'decimal' : 'numeric'} placeholder={mode === 'amount' ? '0.00' : '0'} />
          </label>
        </div>
        {symbol && <div className="order-preview num" role="status">
          {!supported ? 'This instrument has no supported contract size.' : selectedQuote?.error ? <>
            {selectedQuote.error} <button className="link" onClick={() => { setQuote(null); setRetry(i => i + 1); }}>Retry quote</button>
          </> : price ? <>
            <span>{usd(price, 6)} {future ? `× ${multiplier.toLocaleString('en-US')} per contract` : 'per share'}</span>
            {size && size.qty > 0 && <strong>{size.qty.toLocaleString('en-US')} {unit}{size.qty === 1 ? '' : 's'} · {usd(size.amount)} estimated value</strong>}
            {size?.qty === 0 && <span>Enter at least {usd(price * multiplier, 6)} for one {unit}.</span>}
            {input && !size && <span>{mode === 'quantity' ? `Enter a positive whole number of ${unit}s.` : 'Enter a positive dollar amount.'}</span>}
          </> : 'Getting quote…'}
        </div>}
        <div className="order-actions">
          <button className="btn" disabled={!size?.qty || busy} onClick={() => place('buy')}>Buy</button>
          <button className="btn sell" disabled={!size?.qty || busy} onClick={() => place('sell')}>Sell</button>
        </div>
        {message && <p className="order-feedback" role="status">{message}</p>}
      </fieldset>
    </>
  );
}
