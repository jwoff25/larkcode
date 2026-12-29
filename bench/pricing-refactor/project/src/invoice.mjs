/**
 * The lines of an invoice, as text. Prices are in cents. Tax law has an invoice round the tax of each line.
 * @param {{ items: { name: string, price: number, quantity: number }[], coupon?: string }} order
 */
export function invoiceLines(order) {
  const lines = [];
  let subtotal = 0;
  let tax = 0;
  for (const item of order.items) {
    const amount = item.price * item.quantity;
    subtotal += amount;
    tax += Math.round(amount * 0.2);
    lines.push(`${item.quantity} x ${item.name}: ${(amount / 100).toFixed(2)}`);
  }
  let discount = 0;
  if (order.coupon === "TENOFF") discount = Math.round(subtotal * 0.1);
  if (order.coupon === "FIVER") discount = Math.min(500, subtotal);
  if (discount > 0) tax -= Math.round(discount * 0.2);
  const shipping = subtotal - discount >= 5000 || order.items.length === 0 ? 0 : 499;
  if (discount > 0) lines.push(`Discount (${order.coupon}): -${(discount / 100).toFixed(2)}`);
  if (shipping > 0) lines.push(`Shipping: ${(shipping / 100).toFixed(2)}`);
  lines.push(`Tax: ${(tax / 100).toFixed(2)}`);
  lines.push(`Total: ${((subtotal - discount + shipping + tax) / 100).toFixed(2)}`);
  return lines;
}
