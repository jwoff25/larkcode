import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore, projectStateDir, UserKeyStore } from "@larkcode/core";
import { DEFAULT_SETUP_MODELS, SetupProviderSchema } from "@larkcode/schema";
import { afterEach, describe, expect, it } from "vitest";
import { type Io, run } from "./cli.js";
import { type DoctorProbe, doctorChecks, findOnPath } from "./doctor-commands.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-setup-"));
  dirs.push(dir);
  return dir;
}

/** A project folder and a separate user config folder, so saved keys never leak between tests. */
async function harness(env: Record<string, string> = {}) {
  const cwd = await tempDir();
  const configDir = await tempDir();
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    cwd,
    env: { PATH: process.env.PATH, LARKCODE_CONFIG_DIR: configDir, ...env },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  };
  return { io, out, err, keys: new UserKeyStore(join(configDir, "keys.json")) };
}

/** Answers questions in order and records them. */
function scripted(answers: string[]) {
  const asked: string[] = [];
  return {
    asked,
    ask: async (question: string) => {
      asked.push(question);
      return answers.shift() ?? "";
    },
  };
}

const models = async (cwd: string) => (await new HarnessStore(cwd).readConfig()).models;

describe("larkcode init: picking models", () => {
  it("uses the first provider with a key when there is no terminal", async () => {
    const { io, out } = await harness({ OPENAI_API_KEY: "sk-o", GOOGLE_GENERATIVE_AI_API_KEY: "g" });
    expect(await run(["init"], io)).toBe(0);
    expect((await models(io.cwd)).planner).toEqual({ provider: "openai", model: DEFAULT_SETUP_MODELS.openai });
    expect((await models(io.cwd)).quizmaster).toEqual({ provider: "openai", model: DEFAULT_SETUP_MODELS.openai });
    expect(out).toContain(
      `Models: openai:${DEFAULT_SETUP_MODELS.openai} for every role (change them with "larkcode models", or in the desktop app's Settings)`,
    );
    expect(out.at(-1)).toBe('Next: larkcode spec "what you want to build"');
  });

  it("finds a key saved with larkcode keys", async () => {
    const { io, keys } = await harness();
    await keys.save("ANTHROPIC_API_KEY", "sk-ant");
    expect(await run(["init"], io)).toBe(0);
    expect((await models(io.cwd)).planner?.provider).toBe("anthropic");
  });

  it("leaves models empty without a key, and says what to do", async () => {
    const { io, out } = await harness();
    expect(await run(["init"], io)).toBe(0);
    expect(await models(io.cwd)).toEqual({});
    expect(out).toContainEqual(
      expect.stringMatching(/^No API key or ChatGPT sign-in was found.*"larkcode keys set anthropic"/),
    );
  });

  it("takes --provider and --model, and says when the key is missing", async () => {
    const { io, out } = await harness();
    expect(await run(["init", "--provider", "google", "--model", "gemini-x"], io)).toBe(0);
    expect((await models(io.cwd)).explainer).toEqual({ provider: "google", model: "gemini-x" });
    expect(out).toContain(
      `GOOGLE_GENERATIVE_AI_API_KEY isn't set yet. Save it with "larkcode keys set GOOGLE_GENERATIVE_AI_API_KEY" before you start.`,
    );
  });

  it("finds a Chinese provider's key and starts every role on its default model", async () => {
    const { io } = await harness({ DEEPSEEK_API_KEY: "sk-ds" });
    expect(await run(["init"], io)).toBe(0);
    expect((await models(io.cwd)).planner).toEqual({ provider: "deepseek", model: DEFAULT_SETUP_MODELS.deepseek });
  });

  it("asks for the region on a terminal when the chosen provider has a China platform", async () => {
    const { io } = await harness();
    const order = SetupProviderSchema.options;
    const { asked, ask } = scripted(["1", String(order.indexOf("minimax") + 1), "2"]);
    expect(await run(["init"], { ...io, ask })).toBe(0);
    expect(asked[2]).toMatch(
      /^Where is your MiniMax account\?\n {2}1\) Global.*\n {2}2\) Mainland China \(https:\/\/api\.minimax\.cn\/v1\)/,
    );
    expect((await models(io.cwd)).planner).toEqual({
      provider: "minimax",
      model: DEFAULT_SETUP_MODELS.minimax,
      baseUrl: "https://api.minimax.cn/v1",
    });
  });

  it("sets up Alibaba's Token Plan with its own key variable, which keys set saves by provider name", async () => {
    const { io, keys } = await harness();
    const readStdin = async () => "sk-sp-plan\n";
    expect(await run(["keys", "set", "alibaba-token-plan"], { ...io, readStdin })).toBe(0);
    expect(await keys.read()).toEqual({ ALIBABA_TOKEN_PLAN_API_KEY: "sk-sp-plan" });

    expect(await run(["init", "--provider", "alibaba-token-plan", "--model", "deepseek-v4-pro"], io)).toBe(0);
    expect((await models(io.cwd)).planner).toEqual({ provider: "alibaba-token-plan", model: "deepseek-v4-pro" });
  });

  it("points every role at the provider's China endpoint with --region china", async () => {
    const { io, out } = await harness({ MOONSHOT_API_KEY: "sk-kimi" });
    expect(await run(["init", "--provider", "kimi", "--region", "china"], io)).toBe(0);
    expect((await models(io.cwd)).reconciler).toEqual({
      provider: "kimi",
      model: DEFAULT_SETUP_MODELS.kimi,
      baseUrl: "https://api.moonshot.cn/v1",
    });
    expect(out.join("\n")).not.toMatch(/isn't set yet/);
  });

  it.each([
    [
      ["init", "--provider", "openai-compatible"],
      /The provider must be one of anthropic, openai, chatgpt, google, deepseek, qwen, alibaba-token-plan, kimi, glm, minimax, ollama/,
    ],
    [["init", "--model", "m"], /Name a provider first/],
    [["init", "--provider", "openai", "--model", ""], /--model can't be empty/],
    [["init", "--provider", "deepseek", "--region", "china"], /deepseek has one endpoint for everyone/],
    [["init", "--provider", "qwen", "--region", "mars"], /--region must be one of global, china/],
    [["init", "--region", "china"], /Name a provider first/],
  ])("refuses %j without creating anything", async (argv, message) => {
    const { io, err } = await harness();
    expect(await run(argv, io)).toBe(1);
    expect(err[0]).toMatch(message);
    expect(await new HarnessStore(io.cwd).exists()).toBe(false);
  });

  it("asks for the mode and provider on a terminal, offering providers with a key first", async () => {
    const { io } = await harness({ GOOGLE_GENERATIVE_AI_API_KEY: "g" });
    const { asked, ask } = scripted(["2", ""]);
    expect(await run(["init"], { ...io, ask })).toBe(0);

    expect(asked[0]).toMatch(/^How should LarkCode explain things\?\n {2}1\) learn: .*\n {2}2\) pro: /);
    expect(asked[1]).toMatch(/^Which models should LarkCode use\?.*\n {2}1\) Google \(Gemini\): .*, key found\n/);
    const config = await new HarnessStore(io.cwd).readConfig();
    expect(config.mode).toBe("pro");
    expect(config.models.planner?.provider).toBe("google");
  });

  it("doesn't ask about what the flags already say", async () => {
    const { io } = await harness();
    const { asked, ask } = scripted([]);
    expect(await run(["init", "--mode", "custom", "--provider", "ollama"], { ...io, ask })).toBe(0);
    expect(asked).toEqual([]);
  });

  it("refuses a project that is set up already before asking anything", async () => {
    const { io } = await harness();
    expect(await run(["init", "--provider", "ollama"], io)).toBe(0);
    const { asked, ask } = scripted([]);
    expect(await run(["init"], { ...io, ask })).toBe(1);
    expect(asked).toEqual([]);
  });

  it("offers to save a missing key without showing it, and saves it outside the project", async () => {
    const { io, out, keys } = await harness();
    const secretQuestions: string[] = [];
    const askSecret = async (question: string) => {
      secretQuestions.push(question);
      return " sk-ant-typed ";
    };
    expect(await run(["init", "--mode", "pro", "--provider", "anthropic"], { ...io, askSecret })).toBe(0);

    expect(secretQuestions).toEqual([expect.stringMatching(/^Paste your ANTHROPIC_API_KEY .*input is hidden/)]);
    expect(await keys.read()).toEqual({ ANTHROPIC_API_KEY: "sk-ant-typed" });
    expect(out).toContain(`Saved ANTHROPIC_API_KEY in ${keys.path}`);
    expect(out.join("\n")).not.toMatch(/sk-ant-typed/);
    expect(await readFile(join(projectStateDir(io.cwd), "config.json"), "utf8")).not.toMatch(/sk-ant-typed/);
  });
});

describe("larkcode models", () => {
  it("shows each role's model, then sets them all to one provider", async () => {
    const { io, out } = await harness();
    expect(await run(["init", "--mode", "pro"], io)).toBe(0);
    out.length = 0;

    expect(await run(["models"], io)).toBe(0);
    expect(out[0]).toBe("planner     not set");
    expect(out.at(-1)).toMatch(/Set them all with "larkcode models anthropic"/);

    out.length = 0;
    expect(await run(["models", "ollama", "--model", "llama3.1"], io)).toBe(0);
    expect(out[0]).toBe("Models: ollama:llama3.1 for every role");
    expect((await models(io.cwd)).reconciler).toEqual({ provider: "ollama", model: "llama3.1" });
    expect((await new HarnessStore(io.cwd).readConfig()).mode).toBe("pro");

    out.length = 0;
    expect(await run(["models", "ollama", "--model", "llama3.1"], io)).toBe(0);
    expect(out[0]).toBe("Models unchanged: ollama:llama3.1 for every role");
  });

  it("switches every role between a provider's global and China endpoints with --region", async () => {
    const { io } = await harness();
    expect(await run(["init"], io)).toBe(0);
    expect(await run(["models", "glm", "--region", "china"], io)).toBe(0);
    expect((await models(io.cwd)).planner).toEqual({
      provider: "glm",
      model: DEFAULT_SETUP_MODELS.glm,
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    });
    expect(await run(["models", "glm"], io)).toBe(0);
    expect((await models(io.cwd)).planner).toEqual({ provider: "glm", model: DEFAULT_SETUP_MODELS.glm });
  });

  it("works on a project given by path", async () => {
    const { io } = await harness();
    expect(await run(["init", "sub"], io)).toBe(0);
    expect(await run(["models", "openai", "sub"], io)).toBe(0);
    expect((await models(join(io.cwd, "sub"))).chunker?.provider).toBe("openai");
  });

  it.each([
    [["models", "--model", "x"], /Name a provider first/],
    [["models", "mystery", "sub"], /mystery isn't a provider/],
  ])("refuses %j", async (argv, message) => {
    const { io, err } = await harness();
    expect(await run(argv, io)).toBe(1);
    expect(err[0]).toMatch(message);
  });
});

describe("larkcode keys", () => {
  it("saves a piped key under a provider's variable and lists where each key comes from", async () => {
    const { io, out, keys } = await harness({ OPENAI_API_KEY: "sk-env" });
    const readStdin = async () => "sk-ant-piped\n";
    expect(await run(["keys", "set", "anthropic"], { ...io, readStdin })).toBe(0);
    expect(await keys.read()).toEqual({ ANTHROPIC_API_KEY: "sk-ant-piped" });

    out.length = 0;
    expect(await run(["keys"], io)).toBe(0);
    expect(out.slice(0, 3)).toEqual([
      "ANTHROPIC_API_KEY             saved",
      "OPENAI_API_KEY                from the environment",
      "GOOGLE_GENERATIVE_AI_API_KEY  not set",
    ]);
    expect(out.join("\n")).not.toMatch(/sk-/);
  });

  it("notes when the environment's key is used instead", async () => {
    const { io, out } = await harness({ OPENAI_API_KEY: "sk-env" });
    const askSecret = async () => "sk-saved";
    expect(await run(["keys", "set", "OPENAI_API_KEY"], { ...io, askSecret })).toBe(0);
    expect(out).toContain(
      "Note: OPENAI_API_KEY is also set in this environment, and that value is used while it is set.",
    );
  });

  it("removes a saved key", async () => {
    const { io, out, keys } = await harness();
    await keys.save("MY_API_KEY", "k");
    expect(await run(["keys", "remove", "MY_API_KEY"], io)).toBe(0);
    expect(await run(["keys", "remove", "MY_API_KEY"], io)).toBe(0);
    expect(out).toEqual(["Removed the saved MY_API_KEY", "No MY_API_KEY is saved"]);
    expect(await keys.read()).toEqual({});
  });

  it.each([
    [["keys", "set"], /keys set takes one name/],
    [["keys", "set", "PATH"], /PATH doesn't look like an API key variable/],
    [["keys", "frobnicate"], /Unknown keys action: frobnicate/],
  ])("refuses %j", async (argv, message) => {
    const { io, err } = await harness();
    expect(await run(argv, { ...io, readStdin: async () => "x" })).toBe(1);
    expect(err[0]).toMatch(message);
  });

  it("asks for a terminal or a pipe when it can't read the key", async () => {
    const { io, err } = await harness();
    expect(await run(["keys", "set", "anthropic"], io)).toBe(1);
    expect(err[0]).toMatch(/in a terminal, or pipe the key to it/);
  });

  it("feeds saved keys to the commands that call models", async () => {
    const { io, err, keys } = await harness();
    expect(await run(["init", "--provider", "anthropic"], io)).toBe(0);
    // Without a key the planner can't start; with a saved key it gets as far as the (fake-free) network.
    expect(await run(["spec", "x"], io)).toBe(1);
    expect(err.at(-1)).toMatch(/ANTHROPIC_API_KEY is not set\. Save it with "larkcode keys set ANTHROPIC_API_KEY"/);
    await keys.save("ANTHROPIC_API_KEY", "sk-ant");
    const fetch: typeof globalThis.fetch = async () => new Response("no", { status: 401 });
    expect(await run(["spec", "x"], { ...io, fetch })).toBe(1);
    expect(err.at(-1)).not.toMatch(/is not set/);
  });

  it("reports a broken keys file to model commands but not to status", async () => {
    const { io, err, keys } = await harness();
    expect(await run(["init", "--provider", "ollama"], io)).toBe(0);
    await mkdir(join(keys.path, ".."), { recursive: true });
    await writeFile(keys.path, "not json");
    expect(await run(["status"], io)).toBe(0);
    expect(await run(["spec", "x"], io)).toBe(1);
    expect(err.at(-1)).toMatch(/is not a valid keys file/);
  });
});

/** A machine where everything is installed, with overrides. */
function probe(overrides: Partial<DoctorProbe> = {}): DoctorProbe {
  return {
    nodeVersion: "22.20.0",
    run: async (program, args) => {
      if (program === "claude") return '[{"id":"larkcode@larkcode","enabled":true}]';
      return args[0] === "--version" ? "git version 2.50.0" : args[1] === "user.name" ? "Ada" : "ada@example.com";
    },
    findOnPath: async (program) => `/usr/local/bin/${program}`,
    ...overrides,
  };
}

describe("larkcode doctor", () => {
  it("passes on a ready machine and project", async () => {
    const { io } = await harness({ ANTHROPIC_API_KEY: "sk" });
    expect(await run(["init", "--provider", "anthropic"], io)).toBe(0);
    const checks = await doctorChecks(io.cwd, io.env, probe());
    expect(checks.map((c) => c.status)).toEqual(["ok", "ok", "ok", "ok", "ok", "ok", "ok"]);
    expect(checks[6]?.message).toBe("the LarkCode plugin is installed in Claude Code");
    expect(checks[4]?.message).toBe("API keys: anthropic (environment)");
    expect(checks[5]?.message).toMatch(/^project models: anthropic:/);
  });

  it("explains each missing piece with a fix", async () => {
    const { io } = await harness();
    const checks = await doctorChecks(
      io.cwd,
      io.env,
      probe({ nodeVersion: "20.11.0", run: async () => undefined, findOnPath: async () => undefined }),
    );
    expect(checks).toEqual([
      expect.objectContaining({ status: "fail", message: expect.stringMatching(/^Node 20\.11\.0 is too old/) }),
      expect.objectContaining({ status: "fail", fix: expect.stringMatching(/xcode-select --install/) }),
      expect.objectContaining({ status: "warn", fix: expect.stringMatching(/git config --global user\.name/) }),
      expect.objectContaining({ status: "warn", fix: expect.stringMatching(/Install Command Line Tool…/) }),
      expect.objectContaining({
        status: "warn",
        fix: "larkcode keys set anthropic   (or openai, google, deepseek, qwen, alibaba-token-plan, kimi, glm, minimax)",
      }),
      expect.objectContaining({ status: "info", message: expect.stringMatching(/^no LarkCode project in /) }),
      expect.objectContaining({ status: "info", fix: expect.stringMatching(/^corepack enable pnpm/) }),
      expect.objectContaining({ status: "info", message: expect.stringMatching(/^Claude Code not found/) }),
    ]);
  });

  it("suggests the plugin when Claude Code has it missing", async () => {
    const { io } = await harness();
    const checks = await doctorChecks(io.cwd, io.env, probe({ run: async () => "[]" }));
    expect(checks.at(-1)).toEqual({
      status: "warn",
      message: "Claude Code is installed (/usr/local/bin/claude), but the LarkCode plugin isn't",
      fix: expect.stringMatching(/\/plugin marketplace add jwoff25\/larkcode.*\/plugin install larkcode@larkcode/),
    });
  });

  it("flags a project without models, or without their keys", async () => {
    const { io, keys } = await harness();
    expect(await run(["init"], io)).toBe(0);
    let checks = await doctorChecks(io.cwd, io.env, probe());
    expect(checks).toContainEqual(
      expect.objectContaining({ status: "fail", message: expect.stringMatching(/^no model is set for: planner/) }),
    );

    expect(await run(["models", "openai"], io)).toBe(0);
    checks = await doctorChecks(io.cwd, io.env, probe());
    expect(checks).toContainEqual({
      status: "fail",
      message: "the project's models need OPENAI_API_KEY, which isn't set",
      fix: "larkcode keys set OPENAI_API_KEY",
    });

    await keys.save("OPENAI_API_KEY", "sk");
    checks = await doctorChecks(io.cwd, io.env, probe());
    expect(checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(checks[4]?.message).toBe("API keys: openai (saved)");
  });

  it("prints the report and exits 1 when something must be fixed", async () => {
    const { io, out } = await harness();
    expect(await run(["init"], io)).toBe(0);
    out.length = 0;
    expect(await run(["doctor"], io)).toBe(1);
    expect(out).toContainEqual(expect.stringMatching(/^FAIL no model is set for/));
    expect(out).toContainEqual(expect.stringMatching(/^ {5}fix: larkcode models anthropic/));
    expect(out.at(-1)).toMatch(/problems? to fix first\.$/);
  });
});

describe("findOnPath", () => {
  it.skipIf(process.platform === "win32")("finds an executable file and skips others", async () => {
    const [a, b] = [await tempDir(), await tempDir()];
    await writeFile(join(a, "tool"), "not executable", { mode: 0o644 });
    await writeFile(join(b, "tool"), "#!/bin/sh\n", { mode: 0o755 });
    expect(await findOnPath("tool", { PATH: `${a}:${b}` }, "linux")).toBe(join(b, "tool"));
    expect(await findOnPath("missing", { PATH: `${a}:${b}` }, "linux")).toBeUndefined();
  });

  it("tries PATHEXT on Windows", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "tool.CMD"), "@echo off\n");
    expect(await findOnPath("tool", { Path: dir, PATHEXT: ".EXE;.CMD" }, "win32")).toBe(join(dir, "tool.CMD"));
  });
});

describe("larkcode models --list", () => {
  it("lists a provider's models that match, without needing a project", async () => {
    const { io, out, err } = await harness({ OPENAI_API_KEY: "sk" });
    const data = [{ id: "gpt-6.2" }, { id: "gpt-5.5" }, { id: "o9" }];
    const fetch = async () => Response.json({ data });

    expect(await run(["models", "openai", "--list", "--search", "gpt"], { ...io, fetch })).toBe(0);

    expect(out).toEqual(["gpt-6.2", "gpt-5.5", 'Use one with "larkcode models openai --model <id>".']);
    expect(err).toEqual([]);
  });

  it("needs a provider, and refuses to list and set at once", async () => {
    const { io, err } = await harness();
    expect(await run(["models", "--list"], io)).toBe(1);
    expect(err.pop()).toMatch(/Name a provider first/);
    expect(await run(["models", "openai", "--list", "--model", "gpt-5.5"], io)).toBe(1);
    expect(err.pop()).toMatch(/takes a provider, and --search or --region/);
    expect(await run(["models", "openai", "--search", "gpt"], io)).toBe(1);
    expect(err.pop()).toMatch(/--search goes with --list/);
  });
});
