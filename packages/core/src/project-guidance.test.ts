import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ModelProvider } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { PlanChunk, Role } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { saveChatAttachments } from "./attachments.js";
import { initHarness } from "./init.js";
import { guidedProviders, loadProjectGuidance, renderProjectGuidance } from "./project-guidance.js";
import { writeSpec } from "./spec.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { makeRepoWithCommit, PNG_BASE64, specDraftFixture, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

function planChunk(id: string, files: string[]): PlanChunk {
  return {
    id,
    title: "A chunk",
    intent: "Adds it.",
    files,
    estLines: 10,
    dependsOn: [],
    verify: "It works.",
    status: "pending",
    attempts: [],
    boilerplate: false,
  };
}

async function put(root: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

/** A LarkCode project with an AGENTS.md, a nested CLAUDE.md and two skills, and an empty home folder. */
async function guidedProject(): Promise<{ root: string; options: { home: string; env: Record<string, string> } }> {
  const [root, home] = await Promise.all([tempDir(), tempDir()]);
  await makeRepoWithCommit(root);
  await initHarness(root);
  await put(root, "AGENTS.md", "Use pnpm, never npm.");
  await put(root, "web/CLAUDE.md", "Components are function components.");
  await put(
    root,
    ".claude/skills/api-routes/SKILL.md",
    "---\nname: api-routes\ndescription: Adds API routes.\n---\nPut routes in src/routes.",
  );
  await put(
    home,
    ".claude/skills/commits/SKILL.md",
    "---\nname: commits\ndescription: Writes commits.\n---\nShort subjects.",
  );
  return { root, options: { home, env: { LARKCODE_CONFIG_DIR: join(home, "larkcode") } } };
}

describe("loadProjectGuidance and renderProjectGuidance", () => {
  it("gives the instructions, lists every skill and includes the skills in use in full", async () => {
    const { root, options } = await guidedProject();
    await new HarnessStore(root).writeActiveSkills({ active: ["api-routes", "gone"] });

    const guidance = await loadProjectGuidance(root, options);
    const text = renderProjectGuidance(guidance) ?? "";

    expect(guidance.instructions.map((f) => f.label)).toEqual(["AGENTS.md", "web/CLAUDE.md"]);
    expect(guidance.active.map((a) => a.skill.name)).toEqual(["api-routes"]);
    expect(text).toContain('<instructions file="AGENTS.md">\nUse pnpm, never npm.\n</instructions>');
    expect(text).toContain(
      '<instructions file="web/CLAUDE.md (applies to files under web/)">\nComponents are function components.',
    );
    expect(text).toContain("LarkCode's rules win");
    expect(text).toContain(
      `- api-routes (in use): Adds API routes. [project skill, ${join(root, ".claude", "skills", "api-routes", "SKILL.md")}]`,
    );
    expect(text).toContain(
      `- commits: Writes commits. [user skill, ${join(options.home, ".claude", "skills", "commits", "SKILL.md")}]`,
    );
    expect(text).toContain(
      `<skill name="api-routes" folder="${join(root, ".claude", "skills", "api-routes")}">\nPut routes in src/routes.\n</skill>`,
    );
    expect(text).not.toContain("Short subjects.");
  });

  it("says only where new skills go for a project with no instructions, skills or files from the chat", async () => {
    const [root, home] = await Promise.all([tempDir(), tempDir()]);
    await makeRepoWithCommit(root);
    await initHarness(root);
    const store = new HarnessStore(root);
    await store.writeConfig({ ...(await store.readConfig()), skills: { builtin: false } });

    const guidance = await loadProjectGuidance(root, { home, env: { LARKCODE_CONFIG_DIR: join(home, "lc") } });

    const text = renderProjectGuidance(guidance);
    expect(text).toMatch(/^# New skills\n/);
    expect(text).toContain(".larkcode/skills/<name>/, with a SKILL.md");
    expect(text).not.toContain("# Files the user sent");
  });

  it("tells the models which files the user sent and how to bring one into the project", async () => {
    const { root, options } = await guidedProject();
    await saveChatAttachments(root, [{ name: "logo.png", data: PNG_BASE64 }]);

    const text = renderProjectGuidance(await loadProjectGuidance(root, options));

    expect(text).toContain("These files came with the chat, sent by the user or fetched for them: logo.png.");
    expect(text).toContain("larkcode-file:logo.png");
  });

  it("lists LarkCode's built-in skills by default, and gives one in use in full", async () => {
    const { root, options } = await guidedProject();
    await new HarnessStore(root).writeActiveSkills({ active: ["systematic-debugging"] });

    const text = renderProjectGuidance(await loadProjectGuidance(root, options)) ?? "";

    expect(text).toMatch(/^- test-driven-development: Use when designing .*\[built-in skill\]$/m);
    expect(text).toContain('<skill name="systematic-debugging">\n# Systematic Debugging\n');
  });
});

describe("guidedProviders", () => {
  it("adds the guidance to the planner's, chunker's and reconciler's system prompts, not the explainer's", async () => {
    const { root, options } = await guidedProject();
    const fakes = new Map<Role, ReturnType<typeof scriptedProvider>>();
    const providerFor = (role: Role): ModelProvider => {
      const fake = fakes.get(role) ?? scriptedProvider(["one", "two"]);
      fakes.set(role, fake);
      return fake.provider;
    };
    const guided = guidedProviders(root, providerFor, options);

    for (const role of ["planner", "chunker", "reconciler", "explainer", "quizmaster"] as const) {
      await guided(role).generateText({ system: "Role rules.", messages: [{ role: "user", content: "hi" }] });
    }

    for (const role of ["planner", "chunker", "reconciler"] as const) {
      expect(fakes.get(role)?.requests[0]?.system).toMatch(/^Role rules\.\n\n# The project's instructions\n/);
    }
    expect(fakes.get("explainer")?.requests[0]?.system).toBe("Role rules.");
    expect(fakes.get("quizmaster")?.requests[0]?.system).toBe("Role rules.");
  });

  it("reads the files again for each request, so an edit reaches the next model call", async () => {
    const { root, options } = await guidedProject();
    const { provider, requests } = scriptedProvider(["one", "two"]);
    const planner = guidedProviders(root, () => provider, options)("planner");
    const request = { system: "S", messages: [{ role: "user" as const, content: "hi" }] };

    await planner.generateText(request);
    await put(root, "AGENTS.md", "Use yarn.");
    await planner.generateText(request);

    expect(requests[0]?.system).toContain("Use pnpm, never npm.");
    expect(requests[1]?.system).toContain("Use yarn.");
  });
});

describe("a request that can do without a skill", () => {
  it("isn't given LarkCode's own, and still gets the user's and the instructions", async () => {
    const { root, options } = await guidedProject();
    await new HarnessStore(root).writeActiveSkills({ active: ["systematic-debugging", "api-routes"] });
    const { provider, requests } = scriptedProvider(["one", "two"]);
    const chunker = guidedProviders(root, () => provider, options)("chunker");
    const request = { system: "S", messages: [{ role: "user" as const, content: "hi" }] };

    await chunker.generateText(request);
    await chunker.generateText({ ...request, omitSkills: ["systematic-debugging", "api-routes"] });

    expect(requests[0]?.system).toContain('<skill name="systematic-debugging">');
    expect(requests[1]?.system).not.toContain('<skill name="systematic-debugging">');
    expect(requests[1]?.system).toContain('<skill name="api-routes"');
    expect(requests[1]?.system).toContain("Use pnpm, never npm.");
  });
});

describe("language guides", () => {
  const request = { system: "S", messages: [{ role: "user" as const, content: "hi" }] };

  it("go with a request for its own languages, or else the project's, and with no other", async () => {
    const { root, options } = await guidedProject();
    await put(root, "src/main.rs", "fn main() {}");
    const { provider, requests } = scriptedProvider(["one", "two", "three"]);
    const chunker = guidedProviders(root, () => provider, options)("chunker");

    await chunker.generateText(request);
    await chunker.generateText({ ...request, languages: ["python"] });
    await chunker.generateText({ ...request, languages: [] });

    expect(requests[0]?.system).toContain("## Rust\n");
    expect(requests[0]?.system).not.toContain("## Python\n");
    expect(requests[1]?.system).toContain("## Python\n");
    expect(requests[1]?.system).not.toContain("## Rust\n");
    expect(requests[2]?.system).not.toContain("# Language guides");
  });

  it("go off with the built-in skills", async () => {
    const { root, options } = await guidedProject();
    const store = new HarnessStore(root);
    await store.writeConfig({ ...(await store.readConfig()), skills: { builtin: false } });
    const { provider, requests } = scriptedProvider(["one"]);

    await guidedProviders(root, () => provider, options)("chunker").generateText({ ...request, languages: ["go"] });

    expect(requests[0]?.system).not.toContain("# Language guides");
  });

  it("follow the language the user names for a new project, before anything is saved", async () => {
    const { root, options } = await guidedProject();
    const { provider, requests } = scriptedProvider([JSON.stringify(specDraftFixture())]);

    await writeSpec(
      root,
      { kind: "request", request: "a small job queue in Rust" },
      { providerFor: guidedProviders(root, () => provider, options) },
    );

    expect(requests[0]?.system).toContain("## Rust\n");
  });
});

describe("writeSpec with skills", () => {
  it("shows the planner the skills, and saves the ones it chose for the models that write the task", async () => {
    const { root, options } = await guidedProject();
    const store = new HarnessStore(root);
    const { provider, requests } = scriptedProvider([
      JSON.stringify({ ...specDraftFixture(), skills: ["api-routes"] }),
    ]);

    await writeSpec(
      root,
      { kind: "request", request: "add a health route" },
      { providerFor: guidedProviders(root, () => provider, options) },
    );

    expect(requests[0]?.system).toContain("- api-routes: Adds API routes.");
    expect(await store.readActiveSkills()).toEqual({ active: ["api-routes"] });
    expect(await store.readText(HARNESS_FILES.spec)).toContain(
      "## Skills\n\nThe task follows these skills:\n\n- **api-routes**",
    );
    const guidance = renderProjectGuidance(await loadProjectGuidance(root, options));
    expect(guidance).toContain("Put routes in src/routes.");
  });

  it("clears the skills of an earlier task when the new design uses none", async () => {
    const { root, options } = await guidedProject();
    const store = new HarnessStore(root);
    await store.writeActiveSkills({ active: ["api-routes"] });
    const { provider } = scriptedProvider([JSON.stringify(specDraftFixture())]);

    await writeSpec(
      root,
      { kind: "request", request: "fix a typo" },
      { providerFor: guidedProviders(root, () => provider, options) },
    );

    expect(await store.readActiveSkills()).toEqual({ active: [] });
    expect(await store.readText(HARNESS_FILES.spec)).not.toContain("## Skills");
  });

  it("gives the planner the design skills while it designs a task with a user interface, even unchosen", async () => {
    const { root, options } = await guidedProject();
    const store = new HarnessStore(root);
    const { provider, requests } = scriptedProvider([
      JSON.stringify({
        ...specDraftFixture(),
        designDirection: "Ink on paper.\n\n- Ink #1B1B1F on Paper #FBFAF7 (17:1).",
        mocks: [{ screen: "Home", caption: "The first screen.", views: ["desktop"], html: "<h1>Home</h1>" }],
        skills: ["api-routes"],
      }),
    ]);

    await writeSpec(
      root,
      { kind: "request", request: "build a website where two people debate live" },
      { providerFor: guidedProviders(root, () => provider, options) },
    );

    expect(requests[0]?.system).toContain('<skill name="ui-design-fundamentals">');
    expect(requests[0]?.system).toContain('<skill name="frontend-design">');
    expect(requests[0]?.system).toContain('<skill name="web-interface-guidelines">');
    expect(await store.readActiveSkills()).toEqual({
      active: [
        "api-routes",
        "ui-design-fundamentals",
        "frontend-design",
        "web-interface-guidelines",
        "design-system-setup",
        "svg-illustration",
      ],
    });
    const spec = await store.readText(HARNESS_FILES.spec);
    expect(spec).toContain("## Design direction\n\nInk on paper.\n\n- Ink #1B1B1F on Paper #FBFAF7 (17:1).");
    expect(spec).toContain("- **ui-design-fundamentals**");
  });

  it("leaves the web rules out of a native app's design skills", async () => {
    const { root, options } = await guidedProject();
    const { provider } = scriptedProvider([
      JSON.stringify({
        ...specDraftFixture(),
        designDirection: "Calm, system type.",
        mocks: [{ screen: "Home", caption: "The first screen.", views: ["desktop"], html: "<h1>Home</h1>" }],
      }),
    ]);

    await writeSpec(
      root,
      { kind: "request", request: "an iPhone app for tracking habits" },
      { providerFor: guidedProviders(root, () => provider, options) },
    );

    expect(await new HarnessStore(root).readActiveSkills()).toEqual({
      active: ["ui-design-fundamentals", "frontend-design"],
    });
  });
});

describe("design skills for a task with a user interface", () => {
  it("are in use when the plan touches UI files, though the planner chose none", async () => {
    const { root, options } = await guidedProject();
    const store = new HarnessStore(root);
    await store.writeText(HARNESS_FILES.request, "Add a word count.\n");
    await store.writePlan({ chunks: [planChunk("001", ["client/src/App.jsx"])] });

    const guidance = await loadProjectGuidance(root, options);

    expect(guidance.active.map((a) => a.skill.name)).toEqual([
      "design-system-setup",
      "frontend-design",
      "svg-illustration",
      "ui-design-fundamentals",
      "web-interface-guidelines",
    ]);
  });

  it("are not in use for a task without one, or with the built-in skills turned off", async () => {
    const { root, options } = await guidedProject();
    const store = new HarnessStore(root);
    await store.writeText(HARNESS_FILES.request, "Add a word count command.\n");
    await store.writePlan({ chunks: [planChunk("001", ["src/count.ts"])] });
    expect((await loadProjectGuidance(root, options)).active).toEqual([]);

    await store.writePlan({ chunks: [planChunk("001", ["src/App.tsx"])] });
    await store.writeConfig({ ...(await store.readConfig()), skills: { builtin: false } });
    expect((await loadProjectGuidance(root, options)).active).toEqual([]);
  });
});
