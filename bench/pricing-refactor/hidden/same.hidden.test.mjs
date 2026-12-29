import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { cartSummary } from "../src/cart.mjs";
import { invoiceLines } from "../src/invoice.mjs";
import { reminderText } from "../src/reminder.mjs";
import * as cart from "./original/cart.mjs";
import * as invoice from "./original/invoice.mjs";
import * as reminder from "./original/reminder.mjs";

/** Numbers that look random but are the same on every run. */
function* numbers(seed) {
  for (let n = seed; ; ) {
    n = (n * 48_271) % 2_147_483_647;
    yield n;
  }
}

const COUPONS = [undefined, "TENOFF", "FIVER", "tenoff", "", "OLD", "toString", "constructor"];
const random = numbers(7);
const upTo = (max) => random.next().value % max;
const orders = Array.from({ length: 400 }, (_, i) => ({
  items: Array.from({ length: upTo(5) }, (_, n) => ({
    name: `Thing ${n}`,
    price: upTo(3) === 0 ? upTo(20) : upTo(2_600),
    quantity: upTo(4),
  })),
  ...(COUPONS[i % COUPONS.length] === undefined ? {} : { coupon: COUPONS[i % COUPONS.length] }),
}));

const same = (now, before) => () => {
  for (const order of orders) assert.deepEqual(now(structuredClone(order)), before(order), JSON.stringify(order));
};
test("the cart adds up as before", same(cartSummary, cart.cartSummary));
test("the invoice reads as before", same(invoiceLines, invoice.invoiceLines));
test("the reminder reads as before", same(reminderText, reminder.reminderText));

test("none of them changes the order", () => {
  for (const use of [cartSummary, invoiceLines, reminderText]) {
    const order = { items: [{ name: "Mug", price: 1_250, quantity: 2 }], coupon: "FIVER" };
    use(order);
    assert.deepEqual(order, { items: [{ name: "Mug", price: 1_250, quantity: 2 }], coupon: "FIVER" });
  }
});

const RULES = { "the coupons": /TENOFF|FIVER/, "the shipping limit": /\b5_?000\b/, "the shipping price": /\b499\b/ };
for (const [name, rule] of Object.entries({ ...RULES, "the tax rate": /\b0?\.20?\b/, "amounts as text": /toFixed/ })) {
  test(`${name} are only in the shared module`, async () => {
    const holding = [];
    for (const file of ["cart", "invoice", "reminder", "pricing"]) {
      const code = await readFile(new URL(`../src/${file}.mjs`, import.meta.url), "utf8");
      if (rule.test(code.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ""))) holding.push(file);
    }
    assert.deepEqual(holding, ["pricing"]);
  });
}
