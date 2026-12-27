import { estimateTokens } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { type Activity, withActivity } from "./activity.js";
import { type ProjectSnapshot, renderSnapshot } from "./snapshot.js";
import { fitSnapshot, folderListing, snapshotFor } from "./snapshot-fit.js";

const snapshotOf = (files: Record<string, number>): ProjectSnapshot => ({
  paths: Object.keys(files),
  files: Object.entries(files).map(([path, chars]) => ({ path, content: "x".repeat(chars) })),
  omitted: [],
});

describe("fitSnapshot", () => {
  it("returns the snapshot itself when it fits", () => {
    const snapshot = snapshotOf({ "a.ts": 100 });
    expect(fitSnapshot(snapshot, 1_000)).toBe(snapshot);
  });

  it("leaves out the largest files first and names them", () => {
    const fitted = fitSnapshot(snapshotOf({ "a.ts": 300, "big.ts": 9_000, "c.ts": 300 }), 1_000);

    expect(fitted.files.map((f) => f.path)).toEqual(["a.ts", "c.ts"]);
    expect(fitted.omitted).toEqual(["big.ts"]);
    expect(fitted.listing).toBeUndefined();
    expect(estimateTokens(renderSnapshot(fitted))).toBeLessThan(1_000);
  });

  it("lists folders when the file list alone is too long", () => {
    const paths = Object.fromEntries(Array.from({ length: 2_000 }, (_, i) => [`src/part${i % 5}/file${i}.ts`, 10]));

    const fitted = fitSnapshot(snapshotOf(paths), 2_000);

    expect(fitted.listing).toContain("src/part0/ (400 files)");
    const text = renderSnapshot(fitted);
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
  it("fits the smallest window among the models, and says so once", async () => {
    const snapshot = snapshotOf({ "a.ts": 300, "big.ts": 90_000 });
    const small = scriptedProvider([], { maxContext: 16_000 }).provider;
    const large = scriptedProvider([]).provider;
    const notes: Activity[] = [];

    const fitted = await withActivity(
      (activity) => notes.push(activity),
      () => snapshotFor(snapshot, [large, small]),
    );

    expect(fitted.files.map((f) => f.path)).toEqual(["a.ts"]);
    expect(notes).toEqual([
      expect.objectContaining({ isNote: true, message: expect.stringContaining("1 of its 2 files") }),
    ]);
    expect(await snapshotFor(snapshot, [large])).toBe(snapshot);
  });
});
