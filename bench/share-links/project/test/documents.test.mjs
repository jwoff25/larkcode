import assert from "node:assert/strict";
import { test } from "node:test";
import { Documents } from "../src/documents.mjs";
import { Library } from "../src/library.mjs";

function setUp() {
  const library = new Library();
  const folder = library.add({ name: "Trip", ownerId: "ada" });
  const plan = library.add({ name: "Plan", ownerId: "ada", parentId: folder.id, text: "Rome" });
  return { library, folder, plan, documents: new Documents(library) };
}

test("a grant on a folder reaches the documents in it", () => {
  const { documents, folder, plan } = setUp();
  assert.throws(() => documents.read("bob", plan.id), { status: 404 });
  folder.grants.set("bob", "viewer");
  assert.deepEqual(documents.read("bob", plan.id), { name: "Plan", text: "Rome" });
  assert.throws(() => documents.write("bob", plan.id, "Paris"), { status: 403 });
});

test("lists a folder", () => {
  const { documents, folder, plan } = setUp();
  assert.deepEqual(documents.list("ada", folder.id), [{ id: plan.id, name: "Plan" }]);
});
