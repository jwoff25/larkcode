import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeChatGpt } from "@larkcode/providers/testing";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./cli.js";
import type { Io } from "./io.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-chatgpt-"));
  dirs.push(dir);
  return dir;
}

async function cli() {
  const [cwd, configDir] = await Promise.all([tempDir(), tempDir()]);
  const server = fakeChatGpt();
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    cwd,
    env: { LARKCODE_CONFIG_DIR: configDir, PATH: process.env.PATH },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    fetch: server.fetch,
    openBrowser: server.openBrowser,
  };
  return { io, out, err, server };
}

describe("larkcode chatgpt", () => {
  it("signs in, lists the plan's models and signs out", async () => {
    const { io, out } = await cli();
    await run(["chatgpt"], io);
    expect(out.join("\n")).toMatch(/not signed in/);

    expect(await run(["chatgpt", "signin"], io)).toBe(0);
    expect(out).toContain("Signed in to ChatGPT as jo@example.com.");
    expect(out.join("\n")).toContain("https://chatgpt.com/settings/usage");
    expect(out.join("\n")).not.toMatch(/access-1|refresh-1/);

    await run(["chatgpt", "models"], io);
    expect(out).toContain("gpt-6.2-sol  GPT-6.2 Sol");

    await run(["chatgpt", "signout"], io);
    expect(out.at(-1)).toBe("Signed out of ChatGPT.");
  });

  it("starts a project on the plan when it is the only thing signed in to", async () => {
    const { io, out } = await cli();
    await run(["chatgpt", "signin"], io);
    expect(await run(["init"], io)).toBe(0);
    expect(out.join("\n")).toContain("chatgpt:gpt-6.2-sol for every role");
  });

  it("has doctor say when a project needs the sign-in", async () => {
    const { io, out } = await cli();
    await run(["init", "--provider", "chatgpt"], io);
    expect(out.join("\n")).toContain('Run "larkcode chatgpt signin"');
    expect(await run(["doctor"], io)).toBe(1);
    expect(out.join("\n")).toMatch(/use your ChatGPT plan, and you aren't signed in/);

    await run(["chatgpt", "signin"], io);
    expect(await run(["doctor"], io)).toBe(0);
    expect(out.join("\n")).toContain("chatgpt (signed in)");
  });

  it("runs a project's models on the plan", async () => {
    const { io, out, server } = await cli();
    await run(["chatgpt", "signin"], io);
    await run(["check-models", "--provider", "chatgpt", "--model", "gpt-6.2-sol"], io);
    // The fake answers "ok", which isn't a plan; what matters is that the sign-in reached the API.
    expect(out.join("\n")).toMatch(/FAIL chatgpt:gpt-6\.2-sol: .*no valid output/);
    const request = server.requests.find((r) => r.url.endsWith("/responses"));
    expect(request?.headers.get("authorization")).toBe("Bearer access-1");
  });

  it("refuses an action it doesn't know", async () => {
    const { io, err } = await cli();
    expect(await run(["chatgpt", "login"], io)).toBe(1);
    expect(err[0]).toMatch(/Use signin, signout or models/);
  });
});
