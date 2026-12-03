import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LarkCodeError, scrubEnv, UserKeyStore } from "@larkcode/core";
import { type Config, defaultConfig } from "@larkcode/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiKeyStore, type KeyCipher } from "./api-key-store.js";
import { createApiKeyHandlers, createLayoutFileHandlers, modelEnv } from "./app-settings.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-settings-"));
  dirs.push(dir);
  return dir;
}

const plainCipher: KeyCipher = {
  isAvailable: () => true,
  encrypt: (text) => Buffer.from(text, "utf8"),
  decrypt: (data) => data.toString("utf8"),
};

async function keyStore(): Promise<ApiKeyStore> {
  return new ApiKeyStore(join(await tempDir(), "keys.json"), plainCipher, vi.fn());
}

/** Keys saved with `larkcode keys set`, in a folder of their own. */
async function cliKeyStore(): Promise<UserKeyStore> {
  return new UserKeyStore(join(await tempDir(), "keys.json"));
}

describe("API key handlers", () => {
  it("lists the default variables, the project's and the saved ones, with where each is set", async () => {
    const keys = await keyStore();
    await keys.save("OLD_PROJECT_TOKEN", "t");
    const cliKeys = await cliKeyStore();
    await cliKeys.save("ANTHROPIC_API_KEY", "sk-cli");
    await cliKeys.save("CLI_ONLY_TOKEN", "t");
    const config: Config = {
      ...defaultConfig(),
      models: { planner: { provider: "anthropic", model: "claude-x", apiKeyEnv: "WORK_ANTHROPIC_KEY" } },
    };
    const handlers = createApiKeyHandlers({
      keys,
      cliKeys,
      baseEnv: { OPENAI_API_KEY: "sk-env", ANTHROPIC_API_KEY: " " },
      projectConfig: async () => config,
    });

    const view = await handlers["app.listApiKeys"]({});

    expect(view.canSave).toBe(true);
    expect(view.keys).toEqual([
      { name: "ANTHROPIC_API_KEY", saved: false, inEnvironment: false, inKeysFile: true },
      { name: "OPENAI_API_KEY", saved: false, inEnvironment: true, inKeysFile: false },
      { name: "GOOGLE_GENERATIVE_AI_API_KEY", saved: false, inEnvironment: false, inKeysFile: false },
      { name: "DEEPSEEK_API_KEY", saved: false, inEnvironment: false, inKeysFile: false },
      { name: "DASHSCOPE_API_KEY", saved: false, inEnvironment: false, inKeysFile: false },
      { name: "ALIBABA_TOKEN_PLAN_API_KEY", saved: false, inEnvironment: false, inKeysFile: false },
      { name: "MOONSHOT_API_KEY", saved: false, inEnvironment: false, inKeysFile: false },
      { name: "ZAI_API_KEY", saved: false, inEnvironment: false, inKeysFile: false },
      { name: "MINIMAX_API_KEY", saved: false, inEnvironment: false, inKeysFile: false },
      { name: "CLI_ONLY_TOKEN", saved: false, inEnvironment: false, inKeysFile: true },
      { name: "OLD_PROJECT_TOKEN", saved: true, inEnvironment: false, inKeysFile: false },
      { name: "WORK_ANTHROPIC_KEY", saved: false, inEnvironment: false, inKeysFile: false },
    ]);
  });

  it("saves and removes keys without ever returning a value", async () => {
    const keys = await keyStore();
    const handlers = createApiKeyHandlers({
      keys,
      cliKeys: await cliKeyStore(),
      baseEnv: {},
      projectConfig: async () => undefined,
    });

    const saved = await handlers["app.saveApiKey"]({ name: "ANTHROPIC_API_KEY", value: "sk-ant-secret" });
    expect(saved.keys[0]).toEqual({ name: "ANTHROPIC_API_KEY", saved: true, inEnvironment: false, inKeysFile: false });
    expect(JSON.stringify(saved)).not.toContain("sk-ant-secret");

    const removed = await handlers["app.removeApiKey"]({ name: "ANTHROPIC_API_KEY" });
    expect(removed.keys[0]?.saved).toBe(false);
  });

  it("gives models the app's saved keys first, then the environment's, then those saved with larkcode keys", async () => {
    const keys = await keyStore();
    await keys.save("OPENAI_API_KEY", "from-app");
    const cliKeys = await cliKeyStore();
    await cliKeys.save("OPENAI_API_KEY", "from-cli");
    await cliKeys.save("ANTHROPIC_API_KEY", "from-cli");
    await cliKeys.save("GOOGLE_GENERATIVE_AI_API_KEY", "from-cli");
    const env = { OPENAI_API_KEY: "from-shell", ANTHROPIC_API_KEY: "from-shell", PATH: "/bin" };
    expect(await modelEnv(env, keys, cliKeys)).toEqual({
      OPENAI_API_KEY: "from-app",
      ANTHROPIC_API_KEY: "from-shell",
      GOOGLE_GENERATIVE_AI_API_KEY: "from-cli",
      PATH: "/bin",
    });
  });

  it("keeps every saved key away from check commands", async () => {
    const keys = await keyStore();
    const names = ["ANTHROPIC_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "WORK_ANTHROPIC_KEY", "OLLAMA_PROXY_TOKEN"];
    for (const name of names) await keys.save(name, `value-of-${name}`);

    const cliKeys = await cliKeyStore();
    await cliKeys.save("OPENAI_API_KEY", "from-cli");
    const checkEnv = scrubEnv(await modelEnv({ PATH: "/bin" }, keys, cliKeys));

    expect(checkEnv).toEqual({ PATH: "/bin" });
  });
});

describe("layout file handlers", () => {
  const dock = { grid: { root: { type: "branch" } }, panels: { changes: { id: "changes" } } };

  it("exports a named layout to the chosen file and imports it back", async () => {
    const dir = await tempDir();
    const target = join(dir, "mine.json");
    const chooseSavePath = vi.fn(async () => target);
    const handlers = createLayoutFileHandlers({ chooseSavePath, chooseOpenPath: async () => target });

    expect(await handlers["app.exportLayout"]({ name: "Two Screens!", dock })).toEqual({ path: target });
    expect(chooseSavePath).toHaveBeenCalledWith("two-screens.larkcode-layout.json");
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({ larkcodeLayout: 1, name: "Two Screens!", dock });
    expect(await handlers["app.importLayout"]({})).toEqual({ larkcodeLayout: 1, name: "Two Screens!", dock });
  });

  it("does nothing when the user cancels either dialog", async () => {
    const handlers = createLayoutFileHandlers({
      chooseSavePath: async () => undefined,
      chooseOpenPath: async () => undefined,
    });
    expect(await handlers["app.exportLayout"]({ name: "x", dock })).toEqual({ path: null });
    expect(await handlers["app.importLayout"]({})).toBeNull();
  });

  it.each([
    ["not JSON", "{ nope"],
    ["the wrong shape", JSON.stringify({ name: "x", dock })],
    ["too big", JSON.stringify({ larkcodeLayout: 1, name: "x", dock: { pad: "x".repeat(300_000) } })],
  ])("refuses a file that is %s", async (_label, text) => {
    const file = join(await tempDir(), "layout.json");
    await writeFile(file, text);
    const handlers = createLayoutFileHandlers({
      chooseSavePath: async () => undefined,
      chooseOpenPath: async () => file,
    });
    await expect(handlers["app.importLayout"]({})).rejects.toThrow(LarkCodeError);
  });
});
