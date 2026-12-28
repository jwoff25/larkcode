import { estimateTokens } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { type Activity, withActivity } from "./activity.js";
import { type ProjectSnapshot, renderSnapshot } from "./snapshot.js";
import { focusSnapshot, folderListing, snapshotFor } from "./snapshot-fit.js";

const snapshotOf = (files: Record<string, number>): ProjectSnapshot => ({
  paths: Object.keys(files),
  files: Object.entries(files).map(([path, chars]) => ({ path, content: "x".repeat(chars) })),
  omitted: [],
});

describe("focusSnapshot", () => {
  it("shows the relevant files and leaves the others in the list", () => {
    const snapshot: ProjectSnapshot = {
      paths: ["src/cart.ts", "src/login.ts"],
      files: [
        { path: "src/cart.ts", content: "export const cart = [];" },
        { path: "src/login.ts", content: "export const login = 1;" },
      ],
      omitted: [],
    };

    const focused = focusSnapshot(snapshot, { text: "Empty the cart after checkout" }, 1_000);

    expect(focused.files.map((f) => f.path)).toEqual(["src/cart.ts"]);
    expect(focused.omitted).toEqual(["src/login.ts"]);
    expect(focused.paths).toEqual(snapshot.paths);
  });

  it("gives a file too long for the room's place to the next one", () => {
    const snapshot = snapshotOf({ "cart-big.ts": 9_000, "cart.ts": 300 });

    const focused = focusSnapshot(snapshot, { text: "", files: ["cart-big.ts", "cart.ts"] }, 1_000);

    expect(focused.files.map((f) => f.path)).toEqual(["cart.ts"]);
    expect(estimateTokens(renderSnapshot(focused))).toBeLessThan(1_000);
  });

  it("lists folders when the file list alone is too long", () => {
    const paths = Object.fromEntries(Array.from({ length: 2_000 }, (_, i) => [`src/part${i % 5}/file${i}.ts`, 10]));

    const focused = focusSnapshot(snapshotOf(paths), { text: "anything" }, 2_000);

    expect(focused.listing).toContain("src/part0/ (400 files)");
    const text = renderSnapshot(focused);
    expect(text).toContain("Project files (2000):");
    expect(estimateTokens(text)).toBeLessThan(2_200);
  });
});

describe("folderListing", () => {
  it("goes as deep as fits, and cuts a top level that is too long", () => {
    const paths = ["README.md", "src/a/one.ts", "src/a/two.ts", "src/b.ts"];
    expect(folderListing(paths, 1_000)).toEqual(["README.md", "src/a/ (2 files)", "src/b.ts"]);
    expect(folderListing(paths, 8)).toEqual(["README.md", "src/ (3 files)"]);
    const flat = Array.from({ length: 100 }, (_, i) => `file${i}.ts`);
    expect(folderListing(flat, 20).at(-1)).toMatch(/^\.\.\. and \d+ more$/);
  });
});

describe("snapshotFor", () => {
  it("sends only what a request sent again at every step needs, however large the context window", async () => {
    const { provider } = scriptedProvider([], { maxContext: 1_000_000 });
    const files = Object.fromEntries([
      ["cart.ts", 1_800],
      ...Array.from({ length: 60 }, (_, i) => [`x${i}.ts`, 1_800]),
    ]);
    const snapshot = snapshotOf(files);

    expect(await snapshotFor(snapshot, [provider], { text: "Fix cart.ts" })).toBe(snapshot);
    const repeated = await snapshotFor(snapshot, [provider], { text: "Fix cart.ts" }, { isRepeated: true });
    expect(repeated.files.map((file) => file.path)).toContain("cart.ts");
    expect(repeated.files.length).toBeLessThan(5);
  });

  const large = scriptedProvider([], { maxContext: 128_000 }).provider;

  it("gives way to the designs, but keeps room for some files", async () => {
    const provider = scriptedProvider([], { maxContext: 48_000 }).provider;
    const files = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`cart${i}.ts`, 1_800]));
    const sent = async (reserved: number) =>
      (await snapshotFor(snapshotOf(files), [provider], { text: "", files: Object.keys(files) }, { reserved })).files
        .length;

    const [alone, withDesigns, crowded] = [await sent(0), await sent(15_000), await sent(500_000)];

    expect(withDesigns).toBeLessThan(alone);
    expect(crowded).toBeLessThan(withDesigns);
    expect(crowded).toBeGreaterThan(0);
  });

  it("sends a small project whole", async () => {
    const snapshot = snapshotOf({ "a.ts": 300, "b.ts": 300 });
    expect(await snapshotFor(snapshot, [large], { text: "a.ts" })).toBe(snapshot);
  });

  it("sends only the relevant files of a larger one, even when all would fit, and without a note", async () => {
    const snapshot = snapshotOf({ "a.ts": 300, "b.ts": 40_000, "c.ts": 40_000 });
    const notes: Activity[] = [];

    const shown = await withActivity(
      (activity) => notes.push(activity),
      () => snapshotFor(snapshot, [large], { text: "Fix a.ts" }),
    );

    expect(shown.files.map((f) => f.path)).toEqual(["a.ts"]);
    expect(notes).toEqual([]);
  });

  it("sends more to a model with a larger context window", async () => {
    const snapshot = snapshotOf({ "a.ts": 300, "b.ts": 40_000, "c.ts": 40_000 });
    const { provider } = scriptedProvider([], { maxContext: 400_000 });
    expect(await snapshotFor(snapshot, [provider], { text: "Fix a.ts" })).toBe(snapshot);
  });

  it("stays within the smallest window among the models", async () => {
    const small = scriptedProvider([], { maxContext: 16_000 }).provider;
    const snapshot = snapshotOf({ "a.ts": 300, "big.ts": 40_000 });

    const shown = await snapshotFor(snapshot, [large, small], { text: "Fix a.ts and big.ts" });

    expect(shown.files.map((f) => f.path)).toEqual(["a.ts"]);
  });
});
