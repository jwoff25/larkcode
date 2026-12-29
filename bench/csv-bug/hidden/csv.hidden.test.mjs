import assert from "node:assert/strict";
import { test } from "node:test";
import { importContacts } from "../src/import-contacts.mjs";
import { previewImport } from "../src/preview.mjs";

const EXCEL = [
  "\uFEFFname,company,address",
  'Ada,"Smith, Jones & Co","1 High St\nLondon"',
  'Grace,"The ""Best"" Ltd",',
  "",
].join("\r\n");

test("keeps line breaks, commas and quotes inside fields", () => {
  assert.deepEqual(
    importContacts(EXCEL).map((contact) => [contact.company, contact.address]),
    [
      ["Smith, Jones & Co", "1 High St\nLondon"],
      ['The "Best" Ltd', ""],
    ],
  );
});

test("finds the first column under its name despite the byte order mark", () => {
  assert.deepEqual(
    importContacts(EXCEL).map((contact) => contact.name),
    ["Ada", "Grace"],
  );
  assert.deepEqual(importContacts('\uFEFF"full name"\r\nAda\r\n'), [{ "full name": "Ada" }]);
});

test("leaves no carriage return in the last column", () => {
  assert.deepEqual(importContacts("name,city\r\nAda,London\r\n"), [{ name: "Ada", city: "London" }]);
});

test("the preview agrees with the import", () => {
  assert.deepEqual(previewImport(EXCEL), {
    count: 2,
    columns: ["name", "company", "address"],
    names: ["Ada", "Grace"],
  });
});

test("handles a field that is only quotes, and an empty quoted one", () => {
  assert.deepEqual(importContacts('a,b,c\n"""","",""""""\n'), [{ a: '"', b: "", c: '""' }]);
});

test("keeps a blank line inside a field", () => {
  assert.deepEqual(importContacts('a,b\n"one\n\ntwo",x\n'), [{ a: "one\n\ntwo", b: "x" }]);
});

test("reads the last contact of a file that doesn't end in a line break", () => {
  assert.deepEqual(importContacts('a,b\n1,"2"'), [{ a: "1", b: "2" }]);
});

test("still imports what it did: blank lines, short rows, spaces and an empty file", () => {
  assert.deepEqual(importContacts("a,b\n\n  \n1\n 2 , 3\n"), [
    { a: "1", b: "" },
    { a: " 2 ", b: " 3" },
  ]);
  assert.deepEqual(importContacts(""), []);
  assert.deepEqual(previewImport(""), { count: 0, columns: [], names: [] });
});
