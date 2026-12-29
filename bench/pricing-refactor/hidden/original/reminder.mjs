/**
 * The text that reminds a customer of a cart they left. Prices are in cents.
 * @param {{ items: { name: string, price: number, quantity: number }[], coupon?: string }} order
 * @returns {string | undefined} undefined for an empty cart
 */
export function reminderText(order) {
  if (order.items.length === 0) return undefined;
  let subtotal = 0;
  for (const item of order.items) subtotal += item.price * item.quantity;
  let discount = 0;
  if (order.coupon === "TENOFF") discount = Math.round(subtotal * 0.1);
  if (order.coupon === "FIVER") discount = Math.min(500, subtotal);
  // After the discount, as the cart counts it, or the reminder would promise free shipping that a coupon takes away.
  const missing = 5000 - (subtotal - discount);
  const count = order.items.reduce((sum, item) => sum + item.quantity, 0);
  const things = count === 1 ? "1 thing" : `${count} things`;
  if (missing <= 0) return `You left ${things} in your cart. Shipping is free.`;
  return `You left ${things} in your cart. Add ${(missing / 100).toFixed(2)} more for free shipping.`;
}
