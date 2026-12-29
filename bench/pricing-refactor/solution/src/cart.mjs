import { priceOrder, taxOn } from "./pricing.mjs";

/**
 * What the cart page shows. Prices are in cents.
 * @param {import("./pricing.mjs").Order} order
 */
export function cartSummary(order) {
  const { subtotal, discount, shipping } = priceOrder(order);
  const tax = taxOn(subtotal - discount);
  return { subtotal, discount, shipping, tax, total: subtotal - discount + shipping + tax };
}
