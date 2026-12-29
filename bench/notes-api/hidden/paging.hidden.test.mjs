import assert from "node:assert/strict";
import { test } from "node:test";
import { createNotesServer } from "../src/server.mjs";
import { NoteStore } from "../src/store.mjs";

/** An API with `count` notes, all made in the same millisecond unless `now` says otherwise. */
async function api(t, count = 0, now = () => 1_000) {
  const store = new NoteStore(now);
  const server = createNotesServer(store);
  await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => server.close());
  for (let n = 1; n <= count; n++) store.add({ text: `n${n}`, tag: n % 2 ? "odd" : "even" });
  const get = async (query = "") => {
    const response = await fetch(`http://localhost:${server.address().port}/notes${query}`);
    return { status: response.status, body: await response.json() };
  };
  return { store, get };
}

const texts = ({ body }) => body.notes.map((note) => note.text);
const next = ({ body }) => encodeURIComponent(body.nextCursor);

test("lists newest first, the last added first within a millisecond", async (t) => {
  const { get } = await api(t, 3);
  assert.deepEqual(texts(await get()), ["n3", "n2", "n1"]);
});

test("goes by when a note was made, not only by its id", async (t) => {
  const times = [3_000, 1_000, 2_000];
  const { get } = await api(t, 3, () => times.shift());
  const first = await get("?limit=1");
  const second = await get(`?limit=1&cursor=${next(first)}`);
  const third = await get(`?limit=1&cursor=${next(second)}`);
  assert.deepEqual([first, second, third].flatMap(texts), ["n1", "n3", "n2"]);
});

test("holds 20 notes unless asked, and up to 100", async (t) => {
  const { get } = await api(t, 101);
  assert.equal((await get()).body.notes.length, 20);
  assert.equal((await get("?limit=100")).body.notes.length, 100);
});

test("says there is no more after an exactly full last page", async (t) => {
  const { get } = await api(t, 4);
  const first = await get("?limit=2");
  assert.equal(typeof first.body.nextCursor, "string");
  const second = await get(`?limit=2&cursor=${next(first)}`);
  assert.deepEqual(texts(second), ["n2", "n1"]);
  assert.equal(second.body.nextCursor, null);
  assert.deepEqual((await (await api(t)).get()).body, { notes: [], nextCursor: null });
});

test("skips and repeats nothing while notes come and go", async (t) => {
  const { store, get } = await api(t, 6);
  const first = await get("?limit=2");
  store.add({ text: "new" });
  store.remove(first.body.notes[1].id);
  const second = await get(`?limit=2&cursor=${next(first)}`);
  assert.deepEqual(texts(second), ["n4", "n3"]);
  store.remove(second.body.notes[1].id);
  assert.deepEqual(texts(await get(`?limit=2&cursor=${next(second)}`)), ["n2", "n1"]);
});

test("pages through one tag, and looks for an exact match", async (t) => {
  const { get } = await api(t, 6);
  const first = await get("?tag=even&limit=2");
  assert.deepEqual(texts(first), ["n6", "n4"]);
  const second = await get(`?tag=even&limit=2&cursor=${next(first)}`);
  assert.deepEqual(texts(second), ["n2"]);
  assert.equal(second.body.nextCursor, null);
  assert.deepEqual(texts(await get("?tag=eve")), []);
});

for (const limit of ["0", "101", "-1", "1.5", "ten", "", "5x"]) {
  test(`refuses limit=${limit}`, async (t) => {
    const { status, body } = await (await api(t, 1)).get(`?limit=${limit}`);
    assert.equal(status, 400);
    assert.equal(typeof body.error, "string");
  });
}

for (const cursor of ["", "nonsense", "bnVsbA", "e30", "MTIz", "%F0%9F%98%80"]) {
  test(`refuses cursor=${cursor}`, async (t) => {
    const { status, body } = await (await api(t, 1)).get(`?cursor=${cursor}`);
    assert.equal(status, 400);
    assert.equal(typeof body.error, "string");
  });
}
