import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ModelProvider } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { Role } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { initHarness } from "./init.js";
import { guidedProviders, loadProjectGuidance, renderProjectGuidance } from "./project-guidance.js";
import { writeSpec } from "./spec.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { makeRepoWithCommit, specDraftFixture, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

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

  it("gives nothing for a project with no instruction files or skills, and the built-in skills turned off", async () => {
    const [root, home] = await Promise.all([tempDir(), tempDir()]);
    await makeRepoWithCommit(root);
    await initHarness(root);
    const store = new HarnessStore(root);
    await store.writeConfig({ ...(await store.readConfig()), skills: { builtin: false } });

    const guidance = await loadProjectGuidance(root, { home, env: { LARKCODE_CONFIG_DIR: join(home, "lc") } });

    expect(renderProjectGuidance(guidance)).toBeUndefined();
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
});
