import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";

/** A fresh temp directory per call, removed after the test, by its real path: macOS's and Windows's can be behind links. */
export function useTempDirs(): () => Promise<string> {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
  });
  return async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "larkcode-")));
    dirs.push(dir);
    return dir;
  };
}

/** Runs git synchronously in `cwd` and returns stdout without the trailing newline. Test-only. */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();
}

/** Turns `root` into a repository with a configured identity and one commit containing README.md. */
export async function makeRepoWithCommit(root: string): Promise<string> {
  git(root, "init", "--quiet");
  git(root, "config", "user.name", "Test User");
  git(root, "config", "user.email", "test@example.com");
  await writeFile(join(root, "README.md"), "# demo\n");
  git(root, "add", "README.md");
  git(root, "commit", "--quiet", "-m", "first");
  return root;
}

/** A spec draft as the planner would return it, with checks that run `node` scripts from the project. */
export function specDraftFixture(checks: Record<string, string[]> = {}): Record<string, unknown> {
  return {
    title: "Word counter",
    description: "A command that counts the words in a text file.",
    background: "Writers want a quick word count without opening an editor.",
    existingStack: "",
    techStack: [{ area: "Runtime", choice: "Node.js", reason: "Already installed with the project." }],
    userRequirements: ["A user can count the words in a file from the terminal."],
    functionalRequirements: ["Words are runs of characters between whitespace.", "A missing file is an error."],
    diagrams: [
      {
        kind: "architecture",
        title: "Word counter parts",
        caption: "The CLI reads the file and passes its text to countWords.",
        mermaid: 'flowchart LR\n  cli["CLI"] -->|file text| count["countWords"]',
      },
    ],
    risks: [{ risk: "Huge files", mitigation: "Out of scope for now; files are read whole." }],
    assumptions: ["Words are separated by whitespace."],
    outOfScope: ["Unicode word boundaries"],
    decisions: [{ decision: "No dependencies", reason: "The task is small." }],
    checks,
  };
}

/** A 1×1 PNG, base64-encoded, for attachment tests. */
export const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** One request the fake GitHub saw. */
export interface SeenRequest {
  method: string;
  path: string;
  auth: string | null;
  body: unknown;
}

/**
 * A fake GitHub API: `routes` maps "METHOD /path" (with the query) to a JSON body, or to [status, body]. Unknown
 * routes answer 404.
 */
export function fakeGitHub(routes: Record<string, unknown>) {
  const seen: SeenRequest[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = `${url.pathname}${url.search}`;
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    seen.push({
      method,
      path,
      auth: headers.get("authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const route = routes[`${method} ${path}`];
    const [status, body] = Array.isArray(route) && typeof route[0] === "number" ? route : [route ? 200 : 404, route];
    return new Response(JSON.stringify(body ?? { message: "Not Found" }), { status: status as number });
  }) as typeof fetch;
  return { fetch: fakeFetch, seen };
}

/** A chunker's diagnosis of a failed check (see `fix-diagnosis.ts`), as a scripted reply. */
export function diagnosisReply(
  cause = "The build fails because of src/a.mjs.",
  fix = "Change src/a.mjs so the build passes.",
): string {
  return JSON.stringify({ cause, fix });
}

/**
 * A chunker's scripted replies for a chunk and its fix rounds: each fix round first diagnoses the failure, so a
 * diagnosis goes before every reply after the first.
 */
export function withDiagnoses<T>(replies: readonly T[], diagnosis: string = diagnosisReply()): (T | string)[] {
  return replies.flatMap((reply, i) => (i === 0 ? [reply] : [diagnosis, reply]));
}
