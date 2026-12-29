import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
import { Documents } from "../src/documents.mjs";
import { Library } from "../src/library.mjs";
import { Links } from "../src/links.mjs";

const NOW = 1_800_000_000_000;

/** Ada's folder "Trip" with a folder "Rome" and a document in each, beside a document of hers that isn't shared. */
function setUp() {
  const clock = { now: NOW };
  const library = new Library();
  const trip = library.add({ name: "Trip", ownerId: "ada" });
  const rome = library.add({ name: "Rome", ownerId: "ada", parentId: trip.id });
  const plan = library.add({ name: "Plan", ownerId: "ada", parentId: trip.id, text: "Go" });
  const food = library.add({ name: "Food", ownerId: "ada", parentId: rome.id, text: "Pasta" });
  const diary = library.add({ name: "Diary", ownerId: "ada", text: "Secret" });
  return {
    clock,
    library,
    items: { trip, rome, plan, food, diary },
    documents: new Documents(library),
    links: new Links(library, () => clock.now),
  };
}
/** Works whether a function returns or resolves: the design leaves that open. */
const status = async (use) => {
  try {
    await use();
    return "ok";
  } catch (error) {
    return error.status;
  }
};

test("a link gives its role on the item and everything in it, and nowhere else", async () => {
  const { links, documents, items } = setUp();
  const { token } = await links.create("ada", items.rome.id, {});
  const visitor = await links.open(token, {});
  assert.deepEqual(await documents.read(visitor, items.food.id), { name: "Food", text: "Pasta" });
  assert.deepEqual(await documents.list(visitor, items.rome.id), [{ id: items.food.id, name: "Food" }]);
  assert.equal(await status(() => documents.write(visitor, items.food.id, "Pizza")), 403);
  for (const item of [items.plan, items.diary]) assert.equal(await status(() => documents.read(visitor, item.id)), 404);
  assert.equal(await status(() => documents.list(visitor, items.trip.id)), 404);
});

test("options can be left out", async () => {
  const { links, documents, items } = setUp();
  const { token } = await links.create("ada", items.plan.id);
  assert.equal((await documents.read(await links.open(token), items.plan.id)).text, "Go");
});

test("an editor's link lets a visitor write", async () => {
  const { links, documents, items } = setUp();
  const { token } = await links.create("ada", items.trip.id, { role: "editor" });
  await documents.write(await links.open(token), items.food.id, "Pizza");
  assert.equal((await documents.read("ada", items.food.id)).text, "Pizza");
});

test("only editors and owners make and list links", async () => {
  const { links, items } = setUp();
  items.trip.grants.set("vic", "viewer").set("eve", "editor");
  for (const [user, expected] of [
    ["ada", "ok"],
    ["eve", "ok"],
    ["vic", 403],
    ["bob", 404],
  ]) {
    assert.equal(await status(() => links.create(user, items.plan.id, {})), expected, `${user} creates`);
    assert.equal(await status(() => links.list(user, items.plan.id)), expected, `${user} lists`);
  }
  assert.equal(await status(() => links.create("ada", "999", {})), 404);
});

for (const [name, options] of Object.entries({
  "the role owner": { role: "owner" },
  "an unknown role": { role: "toString" },
  "an end in the past": { expiresAt: NOW - 1 },
  "an end right now": { expiresAt: NOW },
  "an end that isn't a time": { expiresAt: "tomorrow" },
  "an end that isn't a number": { expiresAt: Number.NaN },
  "an empty password": { password: "" },
})) {
  test(`refuses ${name}`, async () => {
    const { links, items } = setUp();
    assert.equal(await status(() => links.create("ada", items.plan.id, options)), 400);
  });
}

test("someone who may not make links learns nothing from bad options", async () => {
  const { links, items } = setUp();
  assert.equal(await status(() => links.create("bob", items.plan.id, { role: "owner" })), 404);
});

test("a password is asked for, and a wrong one refused", async () => {
  const { links, documents, items } = setUp();
  const { token } = await links.create("ada", items.plan.id, { password: "pärlan" });
  assert.equal(await status(() => links.open(token)), 401);
  assert.equal(await status(() => links.open(token, { password: "wrong" })), 401);
  assert.equal(await status(() => links.open(token, { password: "" })), 401);
  assert.equal((await documents.read(await links.open(token, { password: "pärlan" }), items.plan.id)).text, "Go");
});

test("wrong, expired and revoked tokens all get the same 404, with a password or without", async () => {
  const { links, clock, items } = setUp();
  const expired = await links.create("ada", items.plan.id, { expiresAt: NOW + 10, password: "x" });
  const revoked = await links.create("ada", items.plan.id, { password: "x" });
  await links.revoke("ada", revoked.id);
  clock.now += 10;
  const errors = [];
  for (const token of [expired.token, revoked.token, "nonsense", ""]) {
    await assert.rejects(
      async () => links.open(token),
      (error) => {
        errors.push(error);
        return true;
      },
    );
  }
  assert.deepEqual(
    errors.map((error) => [error.status, error.message]),
    Array(4).fill([404, errors[0].message]),
  );
});

test("a visitor loses access the moment the link expires or is revoked", async () => {
  const { links, documents, clock, items } = setUp();
  const expiring = await links.open((await links.create("ada", items.plan.id, { expiresAt: NOW + 10 })).token);
  const { id, token } = await links.create("ada", items.plan.id, {});
  const revoked = await links.open(token);
  clock.now += 9;
  assert.equal(await status(() => documents.read(expiring, items.plan.id)), "ok");
  clock.now += 1;
  assert.equal(await status(() => documents.read(expiring, items.plan.id)), 404);
  await links.revoke("ada", id);
  assert.equal(await status(() => documents.read(revoked, items.plan.id)), 404);
});

test("a link works only while the person who made it has its role", async () => {
  const { links, documents, items } = setUp();
  items.trip.grants.set("eve", "editor");
  const editing = await links.create("eve", items.plan.id, { role: "editor" });
  const viewing = await links.create("eve", items.plan.id, {});
  const visitor = await links.open(editing.token);
  items.trip.grants.set("eve", "viewer");
  assert.equal(await status(() => documents.read(visitor, items.plan.id)), 404);
  assert.equal(await status(() => links.open(editing.token)), 404);
  assert.equal(await status(() => links.open(viewing.token)), "ok");
  assert.deepEqual(
    (await links.list("ada", items.plan.id)).map((link) => link.id),
    [viewing.id],
  );
  items.trip.grants.set("eve", "editor");
  assert.equal(await status(() => documents.write(visitor, items.plan.id, "Stay")), "ok");
});

test("lists an item's own working links, the oldest first, without secrets", async () => {
  const { links, clock, items } = setUp();
  const first = await links.create("ada", items.rome.id, { role: "editor", password: "x", expiresAt: NOW + 50 });
  await links.create("ada", items.rome.id, { expiresAt: NOW + 5 });
  await links.create("ada", items.trip.id, {});
  const last = await links.create("ada", items.rome.id, {});
  clock.now += 5;
  assert.deepEqual(await links.list("ada", items.rome.id), [
    { id: first.id, role: "editor", expiresAt: NOW + 50, hasPassword: true, createdBy: "ada" },
    { id: last.id, role: "viewer", expiresAt: null, hasPassword: false, createdBy: "ada" },
  ]);
});

test("the owner and the link's maker revoke it, nobody else", async () => {
  const { links, items } = setUp();
  items.trip.grants.set("eve", "editor").set("dan", "editor").set("vic", "viewer");
  const link = async () => (await links.create("eve", items.plan.id, {})).id;
  const id = await link();
  assert.equal(await status(() => links.revoke("dan", id)), 403);
  assert.equal(await status(() => links.revoke("vic", id)), 403);
  assert.equal(await status(() => links.revoke("bob", id)), 404);
  assert.equal(await status(() => links.revoke("ada", id)), "ok");
  const second = await link();
  items.trip.grants.set("eve", "viewer");
  assert.equal(await status(() => links.revoke("eve", second)), "ok");
  const third = await links.create("ada", items.plan.id, {});
  assert.equal(await status(() => links.revoke("ada", "nothing")), 404);
  items.trip.grants.delete("eve");
  assert.equal(await status(() => links.revoke("eve", third.id)), 404);
});

test("a visitor can't make, list or revoke links", async () => {
  const { links, items } = setUp();
  const { id, token } = await links.create("ada", items.rome.id, { role: "editor" });
  const visitor = await links.open(token);
  assert.equal(await status(() => links.create(visitor, items.food.id, {})), 403);
  assert.equal(await status(() => links.list(visitor, items.rome.id)), 403);
  assert.equal(await status(() => links.revoke(visitor, id)), 403);
  assert.equal(await status(() => links.create(visitor, items.diary.id, {})), 404);
  assert.equal(await status(() => links.list(visitor, items.trip.id)), 404);
});

test("keeps neither the token nor the password, and makes tokens nobody can guess", async () => {
  const { links, library, items } = setUp();
  const made = await Promise.all(
    Array.from({ length: 5 }, () => links.create("ada", items.plan.id, { password: "hunter22" })),
  );
  const kept = inspect([links, library], { depth: 9, showHidden: true });
  for (const { id, token } of made) {
    assert.match(token, /^[A-Za-z0-9_-]{22,}$/);
    assert.ok(!kept.includes(token) && !id.includes(token) && !token.includes(id));
  }
  assert.ok(!kept.includes("hunter22"));
  assert.equal(new Set(made.map(({ token }) => token)).size, 5);
});
