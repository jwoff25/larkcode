import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isPrivatePath,
  MAX_SNAPSHOT_FILE_BYTES,
  readProjectSnapshot,
  renderSnapshot,
  workingTreeReader,
} from "./snapshot.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const reader =
  (files: Record<string, string>) =>
  async (path: string): Promise<string | undefined> =>
    files[path];

describe("readProjectSnapshot", () => {
  it("keeps text files, lists but omits binary and oversized ones, and skips missing ones", async () => {
    const big = "x"
      .repeat(99)
      .concat("\n")
      .repeat(MAX_SNAPSHOT_FILE_BYTES / 100 + 1);
    const files = { "b.ts": "b", "a.ts": "a", "img.png": "\0PNG", "big.txt": big };

    const snapshot = await readProjectSnapshot([...Object.keys(files), "deleted.ts"], reader(files));

    expect(snapshot.paths).toEqual(["a.ts", "b.ts", "big.txt", "img.png"]);
    expect(snapshot.files).toEqual([
      { path: "a.ts", content: "a" },
      { path: "b.ts", content: "b" },
    ]);
    expect(snapshot.omitted).toEqual(["big.txt", "img.png"]);
  });

  it("names generated files without their contents and without counting them as left out", async () => {
    const files = {
      "package-lock.json": '{\n  "lockfileVersion": 3\n}\n',
      "client/dist/index.html": "<html></html>\n",
      "public/vendor.js": `var a=${"1+".repeat(2000)}1;\n`,
      "src/app.js": "export const app = 1;\n",
    };

    const snapshot = await readProjectSnapshot(Object.keys(files), reader(files));

    expect(snapshot.files).toEqual([{ path: "src/app.js", content: "export const app = 1;\n" }]);
    expect(snapshot.omitted).toEqual([]);
    expect(snapshot.generated).toEqual(["client/dist/index.html", "package-lock.json", "public/vendor.js"]);
    expect(renderSnapshot(snapshot)).toContain(
      "Generated, contents not shown (lockfiles, minified code, build output): client/dist/index.html, package-lock.json, public/vendor.js",
    );
  });

  it("never includes LarkCode state or git internals", async () => {
    const files = { ".harness/spec.md": "s", ".git/config": "c", ".env": "KEY=<hidden>", "src/env.ts": "ok" };

    const snapshot = await readProjectSnapshot(Object.keys(files), reader(files));

    expect(snapshot.paths).toEqual([".env", "src/env.ts"]);
  });

  it("reads an env file in the working tree with its values hidden", async () => {
    const root = await tempDir();
    await writeFile(join(root, ".env"), "KEY=secret\n");
    expect(await workingTreeReader(root)(".env")).toBe("KEY=<hidden>\n");
  });

  it("reads the working tree, treating a missing file as absent", async () => {
    const root = await tempDir();
    expect(await workingTreeReader(root)("nope.txt")).toBeUndefined();
  });

  it("treats a folder, such as a submodule git lists as one path, as absent", async () => {
    const root = await tempDir();
    await mkdir(join(root, "vendor", "lib"), { recursive: true });
    expect(await workingTreeReader(root)("vendor/lib")).toBeUndefined();
  });
});

describe.skipIf(process.platform === "win32")("workingTreeReader with links", () => {
  it("reads a link inside the project, and nothing a link reaches outside it", async () => {
    const [root, other] = await Promise.all([tempDir(), tempDir()]);
    await mkdir(join(root, ".git"));
    await writeFile(join(root, ".git", "config"), "token");
    await writeFile(join(other, "key"), "secret");
    await writeFile(join(root, "a.txt"), "a");
    await writeFile(join(root, ".env"), "KEY=sk-1\n");
    await symlink("a.txt", join(root, "same.txt"));
    await symlink(join(other, "key"), join(root, "notes.txt"));
    await symlink(other, join(root, "docs"));
    await symlink(".git/config", join(root, "git.txt"));
    await symlink(".env", join(root, "settings"));
    const read = workingTreeReader(root);

    expect(await read("same.txt")).toBe("a");
    expect(await read("notes.txt")).toBeUndefined();
    expect(await read("docs/key")).toBeUndefined();
    expect(await read("git.txt")).toBeUndefined();
    expect(await read("settings")).toBe("KEY=<hidden>\n");
  });

  it("shows only the settings of an env file shared from outside the project", async () => {
    const [root, other] = await Promise.all([tempDir(), tempDir()]);
    await writeFile(join(other, "shared"), "# Keys\nKEY=sk-1\n-----BEGIN-----\nabc\n");
    await symlink(join(other, "shared"), join(root, ".env"));

    expect(await workingTreeReader(root)(".env")).toBe("# Keys\nKEY=<hidden>\n");
  });
});

describe("isPrivatePath", () => {
  it.each([".harness/plan.json", ".HARNESS/x", ".git/config", "vendor/lib/.git/hooks/pre-commit"])(
    "%s is private",
    (p) => {
      expect(isPrivatePath(p)).toBe(true);
    },
  );
  it.each([
    "src/a.ts",
    "harness/x",
    ".env",
    "a/.env.production",
    ".github/workflows/ci.yml",
    "envfile",
    "a/.envrc",
    ".env.example",
    "web/.ENV.example",
  ])("%s is not", (p) => {
    expect(isPrivatePath(p)).toBe(false);
  });
});

describe("renderSnapshot", () => {
  it("says so when the project is empty", () => {
    expect(renderSnapshot({ paths: [], files: [], omitted: [] })).toBe("The project is empty: no files yet.");
  });

  it("lists paths, then each file between markers, then what was left out", () => {
    const text = renderSnapshot({
      paths: ["a.ts", "b.png"],
      files: [{ path: "a.ts", content: "x" }],
      omitted: ["b.png"],
    });
    expect(text).toBe(
      'Project files (2):\na.ts\nb.png\n\n<file path="a.ts">\nx\n</file>\n\n' +
        "Only the files that looked relevant are shown. The project's other files exist, but their contents aren't " +
        "here: list, search or read them when you need one, and don't guess what is in them.",
    );
  });
});
