/** @typedef {{ items: { name: string, price: number, quantity: number }[], coupon?: string }} Order */

/** The shop's coupons: how much each takes off a subtotal, in cents. */
const COUPONS = new Map([
  ["TENOFF", (subtotal) => Math.round(subtotal * 0.1)],
  ["FIVER", (subtotal) => Math.min(500, subtotal)],
]);

/** What an order has to come to, after its discount, for free shipping. */
export const FREE_SHIPPING_FROM = 5000;
const SHIPPING = 499;
const TAX_RATE = 0.2;

/**
 * An order's subtotal, discount and shipping, in cents.
 * @param {Order} order
 */
export function priceOrder({ items, coupon }) {
  const subtotal = items.reduce((sum, item) => sum + lineAmount(item), 0);
  const discount = COUPONS.get(coupon)?.(subtotal) ?? 0;
  const isFree = subtotal - discount >= FREE_SHIPPING_FROM || items.length === 0;
  return { subtotal, discount, shipping: isFree ? 0 : SHIPPING };
}

/** @param {{ price: number, quantity: number }} item */
export function lineAmount({ price, quantity }) {
  return price * quantity;
}

/** The tax on an amount, rounded to a cent. */
export function taxOn(amount) {
  return Math.round(amount * TAX_RATE);
}

/** Cents as text: 1250 is "12.50". */
export function formatAmount(cents) {
  return (cents / 100).toFixed(2);
}
