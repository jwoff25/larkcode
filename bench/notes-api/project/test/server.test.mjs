import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createNotesServer } from "../src/server.mjs";
import { NoteStore } from "../src/store.mjs";

const server = createNotesServer(new NoteStore());
let base;
before(async () => {
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const post = (body) => fetch(`${base}/notes`, { method: "POST", body: JSON.stringify(body) });

test("adds and removes a note", async () => {
  const added = await post({ text: "Buy milk", tag: "home" });
  assert.equal(added.status, 201);
  const { id } = await added.json();
  assert.equal((await fetch(`${base}/notes/${id}`, { method: "DELETE" })).status, 204);
  assert.equal((await fetch(`${base}/notes/${id}`, { method: "DELETE" })).status, 404);
});

test("refuses a note without text", async () => {
  assert.equal((await post({ text: " " })).status, 400);
});
