import { formatAmount, lineAmount, priceOrder, taxOn } from "./pricing.mjs";

/**
 * The lines of an invoice, as text. Prices are in cents. Tax law has an invoice round the tax of each line.
 * @param {import("./pricing.mjs").Order} order
 */
export function invoiceLines(order) {
  const { subtotal, discount, shipping } = priceOrder(order);
  const lineTax = order.items.reduce((sum, item) => sum + taxOn(lineAmount(item)), 0);
  const tax = lineTax - taxOn(discount);
  return [
    ...order.items.map((item) => `${item.quantity} x ${item.name}: ${formatAmount(lineAmount(item))}`),
    ...(discount > 0 ? [`Discount (${order.coupon}): -${formatAmount(discount)}`] : []),
    ...(shipping > 0 ? [`Shipping: ${formatAmount(shipping)}`] : []),
    `Tax: ${formatAmount(tax)}`,
    `Total: ${formatAmount(subtotal - discount + shipping + tax)}`,
  ];
}
