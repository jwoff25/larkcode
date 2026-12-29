import assert from "node:assert/strict";
import { test } from "node:test";
import { cartSummary } from "../src/cart.mjs";
import { invoiceLines } from "../src/invoice.mjs";
import { reminderText } from "../src/reminder.mjs";

const order = { items: [{ name: "Mug", price: 1250, quantity: 2 }] };

test("adds up a cart", () => {
  assert.deepEqual(cartSummary(order), { subtotal: 2500, discount: 0, shipping: 499, tax: 500, total: 3499 });
});

test("writes an invoice", () => {
  assert.deepEqual(invoiceLines(order), ["2 x Mug: 25.00", "Shipping: 4.99", "Tax: 5.00", "Total: 34.99"]);
});

test("reminds of a cart", () => {
  assert.equal(reminderText(order), "You left 2 things in your cart. Add 25.00 more for free shipping.");
});
