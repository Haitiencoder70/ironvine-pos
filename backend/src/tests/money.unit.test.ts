import { calculateSaleAmounts, validateTender } from '../utils/money';

describe('sale financial invariants', () => {
  it('rounds lines and tax to cents without accumulating binary rounding error', () => {
    expect(calculateSaleAmounts([{ quantity: 3, unitPrice: 0.1 }], { type: 'FLAT', value: 0 }, 0.0825, 2)).toEqual({ subtotal: 0.3, discountAmount: 0, taxAmount: 0.02, shippingAmount: 2, total: 2.32 });
  });
  it.each([{ type: 'PERCENT' as const, value: 101 }, { type: 'FLAT' as const, value: 11 }])('rejects a discount that creates a negative sale', discount => {
    expect(() => calculateSaleAmounts([{ quantity: 1, unitPrice: 10 }], discount, 0, 0)).toThrow();
  });
  it('does not complete an underpaid cash sale', () => {
    expect(() => validateTender('CASH', 20, 19)).toThrow();
    expect(validateTender('CASH', 20, 25)).toBe(5);
  });
  it('requires proof of externally collected card payments', () => {
    expect(() => validateTender('CARD', 20, 20)).toThrow();
    expect(validateTender('CARD', 20, 20, 'terminal-123')).toBe(0);
  });
  it('balances cash and card portions of a split tender', () => {
    expect(() => validateTender('SPLIT', 20, 5, 'terminal-123', 10)).toThrow();
    expect(validateTender('SPLIT', 20, 15, 'terminal-123', 10)).toBe(5);
  });
});
