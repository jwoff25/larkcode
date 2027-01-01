import { describe, expect, it } from "vitest";
import {
  AnswerKeySchema,
  applyModePreset,
  assertNever,
  builtinSkillsOn,
  CHECKPOINT_REF_PREFIX,
  ChunkSchema,
  ConfigSchema,
  CursorSchema,
  chunkName,
  chunkSettings,
  DEFAULT_SETUP_MODELS,
  defaultConfig,
  designReviewOn,
  emptyPlan,
  formatCommandLine,
  harnessFileSchemas,
  isJustInTime,
  isProviderEndpoint,
  justInTimeAnswerKey,
  LEGACY_REF_ROOT,
  LogEventSchema,
  ManualTestsSchema,
  ModelRefSchema,
  ModeSchema,
  manualTestMode,
  modelsForProvider,
  type PlanChunk,
  PlanSchema,
  PROVIDER_ENDPOINTS,
  ProjectPathSchema,
  ProjectSettingsSchema,
  parseCommandLine,
  projectSettings,
  providerRegions,
  ReplanSchema,
  ReviewSchema,
  RoleSchema,
  SetupProviderSchema,
  toJsonSchema,
  withProjectSettings,
} from "./index.js";

const chunk = (id: string, dependsOn: string[] = []): PlanChunk => ({
  id,
  title: "Parse CLI flags into a Config object",
  intent: "Introduce Config type and parseArgs(); no I/O yet",
  files: ["src/config.ts"],
  estLines: 45,
  dependsOn,
  verify: "npm test -- config",
  status: "pending",
  attempts: [],
  boilerplate: false,
});

describe("config", () => {
  it.each(ModeSchema.options)("default config for %s is valid", (mode) => {
    expect(ConfigSchema.parse(defaultConfig(mode))).toEqual(defaultConfig(mode));
  });

  it("applies the mode presets from the plan", () => {
    expect(defaultConfig("learn")).toMatchObject({ depth: "teach", quiz: { mode: "gated" } });
    expect(defaultConfig("pro")).toMatchObject({ depth: "brief", quiz: { mode: "off" } });
    expect(defaultConfig("learn").budget.targetMax).toBeLessThanOrEqual(defaultConfig("pro").budget.targetMax);
    expect(defaultConfig("learn").budget.targetMin).toBeLessThan(defaultConfig("pro").budget.targetMin);
  });

  it("rejects unknown keys, so a stray API key can't sneak in", () => {
    expect(ConfigSchema.safeParse({ ...defaultConfig(), apiKey: "sk-123" }).success).toBe(false);
    const models = { planner: { provider: "anthropic", model: "x", apiKey: "sk-123" } };
    expect(ConfigSchema.safeParse({ ...defaultConfig(), models }).success).toBe(false);
  });

  it("accepts a model for each provider kind", () => {
    const models = {
      planner: { provider: "anthropic", model: "claude-x", apiKeyEnv: "MY_ANTHROPIC_KEY" },
      chunker: { provider: "openai", model: "gpt-x", maxContext: 128_000, maxOutputTokens: 16_000 },
      explainer: { provider: "openai-compatible", model: "llama3", baseUrl: "http://localhost:11434/v1" },
      reconciler: { provider: "google", model: "gemini-2.5-pro" },
      quizmaster: { provider: "ollama", model: "qwen3" },
    };
    expect(ConfigSchema.parse({ ...defaultConfig(), models }).models).toEqual(models);
  });

  it("rejects an openai-compatible model without a baseUrl, and unknown providers", () => {
    const noUrl = { planner: { provider: "openai-compatible", model: "llama3" } };
    expect(ConfigSchema.safeParse({ ...defaultConfig(), models: noUrl }).success).toBe(false);
    const unknown = { planner: { provider: "acme", model: "x" } };
    expect(ConfigSchema.safeParse({ ...defaultConfig(), models: unknown }).success).toBe(false);
  });

  it("rejects an apiKeyEnv that isn't a variable name", () => {
    const models = { planner: { provider: "anthropic", model: "x", apiKeyEnv: "sk-ant-123" } };
    expect(ConfigSchema.safeParse({ ...defaultConfig(), models }).success).toBe(false);
  });

  it("takes a thinking budget only for Qwen's thinking models", () => {
    const qwen = { planner: { provider: "alibaba-token-plan", model: "qwen3.8-max", thinkingBudget: 4096 } };
    expect(ConfigSchema.safeParse({ ...defaultConfig(), models: qwen }).success).toBe(true);
    const zero = { planner: { provider: "qwen", model: "qwen3.8-max", thinkingBudget: 0 } };
    expect(ConfigSchema.safeParse({ ...defaultConfig(), models: zero }).success).toBe(false);
    const other = { planner: { provider: "anthropic", model: "x", thinkingBudget: 4096 } };
    expect(ConfigSchema.safeParse({ ...defaultConfig(), models: other }).success).toBe(false);
  });

  it("rejects a non-positive maxOutputTokens", () => {
    const models = { planner: { provider: "anthropic", model: "x", maxOutputTokens: 0 } };
    expect(ConfigSchema.safeParse({ ...defaultConfig(), models }).success).toBe(false);
  });

  it("rejects a baseUrl with credentials in it, since config.json may be committed", () => {
    const models = {
      planner: { provider: "openai-compatible", model: "x", baseUrl: "https://user:sk-123@host.example/v1" },
    };
    expect(ConfigSchema.safeParse({ ...defaultConfig(), models }).success).toBe(false);
  });

  it("rejects a baseUrl that isn't a URL instead of throwing", () => {
    const models = { planner: { provider: "openai", model: "x", baseUrl: "not a url" } };
    const parsed = ConfigSchema.safeParse({ ...defaultConfig(), models });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join("."))).toEqual(["models.planner.baseUrl"]);
  });

  it("rejects an inverted budget", () => {
    const budget = { targetMin: 80, targetMax: 40, boilerplateMax: 150 };
    expect(ConfigSchema.safeParse({ ...defaultConfig(), budget }).success).toBe(false);
  });
});

describe("manual tests", () => {
  it("are off in every preset, and off when a config made before them has no setting", () => {
    for (const mode of ["learn", "pro", "custom"] as const) expect(manualTestMode(defaultConfig(mode))).toBe("off");
    const { manualTests: _manualTests, ...legacy } = defaultConfig();
    expect(manualTestMode(ConfigSchema.parse(legacy))).toBe("off");
    expect(ConfigSchema.safeParse({ ...defaultConfig(), manualTests: { mode: "always" } }).success).toBe(false);
  });

  it("need a note when a chunk has none", () => {
    const base = { chunkId: "001", appliedSha: "a".repeat(40) };
    expect(ManualTestsSchema.safeParse({ ...base, note: null, tests: [] }).success).toBe(false);
    expect(ManualTestsSchema.safeParse({ ...base, note: "Nothing runs it yet.", tests: [] }).success).toBe(true);
    const test = { title: "Runs", steps: ["node ."], expected: "Hello", checked: false };
    expect(ManualTestsSchema.safeParse({ ...base, note: null, tests: [test] }).success).toBe(true);
  });
});

describe("checks in config", () => {
  it("is optional, so configs written before the spec stay valid", () => {
    expect(ConfigSchema.parse(defaultConfig()).checks).toBeUndefined();
  });

  it("accepts commands as argument arrays with an optional timeout", () => {
    const checks = { setup: ["npm", "ci"], build: ["npm", "run", "build"], test: ["npm", "test"], timeoutMs: 60_000 };
    expect(ConfigSchema.parse({ ...defaultConfig(), checks }).checks).toEqual(checks);
  });

  it.each([
    ["a shell string", { test: "npm test" }],
    ["an empty command", { test: [] }],
    ["an empty argument", { test: ["npm", ""] }],
    ["an unknown step", { lint: ["npm", "run", "lint"] }],
    ["a zero timeout", { timeoutMs: 0 }],
  ])("rejects %s", (_name, checks) => {
    expect(ConfigSchema.safeParse({ ...defaultConfig(), checks }).success).toBe(false);
  });
});

describe("answer key", () => {
  const sha = "a".repeat(40);
  const valid = {
    baseSha: sha,
    sha: "b".repeat(40),
    files: ["src/a.ts"],
    checks: { build: "passed", test: "skipped" },
    stages: [{ chunkId: "001", sha, changedLines: 12, build: "passed" }],
  };

  it("accepts a checked answer key with stages, and one with none yet", () => {
    expect(AnswerKeySchema.parse(valid)).toEqual(valid);
    expect(AnswerKeySchema.parse({ ...valid, stages: [] }).stages).toEqual([]);
  });

  it("rejects short shas, paths outside the project, and an empty file list", () => {
    expect(AnswerKeySchema.safeParse({ ...valid, sha: "abc" }).success).toBe(false);
    expect(AnswerKeySchema.safeParse({ ...valid, files: ["../x.ts"] }).success).toBe(false);
    expect(AnswerKeySchema.safeParse({ ...valid, files: [] }).success).toBe(false);
  });

  it("accepts a just-in-time key, which has no files or stages", () => {
    const key = justInTimeAnswerKey(valid.baseSha);
    expect(AnswerKeySchema.parse(key)).toEqual(key);
    expect(isJustInTime(key)).toBe(true);
    expect(isJustInTime(AnswerKeySchema.parse(valid))).toBe(false);
  });
});

describe("plan", () => {
  it("accepts the example entry from PLAN.md", () => {
    expect(PlanSchema.parse({ chunks: [chunk("002"), chunk("003", ["002"])] }).chunks).toHaveLength(2);
    expect(PlanSchema.parse(emptyPlan())).toEqual({ chunks: [] });
  });

  it("names a chunk by its title, and by its number only when the plan doesn't have it", () => {
    const plan = { chunks: [{ ...chunk("001"), title: "Let the AI judge score each round" }] };
    expect(chunkName(plan, "001")).toBe("Let the AI judge score each round");
    expect(chunkName(plan, "002")).toBe("chunk 002");
  });

  it("rejects duplicate ids and forward dependencies", () => {
    expect(PlanSchema.safeParse({ chunks: [chunk("001"), chunk("001")] }).success).toBe(false);
    expect(PlanSchema.safeParse({ chunks: [chunk("001", ["002"]), chunk("002")] }).success).toBe(false);
  });

  it("rejects malformed chunk ids", () => {
    expect(PlanSchema.safeParse({ chunks: [chunk("3")] }).success).toBe(false);
  });

  it("keeps rejected attempts, with or without the rejected chunk's commit", () => {
    const attempts = [{ summary: "Arrow function", reason: "too terse", sha: "c".repeat(40) }, { summary: "Class" }];
    expect(PlanSchema.parse({ chunks: [{ ...chunk("001"), attempts }] }).chunks[0]?.attempts).toEqual(attempts);
    const badSha = [{ summary: "Arrow function", sha: "abc" }];
    expect(PlanSchema.safeParse({ chunks: [{ ...chunk("001"), attempts: badSha }] }).success).toBe(false);
  });
});

describe("replan.json", () => {
  const sha = (c: string) => c.repeat(40);
  const proposal = {
    previousAnswerKeySha: sha("a"),
    changedFiles: ["src/c.mjs"],
    affected: ["004"],
    chunks: [chunk("004"), chunk("005")],
    stages: [
      { chunkId: "004", sha: sha("b"), changedLines: 4, build: "passed" },
      { chunkId: "005", sha: sha("c"), changedLines: 2, build: "passed" },
    ],
    diff: [{ kind: "modified", chunkId: "004", title: "Double cee", reason: "Uses the renamed constant." }],
    drift: { chunksAdded: 0, chunksRemoved: 0, chunksModified: 1, answerKeyLines: 6 },
  };
  const valid = {
    chunkId: "003",
    triggers: ["direction-change"],
    reasons: ["The constant is called cee."],
    baseSha: sha("d"),
    status: "proposed",
    proposal,
  };

  it("accepts a proposed re-plan and a requested one without a proposal", () => {
    expect(ReplanSchema.parse(valid)).toEqual(valid);
    expect(ReplanSchema.parse({ ...valid, status: "requested", proposal: null }).proposal).toBeNull();
  });

  it("requires a proposal once proposed or approved", () => {
    expect(ReplanSchema.safeParse({ ...valid, proposal: null }).success).toBe(false);
    expect(ReplanSchema.safeParse({ ...valid, status: "approved", proposal: null }).success).toBe(false);
  });

  it("requires one stage per chunk, in the chunks' order", () => {
    const reordered = { ...proposal, stages: [...proposal.stages].reverse() };
    expect(ReplanSchema.safeParse({ ...valid, proposal: reordered }).success).toBe(false);
    const short = { ...proposal, stages: proposal.stages.slice(1) };
    expect(ReplanSchema.safeParse({ ...valid, proposal: short }).success).toBe(false);
  });

  it("rejects an unknown trigger or diff kind, and a negative drift", () => {
    expect(ReplanSchema.safeParse({ ...valid, triggers: ["whim"] }).success).toBe(false);
    const badDiff = { ...proposal, diff: [{ ...proposal.diff[0], kind: "renamed" }] };
    expect(ReplanSchema.safeParse({ ...valid, proposal: badDiff }).success).toBe(false);
    const badDrift = { ...proposal, drift: { ...proposal.drift, answerKeyLines: -1 } };
    expect(ReplanSchema.safeParse({ ...valid, proposal: badDrift }).success).toBe(false);
  });
});

describe("project paths", () => {
  it.each(["src/a.ts", "a.ts", "deep/nested/file.md", "docs/日本語.md", "..hidden/x.ts"])("accepts %s", (p) => {
    expect(ProjectPathSchema.safeParse(p).success).toBe(true);
  });
  it.each(["/etc/passwd", "../outside.ts", "src/../../x", "C:/x.ts", "src\\a.ts", ""])("rejects %s", (p) => {
    expect(ProjectPathSchema.safeParse(p).success).toBe(false);
  });
});

describe("cursor", () => {
  it("accepts the post-init cursor and rejects short shas", () => {
    expect(CursorSchema.parse({ chunkId: null, phase: "SPEC", approvedSha: null, attempt: 0 }).phase).toBe("SPEC");
    expect(
      CursorSchema.safeParse({ chunkId: "001", phase: "PRESENT", approvedSha: "abc123", attempt: 0 }).success,
    ).toBe(false);
  });
});

describe("chunk", () => {
  const valid = {
    id: "003",
    baseSha: "a".repeat(40),
    appliedSha: "b".repeat(40),
    source: "answer-key",
    changes: [{ file: "src/config.ts", patch: "@@ -0,0 +1 @@\n+export {};\n" }],
    summary: "Adds Config",
    annotations: [{ file: "src/config.ts", range: { startLine: 12, endLine: 18 }, kind: "block", text: "Defaults…" }],
    whyNotes: [{ decision: "Hand-rolled parser", alternative: "yargs", reason: "No dependency" }],
    next: { title: "Load config", summary: "Reads the file", connectsVia: "parseArgs() return value" },
    verify: "npm test -- config",
  };

  it("accepts the example from PLAN.md", () => {
    expect(ChunkSchema.parse(valid).id).toBe("003");
  });

  it("accepts an alternative written after a rejection", () => {
    expect(ChunkSchema.parse({ ...valid, source: "alternative" }).source).toBe("alternative");
  });

  it("rejects an unknown source and a short sha", () => {
    expect(ChunkSchema.safeParse({ ...valid, source: "model" }).success).toBe(false);
    expect(ChunkSchema.safeParse({ ...valid, baseSha: "abc123" }).success).toBe(false);
  });

  it("rejects an inverted annotation range", () => {
    const annotations = [{ ...valid.annotations[0], range: { startLine: 18, endLine: 12 } }];
    expect(ChunkSchema.safeParse({ ...valid, annotations }).success).toBe(false);
  });
});

describe("log events", () => {
  it("discriminates on type", () => {
    const ts = new Date().toISOString();
    expect(LogEventSchema.parse({ ts, type: "init", version: 1, mode: "pro" }).type).toBe("init");
    expect(LogEventSchema.safeParse({ ts, type: "init", version: 1 }).success).toBe(false);
    expect(LogEventSchema.safeParse({ ts, type: "nope" }).success).toBe(false);
  });

  it("records model calls and check runs with how long they took", () => {
    const ts = new Date().toISOString();
    const call = { ts, type: "model-call", role: "chunker", name: "chunk_code", ms: 95_000, outcome: "ok" };
    expect(LogEventSchema.parse({ ...call, inputTokens: 40_000, outputTokens: 9_000 })).toMatchObject(call);
    expect(LogEventSchema.safeParse({ ...call, role: "nobody" }).success).toBe(false);
    expect(LogEventSchema.parse({ ts, type: "check", step: "test", ms: 300_000, exitCode: null }).type).toBe("check");
    expect(LogEventSchema.safeParse({ ts, type: "check", step: "lint", ms: 1, exitCode: 0 }).success).toBe(false);
  });
});

describe("replan log events", () => {
  it("records the outcome and the drift", () => {
    const ts = new Date().toISOString();
    const drift = { chunksAdded: 1, chunksRemoved: 0, chunksModified: 2, answerKeyLines: 30 };
    const event = { ts, type: "replan", chunkId: "003", outcome: "approved", drift };
    expect(LogEventSchema.parse(event)).toEqual(event);
    expect(LogEventSchema.safeParse({ ...event, outcome: "maybe" }).success).toBe(false);
    expect(LogEventSchema.safeParse({ ...event, drift: undefined }).success).toBe(false);
  });
});

describe("checkpoint log events", () => {
  const event = {
    ts: "2026-01-02T03:04:05.000Z",
    type: "checkpoint",
    sha: "a".repeat(40),
    ref: `${CHECKPOINT_REF_PREFIX}init`,
    chunkId: null,
  };

  it("accepts a checkpoint ref under the checkpoint prefix", () => {
    expect(LogEventSchema.parse(event)).toEqual(event);
  });

  it("still reads a checkpoint logged under the refs used before the rename", () => {
    const old = { ...event, ref: `${LEGACY_REF_ROOT}checkpoints/init` };
    expect(LogEventSchema.parse(old)).toEqual(old);
    expect(LogEventSchema.safeParse({ ...event, ref: `${LEGACY_REF_ROOT}answer-key/final` }).success).toBe(false);
  });

  it("rejects a ref outside refs/larkcode/checkpoints/", () => {
    expect(LogEventSchema.safeParse({ ...event, ref: "refs/heads/main" }).success).toBe(false);
  });

  it("rejects a timestamp that isn't ISO 8601", () => {
    expect(LogEventSchema.safeParse({ ...event, ts: "yesterday" }).success).toBe(false);
  });
});

describe("review.json", () => {
  const sha = "c".repeat(40);
  const review = {
    chunkId: "002",
    appliedSha: "a".repeat(40),
    editsSha: "b".repeat(40),
    hunks: [
      { id: "h1", file: "src/a.ts", patch: "+a\n" },
      { id: "h2", file: "src/a.ts", patch: "+b\n" },
    ],
    items: [
      { hunks: ["h1"], summary: "Renames x.", confidence: 0.9, category: "style", convention: "Short names." },
      {
        hunks: ["h2"],
        summary: "Flips a sign.",
        confidence: 0.5,
        category: "ambiguous",
        question: "Bug or intended?",
        guess: {
          hunks: ["h2"],
          summary: "Flips a sign.",
          confidence: 0.5,
          category: "bug",
          problem: "Wrong sign.",
          fix: { sha, changes: [{ file: "src/a.ts", patch: "-b\n+c\n" }] },
          decision: "pending",
        },
      },
    ],
  };

  it("accepts items that cover every hunk exactly once", () => {
    expect(ReviewSchema.parse(review)).toEqual(review);
  });

  it("rejects a hunk in no item, in two items, or an item naming a missing hunk", () => {
    const [first, second] = review.items;
    expect(ReviewSchema.safeParse({ ...review, items: [first] }).success).toBe(false);
    expect(ReviewSchema.safeParse({ ...review, items: [{ ...first, hunks: ["h1", "h2"] }, second] }).success).toBe(
      false,
    );
    expect(ReviewSchema.safeParse({ ...review, items: [{ ...first, hunks: ["h1", "h3"] }, second] }).success).toBe(
      false,
    );
  });

  it("rejects an unknown category, a confidence above 1 and a malformed hunk id", () => {
    const [first, second] = review.items;
    expect(ReviewSchema.safeParse({ ...review, items: [{ ...first, category: "nit" }, second] }).success).toBe(false);
    expect(ReviewSchema.safeParse({ ...review, items: [{ ...first, confidence: 2 }, second] }).success).toBe(false);
    expect(ReviewSchema.safeParse({ ...review, hunks: [{ id: "x1", file: "a", patch: "+" }] }).success).toBe(false);
  });

  it("accepts a skipped chunk in the plan", () => {
    expect(PlanSchema.safeParse({ chunks: [{ ...chunk("001"), status: "skipped" }] }).success).toBe(true);
  });
});

describe("JSON Schema export", () => {
  it.each(Object.keys(harnessFileSchemas) as (keyof typeof harnessFileSchemas)[])("exports %s", (file) => {
    const schema = toJsonSchema(file);
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
  });

  it("forbids unknown keys in config.json, so editors flag a stray apiKey", () => {
    expect(toJsonSchema("config.json")).toMatchObject({ type: "object", additionalProperties: false });
  });
});

describe("assertNever", () => {
  it("throws, naming the unhandled value", () => {
    expect(() => assertNever("surprise" as never)).toThrow('Unhandled variant: "surprise"');
  });
});

describe("project settings", () => {
  it("are the config's tunable fields, with manual tests off when the config has none", () => {
    const { manualTests: _absent, ...legacy } = defaultConfig("pro");
    expect(projectSettings(legacy)).toEqual({
      mode: "pro",
      depth: "brief",
      quiz: { mode: "off", passThreshold: 0.8 },
      manualTests: { mode: "off" },
      budget: { targetMin: 150, targetMax: 200, boilerplateMax: 300 },
      models: {},
      skills: { builtin: true },
      design: { review: true },
      chunks: { loop: true, review: true, lean: true },
    });
  });

  it("keep the design review setting, and write it down only when it is off", () => {
    const config = defaultConfig("learn");
    const off = withProjectSettings(config, { ...projectSettings(config), design: { review: false } });

    expect(off.design).toEqual({ review: false });
    expect(designReviewOn(off)).toBe(false);
    const { design: _kept, ...withoutDesign } = projectSettings(off);
    expect(withProjectSettings(off, withoutDesign).design).toEqual({ review: false });
    expect(withProjectSettings(off, { ...projectSettings(off), design: { review: true } })).toEqual(config);
    expect(designReviewOn(config)).toBe(true);
  });

  it("keep the built-in skills setting, and write it down only when it is off", () => {
    const config = defaultConfig("learn");
    const off = withProjectSettings(config, { ...projectSettings(config), skills: { builtin: false } });

    expect(off.skills).toEqual({ builtin: false });
    expect(builtinSkillsOn(off)).toBe(false);
    expect(projectSettings(off).skills).toEqual({ builtin: false });
    const { skills: _kept, ...withoutSkills } = projectSettings(off);
    expect(withProjectSettings(off, withoutSkills).skills).toEqual({ builtin: false });
    expect(withProjectSettings(off, { ...projectSettings(off), skills: { builtin: true } })).toEqual(config);
    expect(builtinSkillsOn(config)).toBe(true);
  });

  it("write down the lean start only while it is off, and keep it when the settings don't mention it", () => {
    const config = defaultConfig("learn");
    const chunks = { loop: true, review: true };
    expect(chunkSettings(config)).toEqual({ ...chunks, lean: true });
    const off = withProjectSettings(config, { ...projectSettings(config), chunks: { ...chunks, lean: false } });
    expect(ConfigSchema.parse(off).chunks).toEqual({ ...chunks, lean: false });
    expect(withProjectSettings(off, { ...projectSettings(off), chunks })).toEqual(off);
    expect(withProjectSettings(off, { ...projectSettings(off), chunks: { ...chunks, lean: true } })).toEqual(config);
  });

  it("replace only those fields when applied to a config", () => {
    const config = { ...defaultConfig("learn"), layout: { preset: "minimal" as const } };
    const settings = { ...projectSettings(config), depth: "brief" as const };
    expect(withProjectSettings(config, settings)).toEqual({ ...config, depth: "brief" });
  });

  it("include the checks when the config has them, and remove them when settings have none", () => {
    const checks = { build: ["npm", "run", "build"], timeoutMs: 60_000 };
    const config = { ...defaultConfig("learn"), checks };
    expect(projectSettings(config).checks).toEqual(checks);
    const { checks: _removed, ...withoutChecks } = projectSettings(config);
    expect(withProjectSettings(config, withoutChecks)).toEqual(defaultConfig("learn"));
  });

  it("refuse unknown fields and a budget out of order", () => {
    const settings = projectSettings(defaultConfig("learn"));
    expect(ProjectSettingsSchema.safeParse(settings).success).toBe(true);
    expect(ProjectSettingsSchema.safeParse({ ...settings, layout: { preset: "minimal" } }).success).toBe(false);
    expect(
      ProjectSettingsSchema.safeParse({ ...settings, budget: { targetMin: 9, targetMax: 5, boilerplateMax: 10 } })
        .success,
    ).toBe(false);
  });
});

describe("applyModePreset", () => {
  it("switches to a mode's preset depth, quiz mode and chunk size, keeping the rest", () => {
    const models = modelsForProvider("openai");
    const checks = { test: ["npm", "test"] };
    const learn = {
      ...projectSettings(defaultConfig("learn")),
      quiz: { mode: "gated" as const, passThreshold: 0.6 },
      manualTests: { mode: "optional" as const },
      models,
      checks,
    };
    expect(applyModePreset(learn, "pro")).toEqual({
      mode: "pro",
      depth: "brief",
      quiz: { mode: "off", passThreshold: 0.6 },
      manualTests: { mode: "optional" },
      budget: { targetMin: 150, targetMax: 200, boilerplateMax: 300 },
      models,
      checks,
      skills: { builtin: true },
      design: { review: true },
      chunks: { loop: true, review: true, lean: true },
    });
  });

  it("only changes the mode for custom", () => {
    const pro = projectSettings(defaultConfig("pro"));
    expect(applyModePreset(pro, "custom")).toEqual({ ...pro, mode: "custom" });
  });
});

describe("parseCommandLine", () => {
  it("splits words and keeps quoted spaces", () => {
    expect(parseCommandLine("  npm run \"build all\"   'two words' ")).toEqual({
      ok: true,
      command: ["npm", "run", "build all", "two words"],
    });
    expect(parseCommandLine(`node -e 'console.log("hi")'`)).toEqual({
      ok: true,
      command: ["node", "-e", 'console.log("hi")'],
    });
    expect(parseCommandLine('echo "a \\"b\\" \\\\ c"')).toEqual({ ok: true, command: ["echo", 'a "b" \\ c'] });
  });

  it("passes shell syntax through as words", () => {
    expect(parseCommandLine("make && make test")).toEqual({ ok: true, command: ["make", "&&", "make", "test"] });
  });

  it("refuses empty text, an unclosed quote and an empty argument", () => {
    expect(parseCommandLine("   ")).toEqual({ ok: false, error: "Enter a command." });
    expect(parseCommandLine('npm "test')).toEqual({ ok: false, error: "A double quote isn't closed." });
    expect(parseCommandLine("npm ''")).toEqual({ ok: false, error: "A command can't have an empty argument." });
  });

  it("reads back what formatCommandLine writes", () => {
    for (const command of [
      ["npm", "test"],
      ["node", "-e", 'console.log("a b")'],
      ["x", "it's", "back\\slash"],
    ]) {
      expect(parseCommandLine(formatCommandLine(command))).toEqual({ ok: true, command });
    }
    expect(formatCommandLine(["npm", "run", "build all"])).toBe('npm run "build all"');
  });
});

describe("modelsForProvider", () => {
  it("puts every role on the provider's default model", () => {
    const models = modelsForProvider("anthropic");
    expect(Object.keys(models).sort()).toEqual([...RoleSchema.options].sort());
    expect(models.planner).toEqual({ provider: "anthropic", model: DEFAULT_SETUP_MODELS.anthropic });
    expect(ConfigSchema.shape.models.parse(models)).toEqual(models);
  });

  it("uses the model given instead", () => {
    expect(modelsForProvider("ollama", "llama3.1").quizmaster).toEqual({ provider: "ollama", model: "llama3.1" });
  });

  it("refuses an empty model name", () => {
    expect(() => modelsForProvider("openai", "")).toThrow();
  });

  it("points every role at the provider's China endpoint for region china, and leaves global without baseUrl", () => {
    expect(modelsForProvider("kimi", undefined, "china").planner).toEqual({
      provider: "kimi",
      model: DEFAULT_SETUP_MODELS.kimi,
      baseUrl: "https://api.moonshot.cn/v1",
    });
    expect(modelsForProvider("glm", "glm-4.6", "global").chunker).toEqual({ provider: "glm", model: "glm-4.6" });
  });

  it("refuses region china for a provider with one endpoint", () => {
    expect(() => modelsForProvider("deepseek", undefined, "china")).toThrow("deepseek has no china endpoint");
  });
});

describe("provider endpoints", () => {
  it("offers a China region only for the providers that run one", () => {
    const withChina = SetupProviderSchema.options.filter((p) => providerRegions(p).includes("china"));
    expect(withChina).toEqual(["qwen", "kimi", "glm", "minimax"]);
  });

  it("recognises a provider's own endpoints, ignoring a trailing slash and case, and nobody else's", () => {
    expect(isProviderEndpoint("glm", "https://open.bigmodel.cn/api/paas/v4/")).toBe(true);
    expect(isProviderEndpoint("qwen", "HTTPS://DASHSCOPE.ALIYUNCS.COM/compatible-mode/v1")).toBe(true);
    expect(isProviderEndpoint("glm", "https://api.moonshot.cn/v1")).toBe(false);
    expect(isProviderEndpoint("openai", "https://api.moonshot.cn/v1")).toBe(false);
    expect(isProviderEndpoint("kimi", "https://api.moonshot.cn.evil.example/v1")).toBe(false);
    // The Token Plan's endpoint belongs to its own provider: a pay-as-you-go qwen model pointed there isn't trusted.
    const tokenPlan = "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1";
    expect(isProviderEndpoint("alibaba-token-plan", tokenPlan)).toBe(true);
    expect(isProviderEndpoint("qwen", tokenPlan)).toBe(false);
  });

  it("has an https endpoint the model schema accepts for every region", () => {
    for (const [provider, endpoints] of Object.entries(PROVIDER_ENDPOINTS)) {
      for (const baseUrl of Object.values(endpoints ?? {})) {
        expect(baseUrl).toMatch(/^https:\/\//);
        expect(ModelRefSchema.safeParse({ provider, model: "m", baseUrl }).success, baseUrl).toBe(true);
      }
    }
  });
});
