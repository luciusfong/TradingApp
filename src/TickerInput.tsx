import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Holding } from './lib/store';

export function TickerInput({ value, onChange, choices }: {
  value: string;
  onChange: (symbol: string) => void;
  choices: Holding[];
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const list = useRef<HTMLUListElement>(null);
  const query = value.trim().toLowerCase();
  const matches = choices.filter(h => [h.symbol, h.label, h.name].some(part => part?.toLowerCase().includes(query)));
  const expanded = open && matches.length > 0;

  useEffect(() => {
    if (expanded && active >= 0) list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [expanded, active]);

  function close() {
    setOpen(false);
    setActive(-1);
  }

  function choose(h: Holding) {
    onChange(h.symbol);
    close();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && matches.length) {
      e.preventDefault();
      setOpen(true);
      setActive(e.key === 'ArrowDown' ? (active + 1) % matches.length : (active <= 0 ? matches.length - 1 : active - 1));
    } else if (e.key === 'Enter' && open) {
      e.preventDefault();
      if (expanded && matches[active]) choose(matches[active]);
      else close();
    } else if (e.key === 'Escape') {
      close();
    }
  }

  return (
    <div className="ticker-input">
      <label htmlFor={id}>Ticker</label>
      <input id={id} role="combobox" aria-autocomplete="list" aria-expanded={expanded}
        aria-controls={id + '-list'} aria-activedescendant={expanded && matches[active] ? id + '-option-' + active : undefined}
        value={value} placeholder="Type a ticker" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={close} onKeyDown={onKeyDown}
        onChange={e => { onChange(e.target.value); setActive(-1); setOpen(true); }} />
      <ul id={id + '-list'} ref={list} role="listbox" aria-label="Ticker suggestions" hidden={!expanded}>
        {expanded && matches.map((h, i) => (
          <li key={h.symbol} id={id + '-option-' + i} role="option" aria-selected={active === i}
            onMouseDown={e => e.preventDefault()} onClick={() => choose(h)}>
            <b>{h.symbol}</b>{h.label && h.label !== h.symbol && <span>{h.label}</span>}{h.name && <span>{h.name}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
