import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { PlanChunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { type Activity, withActivity } from "./activity.js";
import { CheckWorktree } from "./checks.js";
import { type ChunkCodeEvent, chunkCodeOutputSchema, RETURN_FIXED_FILES, rewriteChunk } from "./chunk-code.js";
import { GitHelper } from "./git.js";
import { diagnosisReply, git, makeRepoWithCommit, useTempDirs, withDiagnoses } from "./test-utils.js";

const tempDir = useTempDirs();

const chunk: PlanChunk = {
  id: "002",
  title: "Add a",
  intent: "The a module.",
  files: ["src/a.mjs"],
  estLines: 3,
  dependsOn: [],
  verify: "node a.mjs",
  status: "pending",
  attempts: [],
  boilerplate: false,
};

describe("chunkCodeOutputSchema", () => {
  it("accepts the chunk's own files and rejects any other", () => {
    const schema = chunkCodeOutputSchema(chunk.files);
    expect(schema.safeParse({ files: [{ path: "src/a.mjs", content: "x\n" }] }).success).toBe(true);
    const result = schema.safeParse({ files: [{ path: "src/b.mjs", content: "x\n" }] });
    expect(result.error?.issues[0]?.message).toBe(
      "src/b.mjs isn't one of this chunk's files (src/a.mjs), a dependency manifest or a tool's config file",
    );
  });

  it("lets a chunk make its Python folders importable, but no others", () => {
    const schema = chunkCodeOutputSchema(["app/test/test_sum.py"]);
    const result = (path: string) => schema.safeParse({ files: [{ path, content: "" }] }).success;
    expect(result("app/test/__init__.py")).toBe(true);
    expect(result("app/__init__.py")).toBe(true);
    expect(result("lib/__init__.py")).toBe(false);
    expect(result("app/test/helpers.py")).toBe(false);
  });

  it("lets any chunk fix a tool's config file, but never an env file or one in a dot-folder", () => {
    const schema = chunkCodeOutputSchema(chunk.files);
    const file = (path: string) => schema.safeParse({ files: [{ path, content: "x\n" }] }).success;
    expect(file("next.config.ts")).toBe(true);
    expect(file("tsconfig.json")).toBe(true);
    expect(file("web/vite.config.ts")).toBe(true);
    expect(file(".env")).toBe(false);
    expect(file(".github/workflows/ci.yml")).toBe(false);
  });

  it("takes the chunker's diagnosis of a failure along with the files", () => {
    const schema = chunkCodeOutputSchema(chunk.files);
    const parsed = schema.parse({
      diagnosis: "next 15 crashes loading Google Fonts.",
      files: [{ path: "src/a.mjs", content: "x\n" }],
    });
    expect(parsed.diagnosis).toBe("next 15 crashes loading Google Fonts.");
  });

  it("lets any chunk add a dependency to a manifest, but never write a lockfile", () => {
    const schema = chunkCodeOutputSchema(chunk.files);
    const manifest = { path: "package.json", content: '{ "dependencies": { "socket.io-client": "^4.8.0" } }\n' };
    expect(schema.safeParse({ files: [{ path: "src/a.mjs", content: "x\n" }, manifest] }).success).toBe(true);
    expect(schema.safeParse({ files: [{ path: "server/requirements.txt", content: "flask\n" }] }).success).toBe(true);
    const lockfile = schema.safeParse({ files: [{ path: "package-lock.json", content: "{}\n" }] });
    expect(lockfile.error?.issues[0]?.message).toBe(
      "package-lock.json is updated by LarkCode from the dependency manifest: change only that",
    );
  });

  it("lets a just-in-time chunk change an existing program file to wire its code in", () => {
    const schema = chunkCodeOutputSchema(["src/a.mjs"], ["src/main.mjs"]);
    const file = (path: string) => ({ files: [{ path, content: "x" }] });

    expect(schema.safeParse(file("src/main.mjs")).success).toBe(true);
    expect(JSON.stringify(schema.safeParse(file("src/b.mjs")).error?.issues)).toContain(
      "src/b.mjs isn't one of this chunk's files (src/a.mjs), an existing program file, a dependency manifest or a tool's config file",
    );
  });
});

describe("rewriteChunk", () => {
  async function rewrite(sizes: number[], checks?: { build?: string[]; setup?: string[] }) {
    const root = await makeRepoWithCommit(await tempDir());
    const gitHelper = new GitHelper(root);
    const worktree = new CheckWorktree(gitHelper, { checks, env: { PATH: process.env.PATH ?? "" } });
    const chunker = scriptedProvider(
      withDiagnoses(sizes.map((n) => JSON.stringify({ files: [{ path: "src/a.mjs", content: `${n}\n`.repeat(n) }] }))),
    );
    const events: ChunkCodeEvent[] = [];
    try {
      const result = await rewriteChunk({
        chunker: chunker.provider,
        git: gitHelper,
        worktree,
        baseSha: git(root, "rev-parse", "HEAD"),
        input: {
          spec: "# Spec",
          conventions: "# Conventions",
          chunk,
          files: [{ path: "src/a.mjs", current: undefined, planned: "a\n" }],
          departures: "",
          budget: { targetMin: 1, targetMax: 10, boilerplateMax: 15 },
        },
        onProgress: (e) => events.push(e),
      }).catch((e: unknown) => e);
      return { root, result, events, chunker };
    } finally {
      await worktree.dispose();
    }
  }

  it("keeps an over-budget rewrite that builds, with a warning, rather than asking again", async () => {
    const { root, result, events, chunker } = await rewrite([20]);

    expect(typeof result).toBe("string");
    expect(git(root, "show", `${String(result)}:src/a.mjs`).split("\n")).toHaveLength(20);
    expect(events.map((e) => e.type)).toEqual(["chunk-rewriting", "chunk-building", "chunk-oversize"]);
    expect(events.at(-1)).toMatchObject({
      message: "Chunk 002 (20 lines, budget 10) is over the line budget, so it is bigger than usual.",
    });
    expect(chunker.requests).toHaveLength(1);
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("returns a rewrite within budget without a warning", async () => {
    const { result, events } = await rewrite([5]);
    expect(typeof result).toBe("string");
    expect(events.some((e) => e.type === "chunk-oversize")).toBe(false);
  });

  it("keeps the last attempt, marked as failing, when no rewrite builds, rather than stop", async () => {
    // The build fails once the chunk's file exists, so only the chunk is to blame.
    const failsWithChunk = "process.exit(require('fs').existsSync('src/a.mjs') ? 1 : 0)";
    const { root, result, events, chunker } = await rewrite([20, 5, 12], {
      build: [process.execPath, "-e", failsWithChunk],
    });
    expect(typeof result).toBe("string");
    expect(git(root, "show", `${String(result)}:src/a.mjs`).split("\n")).toHaveLength(12);
    // Three attempts, the second and third each after a diagnosis.
    expect(chunker.requests.map((r) => r.json?.name)).toEqual([
      "chunk_code",
      "fix_diagnosis",
      "chunk_code",
      "fix_diagnosis",
      "chunk_code",
    ]);
    const unchecked = events.find((e) => e.type === "chunk-unchecked");
    expect(unchecked).toMatchObject({
      message: expect.stringMatching(
        /^This chunk still fails its checks after 3 attempts, so LarkCode is showing the attempt that got furthest instead of stopping\. The build command .* failed \(exit code 1\)/,
      ),
    });
  });

  it("shows the attempt it has when the chunker can't answer a fix round, rather than stop", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const gitHelper = new GitHelper(root);
    const failsWithChunk = "process.exit(require('fs').existsSync('src/a.mjs') ? 1 : 0)";
    const worktree = new CheckWorktree(gitHelper, {
      checks: { build: [process.execPath, "-e", failsWithChunk] },
      env: { PATH: process.env.PATH ?? "" },
    });
    const cutOff = { text: "", finishReason: "length" as const };
    const chunker = scriptedProvider([
      JSON.stringify({ files: [{ path: "src/a.mjs", content: "a\n" }] }),
      diagnosisReply(),
      cutOff,
      cutOff,
      cutOff,
    ]);
    const events: ChunkCodeEvent[] = [];
    const notes: string[] = [];
    try {
      const result = await withActivity(
        (activity: Activity) => {
          if (activity.isNote) notes.push(activity.message);
        },
        () =>
          rewriteChunk({
            chunker: chunker.provider,
            git: gitHelper,
            worktree,
            baseSha: git(root, "rev-parse", "HEAD"),
            input: {
              spec: "# Spec",
              conventions: "# Conventions",
              chunk,
              files: [{ path: "src/a.mjs", current: undefined, planned: "a\n" }],
              departures: "",
              budget: { targetMin: 1, targetMax: 10, boilerplateMax: 15 },
            },
            onProgress: (e) => events.push(e),
          }),
      );

      expect(git(root, "show", `${result}:src/a.mjs`)).toBe("a");
      // The budget is a guide the chunker needn't recount: "at most" had thinking models recount to the output limit.
      expect(JSON.stringify(chunker.requests[0]?.messages)).toContain(
        "Line budget: up to about 10 lines added plus removed",
      );
      // The fix round's retries answered without thinking, after the first was cut off.
      expect(chunker.requests.map((r) => r.thinking)).toEqual([undefined, undefined, undefined, false, false]);
      expect(notes.at(-1)).toMatch(/^The chunker couldn't write a fix: .*cut off at the output limit/);
      expect(events.find((e) => e.type === "chunk-unchecked")).toMatchObject({
        message: expect.stringMatching(
          /^The chunker couldn't write a fix: [\s\S]*\nSo LarkCode is showing the attempt/,
        ),
      });
    } finally {
      await worktree.dispose();
    }
  });

  it("asks the chunker once to fix an install that already failed, and keeps the fix in the chunk", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const gitHelper = new GitHelper(root);
    // Setup fails until package.json pins versions that "resolve".
    const install =
      "process.exit(require('fs').existsSync('package.json') && require('./package.json').resolves ? 0 : 1)";
    const worktree = new CheckWorktree(gitHelper, {
      checks: { setup: [process.execPath, "-e", install] },
      env: { PATH: process.env.PATH ?? "" },
    });
    const code = { path: "src/a.mjs", content: "export const a = 1;\n" };
    const fixed = { path: "package.json", content: '{ "resolves": true }\n' };
    const chunker = scriptedProvider(
      withDiagnoses([JSON.stringify({ files: [code] }), JSON.stringify({ files: [code, fixed] })]),
    );
    const activity: Activity[] = [];
    try {
      const sha = await withActivity(
        (a) => activity.push(a),
        () =>
          rewriteChunk({
            chunker: chunker.provider,
            git: gitHelper,
            worktree,
            baseSha: git(root, "rev-parse", "HEAD"),
            input: {
              spec: "# Spec",
              conventions: "# Conventions",
              chunk,
              files: [{ path: "src/a.mjs", current: undefined, planned: "a\n" }],
              departures: "",
              budget: { targetMin: 1, targetMax: 10, boilerplateMax: 15 },
            },
            onProgress: () => {},
          }),
      );

      expect(git(root, "show", `${sha}:package.json`)).toBe('{ "resolves": true }');
      expect(chunker.requests).toHaveLength(3);
      expect(chunker.requests[2]?.messages.at(-1)?.content).toContain(
        "The project's setup command fails on the project as it is, before this chunk too",
      );
      const notes = activity.filter((a) => a.isNote).map((a) => a.message);
      expect(notes).toEqual([
        expect.stringMatching(
          /failed before this chunk too, so nothing could be built or tested\. I'm asking the chunker to fix the dependencies/,
        ),
        expect.stringMatching(/^The chunker's diagnosis: /),
      ]);
    } finally {
      await worktree.dispose();
    }
  });

  it("never keeps a chunk that imports a package its package.json doesn't list, even when the install can't run", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const gitHelper = new GitHelper(root);
    const baseSha = await gitHelper.commitFiles({
      base: "HEAD",
      files: [{ path: "package.json", content: '{ "dependencies": { "socket.io": "^4" } }\n' }],
      message: "manifest",
    });
    const worktree = new CheckWorktree(gitHelper, {
      checks: { setup: [process.execPath, "-e", "process.exit(1)"] },
      env: { PATH: process.env.PATH ?? "" },
    });
    const code = { path: "src/a.mjs", content: 'import { io } from "socket.io-client";\nexport const a = io;\n' };
    const manifest = {
      path: "package.json",
      content: '{ "dependencies": { "socket.io": "^4", "socket.io-client": "^4" } }\n',
    };
    const chunker = scriptedProvider(
      withDiagnoses([
        JSON.stringify({ files: [code] }),
        JSON.stringify({ files: [code] }),
        JSON.stringify({ files: [code, manifest] }),
      ]),
    );
    const activity: Activity[] = [];
    try {
      const sha = await withActivity(
        (a) => activity.push(a),
        () =>
          rewriteChunk({
            chunker: chunker.provider,
            git: gitHelper,
            worktree,
            baseSha,
            input: {
              spec: "# Spec",
              conventions: "# Conventions",
              chunk,
              files: [{ path: "src/a.mjs", current: undefined, planned: "a\n" }],
              departures: "",
              budget: { targetMin: 1, targetMax: 10, boilerplateMax: 15 },
            },
            onProgress: () => {},
          }),
      );

      expect(activity.filter((a) => a.isNote).map((a) => a.message)).toContainEqual(
        "Attempt 2 at this chunk isn't right yet: it uses `socket.io-client` without adding it to the dependencies. " +
          "I'm sending it back to the chunker with the details.",
      );
      expect(chunker.requests).toHaveLength(5);
      expect(chunker.requests[4]?.messages.at(-1)?.content).toContain(
        'src/a.mjs imports "socket.io-client", but package.json doesn\'t declare it',
      );
      expect(git(root, "show", `${sha}:package.json`)).toContain("socket.io-client");
    } finally {
      await worktree.dispose();
    }
  });

  it("blames the chunk for an install failure once an earlier attempt's install passed", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const gitHelper = new GitHelper(root);
    const fs = "const fs = require('fs');";
    const install = `${fs} process.exit(fs.existsSync('package.json') && fs.readFileSync('package.json', 'utf8') === '{}\\n' ? 0 : 1)`;
    const worktree = new CheckWorktree(gitHelper, {
      checks: { setup: [process.execPath, "-e", install], build: [process.execPath, "-e", "process.exit(1)"] },
      env: { PATH: process.env.PATH ?? "" },
    });
    const code = { path: "src/a.mjs", content: "export const a = 1;\n" };
    const fixed = { path: "package.json", content: "{}\n" };
    const broken = { path: "package.json", content: "{\n" };
    // 1: install fails as before; 2: fixes it, but the build fails; 3: breaks the fix; 4: keeps it, still no build.
    const chunker = scriptedProvider(
      withDiagnoses([[code], [code, fixed], [code, broken], [code, fixed]].map((files) => JSON.stringify({ files }))),
    );
    try {
      const result = await rewriteChunk({
        chunker: chunker.provider,
        git: gitHelper,
        worktree,
        baseSha: git(root, "rev-parse", "HEAD"),
        input: {
          spec: "# Spec",
          conventions: "# Conventions",
          chunk,
          files: [{ path: "src/a.mjs", current: undefined, planned: "a\n" }],
          departures: "",
          budget: { targetMin: 1, targetMax: 10, boilerplateMax: 15 },
        },
        onProgress: () => {},
      }).catch((e: unknown) => e);

      // Round 3's install failure isn't excused as the project's: it is sent back, and no attempt passes, so the
      // one that got furthest (round 2's, past the install) is kept.
      expect(typeof result).toBe("string");
      expect(git(root, "show", `${String(result)}:package.json`)).toBe("{}");
      expect(chunker.requests[4]?.messages.at(-1)?.content).toContain("Return corrected files");
      expect(chunker.requests).toHaveLength(5);
    } finally {
      await worktree.dispose();
    }
  });

  it("keeps the files a fix leaves out, so resending only the corrected file doesn't drop package.json", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const gitHelper = new GitHelper(root);
    const install = "process.exit(require('fs').existsSync('package.json') ? 0 : 1)";
    // The build passes once the code is fixed: only then is a.mjs's content "fixed".
    const build = "process.exit(require('fs').readFileSync('src/a.mjs', 'utf8').includes('fixed') ? 0 : 1)";
    const worktree = new CheckWorktree(gitHelper, {
      checks: { setup: [process.execPath, "-e", install], build: [process.execPath, "-e", build] },
      env: { PATH: process.env.PATH ?? "" },
    });
    const manifest = { path: "package.json", content: "{}\n" };
    // 1: the whole chunk, whose build fails; 2: only the corrected code file.
    const chunker = scriptedProvider(
      withDiagnoses(
        [
          [{ path: "src/a.mjs", content: "export const a = 1;\n" }, manifest],
          [{ path: "src/a.mjs", content: "export const a = 'fixed';\n" }],
        ].map((files) => JSON.stringify({ files })),
      ),
    );
    try {
      const result = await rewriteChunk({
        chunker: chunker.provider,
        git: gitHelper,
        worktree,
        baseSha: git(root, "rev-parse", "HEAD"),
        input: {
          spec: "# Spec",
          conventions: "# Conventions",
          chunk,
          files: [{ path: "src/a.mjs", current: undefined, planned: "a\n" }],
          departures: "",
          budget: { targetMin: 1, targetMax: 10, boilerplateMax: 15 },
        },
        onProgress: () => {},
      }).catch((e: unknown) => e);

      expect(typeof result).toBe("string");
      expect(git(root, "show", `${String(result)}:package.json`)).toBe("{}");
      expect(git(root, "show", `${String(result)}:src/a.mjs`)).toContain("fixed");
      expect(chunker.requests).toHaveLength(3);
      expect(chunker.requests[2]?.messages.at(-1)?.content).toContain(RETURN_FIXED_FILES);
    } finally {
      await worktree.dispose();
    }
  });

  it("sends a chunk that adds a package at an old major version back once, before running any check", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const gitHelper = new GitHelper(root);
    const runs: string[] = [];
    const worktree = new CheckWorktree(gitHelper, {
      checks: { build: [process.execPath, "-e", "process.exit(0)"] },
      env: { PATH: process.env.PATH ?? "" },
      onRun: async (run) => {
        runs.push(run.step);
      },
    });
    const code = { path: "src/a.mjs", content: "export const a = 1;\n" };
    const old = { path: "package.json", content: '{ "dependencies": { "next": "^15.1.0" } }\n' };
    const current = { path: "package.json", content: '{ "dependencies": { "next": "^16.5.3" } }\n' };
    const chunker = scriptedProvider(
      [
        [code, old],
        [code, current],
      ].map((files) => JSON.stringify({ files })),
    );
    const lookedUp: string[] = [];
    try {
      const result = await rewriteChunk({
        chunker: chunker.provider,
        git: gitHelper,
        worktree,
        baseSha: git(root, "rev-parse", "HEAD"),
        input: {
          spec: "# Spec",
          conventions: "# Conventions",
          chunk,
          files: [{ path: "src/a.mjs", current: undefined, planned: "a\n" }],
          departures: "",
          budget: { targetMin: 1, targetMax: 10, boilerplateMax: 15 },
        },
        latestVersion: async (registry, name) => {
          lookedUp.push(`${registry}:${name}`);
          return name === "next" ? "16.5.3" : undefined;
        },
        onProgress: () => {},
      }).catch((e: unknown) => e);

      expect(typeof result).toBe("string");
      expect(git(root, "show", `${String(result)}:package.json`)).toContain("^16.5.3");
      expect(chunker.requests).toHaveLength(2);
      expect(chunker.requests[1]?.messages.at(-1)?.content).toContain("next ^15.1.0 (newest 16.5.3)");
      // Asked once: the second answer is checked without another lookup, and the old one was never built.
      expect(lookedUp).toEqual(["npm:next"]);
      expect(runs).toEqual(["build"]);
    } finally {
      await worktree.dispose();
    }
  });

  describe("a crash inside a package", () => {
    const crashScript = (counter: string, passOnRun: number) =>
      "const fs = require('fs'); if (!fs.existsSync('src/a.mjs')) process.exit(0); " +
      `const f = ${JSON.stringify(counter)}; const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) + 1 : 1; ` +
      "fs.writeFileSync(f, String(n)); " +
      `if (n === ${passOnRun}) process.exit(0); ` +
      "console.error(\"TypeError: Cannot read properties of null (reading '1')\\n" +
      "    at /w/node_modules/next/dist/compiled/@next/font/dist/google/loader.js:122:78\\n" +
      '    at process.processTicksAndRejections (node:internal/process/task_queues:103:5)"); process.exit(1);';

    async function rewriteWithBuild(build: string, answers: number) {
      const root = await makeRepoWithCommit(await tempDir());
      const gitHelper = new GitHelper(root);
      const worktree = new CheckWorktree(gitHelper, {
        checks: { build: [process.execPath, "-e", build] },
        env: { PATH: process.env.PATH ?? "" },
      });
      const chunker = scriptedProvider(
        withDiagnoses(
          Array.from({ length: answers }, (_, i) =>
            JSON.stringify({ files: [{ path: "src/a.mjs", content: `export const a = ${i};\n` }] }),
          ),
          diagnosisReply("The crash is inside next's font loader, not in a.mjs.", "Upgrade next to 16."),
        ),
      );
      const notes: string[] = [];
      const events: ChunkCodeEvent[] = [];
      try {
        const result = await withActivity(
          (activity: Activity) => {
            if (activity.message !== undefined) notes.push(activity.message);
          },
          () =>
            rewriteChunk({
              chunker: chunker.provider,
              git: gitHelper,
              worktree,
              baseSha: git(root, "rev-parse", "HEAD"),
              input: {
                spec: "# Spec",
                conventions: "# Conventions",
                chunk,
                files: [{ path: "src/a.mjs", current: undefined, planned: "a\n" }],
                departures: "",
                budget: { targetMin: 1, targetMax: 10, boilerplateMax: 15 },
              },
              latestVersion: async (_registry, name) => (name === "next" ? "16.5.3" : undefined),
              onProgress: (e) => events.push(e),
            }),
        ).catch((e: unknown) => e);
        return { result, chunker, notes, events };
      } finally {
        await worktree.dispose();
      }
    }

    it("runs the checks once more, and keeps the chunk when the crash was a flake", async () => {
      const counter = join(await tempDir(), "runs");
      // Run 1 crashes; run 2, the second try, passes.
      const { result, chunker, notes } = await rewriteWithBuild(crashScript(counter, 2), 1);

      expect(typeof result).toBe("string");
      expect(chunker.requests).toHaveLength(1);
      expect(notes.join("\n")).toContain("crashed inside next the first time but passed when run again");
    });

    it("tells the chunker the package is at fault, then stops asking when the same crash comes back", async () => {
      const counter = join(await tempDir(), "runs");
      const { result, chunker, events, notes } = await rewriteWithBuild(crashScript(counter, 0), 3);

      // The attempt is kept, marked as failing, for the user to have fixed.
      expect(typeof result).toBe("string");
      const message = events.find((e) => e.type === "chunk-unchecked")?.message ?? "";
      expect(message).toContain("The build crashes inside the package next, not in this chunk's code");
      expect(message).toContain("Rewriting the code didn't change it, so LarkCode stopped.");
      expect(message).toContain("Ask in the chat to fix it");
      // The fix said what it found before changing anything, and the user sees it.
      expect(notes).toContain(
        "The chunker's diagnosis: The crash is inside next's font loader, not in a.mjs. The fix: Upgrade next to 16.",
      );
      // Two answers, not three: the third round would only have rewritten code that isn't at fault.
      expect(chunker.requests.filter((r) => r.json?.name === "chunk_code")).toHaveLength(2);
      expect(chunker.requests[2]?.messages.at(-1)?.content).toContain(
        "If the chunk's code uses next the documented way, the fault is in the package",
      );
    });
  });

  it("asks for an install fix only once, then keeps the chunk with the failure reported", async () => {
    const { result, events, chunker } = await rewrite([5, 5, 5], {
      setup: [process.execPath, "-e", "process.exit(1)"],
    });

    expect(typeof result).toBe("string");
    expect(chunker.requests).toHaveLength(3);
    expect(events.at(-1)).toMatchObject({ type: "chunk-preexisting-failure" });
  });

  it("keeps the first rewrite when the build already failed the same way before it", async () => {
    const { result, events, chunker } = await rewrite([5, 5], { build: [process.execPath, "-e", "process.exit(1)"] });

    expect(typeof result).toBe("string");
    expect(chunker.requests).toHaveLength(1);
    expect(events.map((e) => e.type)).toEqual(["chunk-rewriting", "chunk-building", "chunk-preexisting-failure"]);
  });
});
