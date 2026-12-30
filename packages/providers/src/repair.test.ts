import { describe, expect, it } from "vitest";
import { applyRepair, describeIssues, type Repair } from "./repair.js";

const value = { title: "Plan", steps: [{ name: "a" }, { name: "b" }, { name: "c" }], code: "x = 1;\ny = 1;\n" };
const apply = (...changes: Repair["changes"]) => applyRepair(value, { changes });

describe("applyRepair", () => {
  it("sets, adds and changes part of a text without touching the rest or its input", () => {
    const before = structuredClone(value);
    expect(
      apply(
        { path: "/steps/1/name", action: "set", value: '"B"' },
        { path: "/steps/-", action: "set", value: '{"name":"d"}' },
        { path: "/code", action: "replace", find: "y = 1", value: "y = 2" },
      ),
    ).toEqual({
      ok: true,
      value: {
        title: "Plan",
        steps: [{ name: "a" }, { name: "B" }, { name: "c" }, { name: "d" }],
        code: "x = 1;\ny = 2;\n",
      },
    });
    expect(value).toEqual(before);
  });

  it("inserts list entries by the positions they had, in the order given, among removals", () => {
    const result = applyRepair(["a", "b", "c", "d"], {
      changes: [
        { path: "/1", action: "insert", value: '"x"' },
        { path: "/1", action: "insert", value: '"y"' },
        { path: "/1", action: "remove" },
        { path: "/3", action: "set", value: '"D"' },
        { path: "/-", action: "insert", value: '"z"' },
      ],
    });
    expect(result).toEqual({ ok: true, value: ["a", "x", "y", "c", "D", "z"] });
  });

  it("removes list entries by the positions they had, whatever order they come in", () => {
    const result = apply(
      { path: "/steps/0", action: "remove" },
      { path: "/steps/2", action: "remove" },
      { path: "/steps/1/name", action: "set", value: '"kept"' },
    );
    expect(result).toMatchObject({ ok: true, value: { steps: [{ name: "kept" }] } });
  });

  it("reads text without its quotes, a path without its slash, and escaped keys", () => {
    expect(apply({ path: "title", action: "set", value: "A new plan" })).toMatchObject({
      value: { title: "A new plan" },
    });
    expect(
      applyRepair({ "a/b": { "c~d": 1 } }, { changes: [{ path: "/a~1b/c~0d", action: "set", value: "2" }] }),
    ).toEqual({ ok: true, value: { "a/b": { "c~d": 2 } } });
  });

  it("reads a number as text when asked to", () => {
    const changes: Repair["changes"] = [{ path: "/title", action: "set", value: "2024" }];
    expect(applyRepair(value, { changes })).toMatchObject({ value: { title: 2024 } });
    expect(applyRepair(value, { changes }, "text")).toMatchObject({ value: { title: "2024" } });
  });

  it("finds the text a correction means when its path names the entry or the wrong one", () => {
    const notes = {
      notes: [
        { file: "a.ts", text: "Opens the socket once." },
        { file: "b.ts", text: "Closes the socket again." },
      ],
      summary: "Closes the socket again.",
    };
    const replace = (path: string, find: string) =>
      applyRepair(notes, { changes: [{ path, action: "replace", find, value: "Drops the socket" }] });
    const fixed = { ...notes, notes: [notes.notes[0], { file: "b.ts", text: "Drops the socket again." }] };
    expect(replace("/notes/1", "Closes the socket")).toEqual({ ok: true, value: fixed });
    expect(replace("/notes/0/text", "Closes the socket")).toEqual({ ok: true, value: fixed });
    expect(replace("/notes/2/text", "Closes the socket")).toEqual({ ok: true, value: fixed });
    // Two texts hold it, or it is too short to say which one is meant.
    expect(replace("/notes/2/text", " the socket ")).toMatchObject({ ok: false, value: notes });
    expect(replace("/notes/0/text", "Closes")).toMatchObject({ ok: false, value: notes });
  });

  it("takes a replacement that quotes nothing for the whole new value", () => {
    expect(apply({ path: "/steps/1", action: "replace", value: '{"name":"B"}' })).toMatchObject({
      ok: true,
      value: { steps: [{ name: "a" }, { name: "B" }, { name: "c" }] },
    });
    expect(apply({ path: "/title", action: "replace", find: "", value: "New plan" })).toMatchObject({
      ok: true,
      value: { title: "New plan" },
    });
    expect(apply({ path: "/nowhere", action: "replace", value: "x" })).toMatchObject({ ok: false });
  });

  it("replaces the whole value for an empty path", () => {
    expect(apply({ path: "", action: "set", value: "[]" })).toEqual({ ok: true, value: [] });
  });

  it.each([
    ["a list position that isn't there", { path: "/steps/7", action: "set", value: "1" }, "the list has 3 entries"],
    ["a field of nothing", { path: "/nope/x", action: "set", value: "1" }, "there is nothing at that path"],
    ["inserting outside a list", { path: "/title/0", action: "insert", value: "1" }, "there is no list"],
    ["removing past the end", { path: "/steps/3", action: "remove" }, "the list has 3 entries"],
    ["text that isn't there", { path: "/code", action: "replace", find: "z", value: "" }, "its find text isn't there"],
    ["text that is there twice", { path: "/code", action: "replace", find: "= 1", value: "" }, "more than once"],
    ["text in a list", { path: "/steps", action: "replace", find: "a", value: "" }, "there is no text at that path"],
  ] as const)("refuses %s", (_name, change, problem) => {
    expect(apply({ ...change })).toEqual({ ok: false, value, error: expect.stringContaining(problem) });
  });

  it("never reaches a prototype", () => {
    apply({ path: "/__proto__/polluted", action: "set", value: "1" });
    apply({ path: "/constructor/prototype/polluted", action: "set", value: "1" });
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });
});

describe("describeIssues", () => {
  it("says where each problem is, what is there and what is wrong", () => {
    const issue = (path: (string | number)[], message: string) => ({
      code: "custom" as const,
      path,
      message,
      input: 0,
    });
    expect(describeIssues(value, [issue(["steps", 1, "name"], "too short"), issue([], "no summary")])).toBe(
      '- "/steps/1/name" (now "b"): too short\n- the whole answer: no summary',
    );
  });
});
