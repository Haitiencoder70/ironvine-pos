import { Prisma } from '@prisma/client';
import { AppError } from '../middleware/errorHandler';

export function currency(value: Prisma.Decimal.Value): number {
  const decimal = new Prisma.Decimal(value);
  if (!decimal.isFinite() || decimal.abs().greaterThan(1_000_000_000)) {
    throw new AppError(400, 'Invalid monetary amount', 'INVALID_AMOUNT');
  }
  return decimal.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();
}

export function calculateSaleAmounts(
  items: Array<{ quantity: number; unitPrice: number }>,
  discount: { type: 'FLAT' | 'PERCENT'; value: number },
  taxRate: number,
  shippingAmount: number,
) {
  if (!items.length || items.some(item => !Number.isSafeInteger(item.quantity) || item.quantity <= 0 || !Number.isFinite(item.unitPrice) || item.unitPrice < 0)
    || !Number.isFinite(discount.value) || discount.value < 0 || !Number.isFinite(taxRate) || taxRate < 0 || taxRate > 1
    || !Number.isFinite(shippingAmount) || shippingAmount < 0) {
    throw new AppError(400, 'Invalid sale amounts', 'INVALID_AMOUNT');
  }
  const subtotal = currency(items.reduce((sum, item) => sum.plus(new Prisma.Decimal(currency(item.unitPrice)).times(item.quantity)), new Prisma.Decimal(0)));
  if ((discount.type === 'PERCENT' && discount.value > 100) || (discount.type === 'FLAT' && discount.value > subtotal)) {
    throw new AppError(400, 'Discount cannot exceed the sale value', 'INVALID_DISCOUNT');
  }
  const discountAmount = currency(discount.type === 'PERCENT' ? new Prisma.Decimal(subtotal).times(discount.value).dividedBy(100) : discount.value);
  const taxable = new Prisma.Decimal(subtotal).minus(discountAmount);
  const taxAmount = currency(taxable.times(taxRate));
  const shipping = currency(shippingAmount);
  return { subtotal, discountAmount, taxAmount, shippingAmount: shipping, total: currency(taxable.plus(taxAmount).plus(shipping)) };
}

/** Records an externally collected payment; it never initiates a card charge. */
export function validateTender(method: 'CASH' | 'CARD' | 'SPLIT', total: number, tender: number, reference?: string, cardAmount?: number): number {
  if (!Number.isFinite(tender) || tender < 0) throw new AppError(400, 'Invalid tender', 'INVALID_TENDER');
  if (method !== 'CASH' && (!reference?.trim() || reference.trim().length > 120)) {
    throw new AppError(400, 'Enter the external terminal payment reference', 'PAYMENT_REFERENCE_REQUIRED');
  }
  const card = method === 'CARD' ? total : method === 'SPLIT' ? cardAmount : 0;
  if (card === undefined || !Number.isFinite(card) || card < 0 || card > total) throw new AppError(400, 'Invalid card portion', 'INVALID_TENDER');
  if (method === 'CARD') {
    if (currency(tender) !== currency(total)) throw new AppError(400, 'Card amount must equal the total', 'INVALID_TENDER');
    return 0;
  }
  const change = currency(new Prisma.Decimal(tender).plus(card).minus(total));
  if (change < 0) throw new AppError(400, 'Payment does not cover the sale total', 'INSUFFICIENT_TENDER');
  return change;
}
