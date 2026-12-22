import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DIAGNOSE_ONLY, diagnoseFailure, diagnosisIssue, FIX_LOOK_FOCUS } from "./fix-diagnosis.js";
import { GitHelper } from "./git.js";
import { commitSource, ProjectExplorer } from "./project-tools.js";
import type { RolePrompt } from "./roles.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

/** A fix round's prompt: the request and the failure it is asked to fix. */
const fixPrompt: RolePrompt<{ error: string }, { files: string[] }> = {
  role: "chunker",
  name: "chunk_code",
  system: "You write chunks.",
  schema: z.strictObject({ files: z.array(z.string()) }),
  render: ({ error }) => [{ role: "user", content: `Write src/server.ts.\n\nThat chunk failed: ${error}` }],
};

const ERROR = "src/server.ts(3,28): error TS2307: Cannot find module '@/rooms/engine'";

async function projectWithAlias() {
  const root = await makeRepoWithCommit(await tempDir());
  await mkdir(join(root, "src", "lib", "rooms"), { recursive: true });
  await writeFile(join(root, "tsconfig.json"), '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }\n');
  await writeFile(join(root, "src", "lib", "rooms", "engine.ts"), "export class Engine {}\n");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "code");
  const helper = new GitHelper(root);
  const sha = git(root, "rev-parse", "HEAD");
  return new ProjectExplorer(commitSource(helper, sha, await helper.listFilesAt(sha)), { isComplete: false });
}

const readCall = (path: string) => ({ tool: "read" as const, path, pattern: "", startLine: 0, endLine: 0 });

describe("diagnoseFailure", () => {
  it("looks at the project again with the error in hand, then says what's wrong", async () => {
    const explorer = await projectWithAlias();
    // The step's first look, before anything failed, read nothing.
    await explorer.explore(async () => ({ tools: [], say: "" }), { role: "chunker", messages: [] });
    expect(explorer.shouldExplore("chunker")).toBe(false);
    const chunker = scriptedProvider([
      // The fix round's look follows the error to the alias.
      JSON.stringify({ tools: [readCall("tsconfig.json")], say: "Checking the @ alias." }),
      JSON.stringify({ tools: [], say: "" }),
      JSON.stringify({
        cause: "@/* maps to src/*, so @/rooms/engine points at src/rooms, but the engine is in src/lib/rooms.",
        fix: "Import from @/lib/rooms/engine in src/server.ts.",
      }),
    ]);

    const diagnosis = await diagnoseFailure(chunker.provider, fixPrompt, { error: ERROR }, { explorer });

    expect(diagnosis?.fix).toBe("Import from @/lib/rooms/engine in src/server.ts.");
    const [look, , diagnose] = chunker.requests;
    expect(look?.json?.name).toBe("explore");
    expect(look?.messages.at(-1)?.content).toContain(ERROR);
    expect(look?.messages.at(-1)?.content).toContain(FIX_LOOK_FOCUS);
    expect(diagnose?.json?.name).toBe("fix_diagnosis");
    expect(diagnose?.messages.at(-1)?.content).toContain(DIAGNOSE_ONLY);
    expect(diagnose?.messages.at(-1)?.content).toContain('"@/*": ["./src/*"]');
    expect(diagnosisIssue(diagnosis ?? { cause: "", fix: "" })).toMatch(
      /^Your diagnosis, from the error and the files you looked at: @\/\* maps to src\/\*.* The fix: Import from @\/lib/,
    );
  });

  it("goes on without a diagnosis when the model can't give one", async () => {
    const chunker = scriptedProvider(["not json", "still not", "nope"]);

    expect(await diagnoseFailure(chunker.provider, fixPrompt, { error: ERROR }, {})).toBeUndefined();
    expect(chunker.requests).toHaveLength(3);
  });
});
