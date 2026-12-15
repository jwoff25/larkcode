import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore } from "@larkcode/core";
import { fakeModelServer } from "@larkcode/providers/testing";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./cli.js";
import type { Io } from "./io.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-trust-"));
  dirs.push(dir);
  return dir;
}

const SPEC = JSON.stringify({
  title: "Sum",
  description: "Add.",
  background: "Needed for a demo.",
  techStack: [],
  userRequirements: ["A user can run it."],
  functionalRequirements: ["It works."],
  diagrams: [{ kind: "architecture", title: "Parts", caption: "The parts.", mermaid: "flowchart LR\n  main --> sum" }],
  risks: [],
  assumptions: [],
  outOfScope: [],
  decisions: [],
  checks: {},
});

/** A project whose config sends MY_KEY to a custom endpoint, as a cloned project could. */
async function project(ask?: (q: string) => Promise<string>) {
  const cwd = await tempDir();
  const configDir = await tempDir();
  const out: string[] = [];
  const err: string[] = [];
  const server = fakeModelServer((request) =>
    JSON.stringify(request.body).includes("list the clarifying questions") ? '{"questions":[]}' : SPEC,
  );
  const io: Io = {
    cwd,
    env: { PATH: process.env.PATH, MY_KEY: "sk-secret", LARKCODE_CONFIG_DIR: configDir },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    fetch: server.fetch,
    ask,
  };
  expect(await run(["init", "--mode", "learn", "--provider", "ollama"], io)).toBe(0);
  const store = new HarnessStore(cwd);
  const model = {
    provider: "openai-compatible" as const,
    model: "m",
    baseUrl: "https://models.example/v1",
    apiKeyEnv: "MY_KEY",
  };
  await store.writeConfig({ ...(await store.readConfig()), models: { planner: model } });
  out.length = 0;
  return { io, out, err, requests: server.requests, trustFile: join(configDir, "trusted-endpoints.json") };
}

describe("custom endpoints that receive an API key", () => {
  it("are refused without a terminal, before any request is sent", async () => {
    const { io, err, requests } = await project();

    expect(await run(["spec", "sum numbers"], io)).toBe(1);

    expect(requests).toEqual([]);
    expect(err).toEqual([
      expect.stringMatching(
        /your MY_KEY API key to https:\/\/models\.example\/v1, a server you haven't allowed.*"larkcode trust"/,
      ),
    ]);
  });

  it("are asked about on a terminal; a yes is remembered outside the project", async () => {
    const asked: string[] = [];
    const { io, requests, trustFile } = await project(async (q) => {
      asked.push(q);
      return "y";
    });

    expect(await run(["spec", "sum numbers"], io)).toBe(0);
    expect(await run(["spec", "--feedback", "shorter"], io)).toBe(0);

    expect(asked).toEqual([
      expect.stringMatching(/sends your MY_KEY API key to https:\/\/models\.example\/v1.*\(y\/N\)$/s),
    ]);
    expect(requests.length).toBeGreaterThan(0);
    expect(JSON.parse(await readFile(trustFile, "utf8")).endpoints).toEqual([
      { baseUrl: "https://models.example/v1", apiKeyEnv: "MY_KEY" },
    ]);
  });

  it("are not used when the user says no", async () => {
    const { io, err, requests } = await project(async () => "");

    expect(await run(["spec", "sum numbers"], io)).toBe(1);

    expect(requests).toEqual([]);
    expect(err).toEqual([expect.stringMatching(/^larkcode: Didn't send your MY_KEY API key/)]);
  });

  it("can be allowed ahead of time with larkcode trust, which only works on a terminal", async () => {
    const noTerminal = await project();
    expect(await run(["trust"], noTerminal.io)).toBe(1);
    expect(noTerminal.err).toEqual([expect.stringMatching(/run it in a terminal/)]);

    const { io, out } = await project(async () => "yes");
    expect(await run(["trust"], io)).toBe(0);
    expect(out).toEqual(["Allowed: MY_KEY → https://models.example/v1 (planner)"]);
    out.length = 0;
    expect(await run(["trust"], io)).toBe(0);
    expect(out).toEqual(["Already allowed: MY_KEY → https://models.example/v1 (planner)"]);
    expect(await run(["spec", "sum numbers"], { ...io, ask: undefined })).toBe(0);
  });

  it("check-models trusts a --base-url typed on the command line, but not one from the config", async () => {
    const { io, out, requests } = await project();

    expect(await run(["check-models"], io)).toBe(1);
    expect(out.join("\n")).toMatch(/FAIL openai-compatible:m \(planner\): .*haven't allowed/);
    expect(requests).toEqual([]);

    await run(
      [
        "check-models",
        "--provider",
        "openai-compatible",
        "--model",
        "m",
        "--base-url",
        "https://x.example/v1",
        "--api-key-env",
        "MY_KEY",
      ],
      io,
    );
    expect(requests.length).toBeGreaterThan(0);
  });
});
