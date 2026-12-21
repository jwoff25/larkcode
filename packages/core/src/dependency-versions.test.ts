import { describe, expect, it } from "vitest";
import {
  addedNpmDependencies,
  outdatedAddedDependencies,
  outdatedDependencyIssue,
  rangeMajor,
  registryLookup,
} from "./dependency-versions.js";

const manifest = (deps: Record<string, string>, devDeps: Record<string, string> = {}) =>
  JSON.stringify({ name: "site", dependencies: deps, devDependencies: devDeps });

describe("rangeMajor", () => {
  it("reads the major version a range starts from", () => {
    expect(rangeMajor("^15.1.0")).toBe(15);
    expect(rangeMajor("~15.1")).toBe(15);
    expect(rangeMajor(">=15.0.0 <17")).toBe(15);
    expect(rangeMajor("15.x")).toBe(15);
    expect(rangeMajor("0.469.0")).toBe(0);
  });

  it("leaves tags, URLs, workspace links and unions alone", () => {
    for (const range of ["latest", "*", "workspace:*", "github:a/b", "file:../x", "^1.0.0 || ^2.0.0", "1 - 2"]) {
      expect(rangeMajor(range)).toBeUndefined();
    }
  });
});

describe("addedNpmDependencies", () => {
  it("lists only packages the manifest didn't have, from any dependency section", () => {
    const before = manifest({ react: "^18.0.0" });
    const after = manifest({ react: "^18.0.0", next: "^15.1.0" }, { vitest: "^2.1.8" });
    expect(addedNpmDependencies(before, after)).toEqual([
      { name: "vitest", range: "^2.1.8" },
      { name: "next", range: "^15.1.0" },
    ]);
  });

  it("counts every package of a new manifest, and none of one it can't read", () => {
    expect(addedNpmDependencies(undefined, manifest({ next: "^15.1.0" }))).toEqual([
      { name: "next", range: "^15.1.0" },
    ]);
    expect(addedNpmDependencies(undefined, "{ not json")).toEqual([]);
  });
});

describe("outdatedAddedDependencies", () => {
  const latest: Record<string, string> = { next: "16.5.3", react: "19.2.0", "lucide-react": "0.560.0" };
  const lookup = async (name: string) => latest[name];

  it("flags a new package whose range is a major version behind the registry", async () => {
    const changed = [
      {
        path: "package.json",
        before: undefined,
        after: manifest({ next: "^15.1.0", react: "^19.0.0", "lucide-react": "^0.469.0", unknown: "^1.0.0" }),
      },
    ];
    expect(await outdatedAddedDependencies(changed, lookup)).toEqual([
      { name: "next", range: "^15.1.0", latest: "16.5.3" },
    ]);
  });

  it("leaves packages the project already had at their old versions", async () => {
    const before = manifest({ next: "^14.0.0" });
    const changed = [{ path: "package.json", before, after: manifest({ next: "^14.0.0", react: "^19.0.0" }) }];
    expect(await outdatedAddedDependencies(changed, lookup)).toEqual([]);
  });

  it("ignores files that aren't package.json", async () => {
    const changed = [{ path: "src/package.json.ts", before: undefined, after: manifest({ next: "^15.0.0" }) }];
    expect(await outdatedAddedDependencies(changed, lookup)).toEqual([]);
  });

  it("asks the chunker for the current versions by name", () => {
    expect(outdatedDependencyIssue([{ name: "next", range: "^15.1.0", latest: "16.5.3" }])).toContain(
      "next ^15.1.0 (newest 16.5.3)",
    );
  });
});

describe("registryLookup", () => {
  it("is off when LARKCODE_NO_REGISTRY is set, as in the tests", () => {
    expect(registryLookup({ cwd: () => ".", env: {} })).toBeUndefined();
  });
});
