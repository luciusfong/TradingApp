import { describe, expect, it } from 'vitest';
import { orderSize, percentBudget, portfolioAtQuote } from '../src/lib/orderSize';
import { applyOrder, newAccount } from '../src/lib/paper';

describe('paper order sizing', () => {
  it('never rounds a percentage up to an extra cent or whole share', () => {
    expect(percentBudget('9.999999999', 100)).toBe('9.99');
    expect(orderSize('percent', '9.999999999', 10, 1, 100)).toEqual({ qty: 0, amount: 0 });
    expect(percentBudget('0.29', 100)).toBe('0.29');
    expect(percentBudget('0.000000000000000000001', 1e21)).toBe('0.01');
  });

  it.each([200, 0.29])('sizes a 100%% sale using the latest stock quote of %s', (price) => {
    const account = { ...newAccount(), cash: 0, positions: { AAPL: { qty: 100, avgCost: 100 } } };
    const marks = { AAPL: 100 };
    const { equity } = portfolioAtQuote(account, marks, 'AAPL', price);
    const { qty } = orderSize('percent', '100', price, 1, equity)!;
    expect(qty).toBe(100);
    const filled = applyOrder(account, { symbol: 'AAPL', side: 'sell', qty, price }, marks);
    expect(filled.positions).toEqual({});
    expect(filled.cash).toBe(equity);
  });

  it('uses the latest cash, other marks and signed futures P/L when sizing a buy', () => {
    const account = { ...newAccount(), cash: 140_000, positions: {
      AAPL: { qty: 100, avgCost: 10 },
      'CL=F': { qty: -2, avgCost: 70, mult: 1000, future: true },
    } };
    const { equity, position } = portfolioAtQuote(account, { AAPL: 50, 'CL=F': 70 }, 'CL=F', 65);
    expect(equity).toBe(155_000);
    expect(position).toBe(account.positions['CL=F']);
    expect(orderSize('percent', '85', 65, 1000, equity)).toEqual({ qty: 2, amount: 130_000 });
  });

  it('shows the value of whole shares or contracts', () => {
    expect(orderSize('quantity', '3', 0.1)).toEqual({ qty: 3, amount: 0.3 });
    expect(orderSize('quantity', '2', 70.25, 1000)).toEqual({ qty: 2, amount: 140500 });
  });

  it('uses only whole units covered by the amount, including at a decimal boundary', () => {
    expect(orderSize('amount', '.30', 0.1)).toEqual({ qty: 3, amount: 0.3 });
    expect(orderSize('amount', '0.29999999999999999', 0.1)).toEqual({ qty: 2, amount: 0.2 });
    expect(orderSize('amount', '140499.99', 70.25, 1000)).toEqual({ qty: 1, amount: 70250 });
    expect(orderSize('amount', '12.34', 12.345)).toEqual({ qty: 0, amount: 0 });
    expect(orderSize('amount', '.0000003', 1e-7)).toEqual({ qty: 3, amount: 3e-7 });
  });

  it('rejects invalid inputs, quotes and unsupported order sizes', () => {
    for (const input of ['', '0', '-1', '1..2', 'Infinity']) {
      expect(orderSize('amount', input, 10)).toBeNull();
    }
    expect(orderSize('quantity', '1.5', 10)).toBeNull();
    expect(orderSize('quantity', '9007199254740993', 1)).toBeNull();
    expect(orderSize('amount', '9007199254740993', 1)).toBeNull();
    expect(orderSize('amount', '10', NaN)).toBeNull();
    expect(orderSize('amount', '10', 0)).toBeNull();
    expect(orderSize('quantity', '1', 10, 0)).toBeNull();
  });
});
