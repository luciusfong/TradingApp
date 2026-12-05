import { describe, expect, it } from 'vitest';
import { orderSize } from '../src/lib/orderSize';

describe('paper order sizing', () => {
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
