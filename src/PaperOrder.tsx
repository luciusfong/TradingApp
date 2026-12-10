import { useEffect, useState } from 'react';
import { errorText } from './lib/http';
import { contractLabel, parseContract } from './lib/futures';
import { orderSize, type OrderSizeMode, type PortfolioAtQuote } from './lib/orderSize';
import type { Account, Order } from './lib/paper';
import { contractForOrder, paperPrice } from './lib/paperUpkeep';
import { isBond } from './lib/treasury';
import { BOND_ETFS, CATALOG, LARGE_CAPS, cleanSymbol, holdingFor, isFuture, labelOf, type Holding } from './lib/store';
import { TickerInput } from './TickerInput';

const usd = (value: number, digits = 2) => value.toLocaleString('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: digits,
});

type Props = {
  list: Holding[];
  positions: Account['positions'];
  finnhubKey: string;
  portfolioAt: PortfolioAtQuote;
  onFill: (order: Order) => string;
};

const pct = (v: number) => `${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;

export function PaperOrder({ list, positions, finnhubKey, portfolioAt, onFill }: Props) {
  const [ticker, setTicker] = useState('');
  const [mode, setMode] = useState<OrderSizeMode>('quantity');
  const [input, setInput] = useState('');
  const [quote, setQuote] = useState<{ symbol: string; price?: number; error?: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const symbol = cleanSymbol(ticker);
  const holding = holdingFor(symbol);
  const future = positions[symbol]?.future ?? isFuture(symbol);
  const contractSize = positions[symbol]?.mult ?? holding.mult;
  const multiplier = contractSize ?? 1;
  const supported = !future || !!contractSize;
  const unit = future ? 'contract' : 'share';
  // Futures orders trade a dated contract: the one already held, or the current front month.
  const contract = future && supported ? contractForOrder(symbol, positions[symbol]) : undefined;
  const contractInfo = contract ? parseContract(contract) : null;
  const quoteKey = contract ?? symbol;
  const selectedQuote = quote?.symbol === quoteKey ? quote : null;
  const price = selectedQuote?.price;
  const equity = price ? portfolioAt(symbol, price).equity : 0;
  const size = price ? orderSize(mode, input, price, multiplier, equity) : null;
  const choices = [...new Set([...list.map(h => h.symbol), ...Object.keys(positions), ...LARGE_CAPS, ...Object.keys(BOND_ETFS), ...Object.keys(CATALOG)])]
    .filter(s => !isBond(s) && (!isFuture(s) || holdingFor(s).mult || positions[s]?.mult))
    .map(s => ({ ...holdingFor(s), ...list.find(h => h.symbol === s) }));

  useEffect(() => {
    if (!symbol || !supported) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const p = await paperPrice(symbol, contract ? { qty: 0, avgCost: 0, future: true, contract } : undefined, finnhubKey);
        if (!(p > 0) || !Number.isFinite(p)) throw new Error('No price available for this ticker.');
        if (active) setQuote({ symbol: quoteKey, price: p });
      } catch (e) {
        if (active) setQuote({ symbol: quoteKey, error: errorText(e) });
      }
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [symbol, quoteKey, contract, supported, finnhubKey, retry]);

  const place = async (side: Order['side']) => {
    if (busy || !size?.qty) return;
    setBusy(true);
    try {
      const fillPrice = await paperPrice(symbol, contract ? { qty: 0, avgCost: 0, future: true, contract } : undefined, finnhubKey);
      const atFill = portfolioAt(symbol, fillPrice);
      if (future && contract !== contractForOrder(symbol, atFill.position)) {
        throw new Error('The futures contract changed. Review the updated quote and try again.');
      }
      const finalSize = orderSize(mode, input, fillPrice, multiplier, atFill.equity);
      if (!finalSize) throw new Error('Could not size this order at the latest price.');
      setQuote({ symbol: quoteKey, price: fillPrice });
      if (!finalSize.qty) throw new Error(`At the latest price the amount buys less than one ${unit}.`);
      const verb = onFill({ symbol, side, qty: finalSize.qty, price: fillPrice, future, mult: multiplier, contract });
      const what = contractInfo ? `${contractInfo.code} ` : `${labelOf(holding)} `;
      setMessage(`${verb} ${finalSize.qty} ${what}${unit}${finalSize.qty === 1 ? '' : 's'} at ${usd(fillPrice, 6)}. Order value ${usd(finalSize.amount)}${mode === 'percent' && atFill.equity > 0 ? ` (${pct((finalSize.amount / atFill.equity) * 100)} of account value)` : ''}.`);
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
        <TickerInput value={ticker} choices={choices} onChange={value => { setTicker(value); setMessage(''); }} />
        <div className="order-size">
          <label>Size by
            <select value={mode} onChange={e => { const v = e.target.value; setMode(v === 'amount' || v === 'percent' ? v : 'quantity'); setInput(''); setMessage(''); }}>
              <option value="quantity">Quantity</option>
              <option value="amount">Amount (USD)</option>
              <option value="percent">% of portfolio</option>
            </select>
          </label>
          <label>{mode === 'amount' ? 'Amount (USD)' : mode === 'percent' ? '% of account value' : future ? 'Contracts' : 'Shares'}
            <input value={input} onChange={e => { setInput(e.target.value); setMessage(''); }} inputMode={mode === 'quantity' ? 'numeric' : 'decimal'} placeholder={mode === 'amount' ? '0.00' : mode === 'percent' ? '5' : '0'} />
          </label>
        </div>
        {mode === 'percent' && <div className="order-pcts" role="group" aria-label="Quick percentages">
          {[1, 2, 5, 10, 25].map(v => <button key={v} type="button" aria-pressed={input === String(v)} onClick={() => { setInput(String(v)); setMessage(''); }}>{v}%</button>)}
        </div>}
        {symbol && <div className="order-preview num" role="status">
          {!supported ? 'This instrument has no supported contract size.' : selectedQuote?.error ? <>
            {selectedQuote.error} <button className="link" onClick={() => { setQuote(null); setRetry(i => i + 1); }}>Retry quote</button>
          </> : price ? <>
            {contractInfo && <span>Contract {contractLabel(contractInfo)}</span>}
            <span>{usd(price, 6)} {future ? `× ${multiplier.toLocaleString('en-US')} per contract` : 'per share'}</span>
            {size && size.qty > 0 && <strong>{size.qty.toLocaleString('en-US')} {unit}{size.qty === 1 ? '' : 's'} · {usd(size.amount)} estimated value{equity > 0 ? ` · ${pct((size.amount / equity) * 100)} of account` : ''}</strong>}
            {size?.qty === 0 && <span>{mode === 'percent' ? `That percentage is less than one ${unit} (${usd(price * multiplier, 6)}, ${equity > 0 ? pct((price * multiplier / equity) * 100) : '—'} of account).` : `Enter at least ${usd(price * multiplier, 6)} for one ${unit}.`}</span>}
            {input && !size && <span>{mode === 'quantity' ? `Enter a positive whole number of ${unit}s.` : mode === 'percent' ? 'Enter a positive percentage.' : 'Enter a positive dollar amount.'}</span>}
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
