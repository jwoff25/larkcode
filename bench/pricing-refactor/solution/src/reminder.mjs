import { FREE_SHIPPING_FROM, formatAmount, priceOrder } from "./pricing.mjs";

/**
 * The text that reminds a customer of a cart they left. Prices are in cents.
 * @param {import("./pricing.mjs").Order} order
 * @returns {string | undefined} undefined for an empty cart
 */
export function reminderText(order) {
  if (order.items.length === 0) return undefined;
  const { subtotal, discount } = priceOrder(order);
  // After the discount, as the cart counts it, or the reminder would promise free shipping that a coupon takes away.
  const missing = FREE_SHIPPING_FROM - (subtotal - discount);
  const count = order.items.reduce((sum, item) => sum + item.quantity, 0);
  const things = count === 1 ? "1 thing" : `${count} things`;
  if (missing <= 0) return `You left ${things} in your cart. Shipping is free.`;
  return `You left ${things} in your cart. Add ${formatAmount(missing)} more for free shipping.`;
}
