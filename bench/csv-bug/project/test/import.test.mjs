import assert from "node:assert/strict";
import { test } from "node:test";
import { importContacts } from "../src/import-contacts.mjs";
import { previewImport } from "../src/preview.mjs";

const CSV = "name,city\nAda,London\n\nGrace,New York\n";

test("reads contacts by column name and skips blank lines", () => {
  assert.deepEqual(importContacts(CSV), [
    { name: "Ada", city: "London" },
    { name: "Grace", city: "New York" },
  ]);
});

test("previews the file", () => {
  assert.deepEqual(previewImport(CSV), { count: 2, columns: ["name", "city"], names: ["Ada", "Grace"] });
});
