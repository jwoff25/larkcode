/**
 * What the cart page shows. Prices are in cents.
 * @param {{ items: { name: string, price: number, quantity: number }[], coupon?: string }} order
 */
export function cartSummary(order) {
  let subtotal = 0;
  for (const item of order.items) subtotal += item.price * item.quantity;
  let discount = 0;
  if (order.coupon === "TENOFF") discount = Math.round(subtotal * 0.1);
  if (order.coupon === "FIVER") discount = Math.min(500, subtotal);
  const shipping = subtotal - discount >= 5000 || order.items.length === 0 ? 0 : 499;
  const tax = Math.round((subtotal - discount) * 0.2);
  return { subtotal, discount, shipping, tax, total: subtotal - discount + shipping + tax };
}
