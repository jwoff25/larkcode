import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore } from "@larkcode/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Io, run } from "./cli.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function project(): Promise<{ io: Io; out: string[] }> {
  const cwd = await mkdtemp(join(tmpdir(), "larkcode-usage-"));
  dirs.push(cwd);
  const out: string[] = [];
  const io: Io = { cwd, env: {}, out: (l) => out.push(l), err: () => {} };
  await run(["init"], io);
  out.length = 0;
  return { io, out };
}

describe("larkcode usage", () => {
  it("says when nothing is logged yet", async () => {
    const { io, out } = await project();

    expect(await run(["usage"], io)).toBe(0);
    expect(out).toEqual(["No model calls are logged for this project yet."]);
  });

  it("shows each role's calls and tokens, with the share the cache served, then the total", async () => {
    const { io, out } = await project();
    const store = new HarnessStore(io.cwd);
    const base = { ts: "2026-12-18T09:30:00.000Z", type: "model-call", name: "x", ms: 1, outcome: "ok" } as const;
    await store.appendLog({
      ...base,
      role: "chunker",
      inputTokens: 20_000,
      cacheReadTokens: 15_000,
      outputTokens: 4000,
    });
    await store.appendLog({ ...base, role: "explainer", inputTokens: 900, outputTokens: 1500 });

    expect(await run(["usage"], io)).toBe(0);
    expect(out).toEqual([
      "Tokens used since 2026-12-18 09:30 (from .harness/log.jsonl):",
      "  chunker     1 call, 20k in (75% cached), 4k out",
      "  explainer   1 call, 900 in, 1.5k out",
      "  total       2 calls, 20.9k in (72% cached), 5.5k out",
    ]);
  });
});
