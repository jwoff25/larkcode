import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";
import { z } from "zod";

// The release and docs workflows hold signing secrets and tokens that can publish, and none of them can run until the
// repository exists, so their security rules are checked here instead of on a first release.

const workflowsDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", ".github", "workflows");

const StringMapSchema = z.record(z.string(), z.string());
const StepSchema = z.looseObject({
  name: z.string().optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  env: StringMapSchema.optional(),
});
type Step = z.infer<typeof StepSchema>;
const PermissionsSchema = z.record(z.string(), z.enum(["read", "write", "none"]));
const JobSchema = z.looseObject({
  permissions: PermissionsSchema.optional(),
  env: StringMapSchema.optional(),
  steps: z.array(StepSchema).optional(),
});
const WorkflowSchema = z.looseObject({
  name: z.string(),
  on: z.record(z.string(), z.unknown()),
  permissions: PermissionsSchema,
  env: StringMapSchema.optional(),
  jobs: z.record(z.string(), JobSchema),
});
type Workflow = z.infer<typeof WorkflowSchema>;

async function workflowNamed(file: string): Promise<Workflow> {
  return WorkflowSchema.parse(load(await readFile(join(workflowsDir, file), "utf8")));
}

async function workflows(): Promise<Record<string, Workflow>> {
  const names = (await readdir(workflowsDir)).filter((name) => name.endsWith(".yml")).sort();
  const entries = await Promise.all(names.map(async (name) => [name, await workflowNamed(name)]));
  return Object.fromEntries(entries);
}

function allSteps(workflow: Workflow): Step[] {
  return Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
}

/** The step named `name` (or running `run`) in `workflow`. */
function stepOf(workflow: Workflow, match: (step: Step) => boolean): Step {
  const step = allSteps(workflow).find(match);
  if (!step) throw new Error("step not found");
  return step;
}

/** A GitHub Actions expression, as written in a workflow. */
const expression = (inner: string): string => `\${{ ${inner} }}`;

const secretRefs = (text: string): string[] => [...text.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1] ?? "");

describe("the GitHub workflows", () => {
  it("are the CI, nightly, release and retry workflows", async () => {
    expect(Object.keys(await workflows())).toEqual(["ci.yml", "nightly.yml", "release.yml", "retry.yml"]);
  });

  it("ask for one Mac a run, because GitHub cancels jobs that wait too long for one", async () => {
    for (const [name, workflow] of Object.entries(await workflows())) {
      const macJobs = Object.values(workflow.jobs).filter((job) => JSON.stringify(job).includes("macos-"));
      expect(macJobs.length, name).toBeLessThanOrEqual(1);
    }
  });

  it("retry only jobs that got no machine, with a token that runs none of the repository's code", async () => {
    const { "retry.yml": retry } = await workflows();
    if (!retry) throw new Error("no retry workflow");
    const names = ["ci.yml", "nightly.yml", "release.yml"].map(async (file) => (await workflowNamed(file)).name);

    expect(retry.permissions).toEqual({ actions: "write" });
    expect(allSteps(retry).every((step) => step.uses === undefined)).toBe(true);
    expect(retry.jobs.retry?.if).toBe(
      "github.event.workflow_run.conclusion == 'failure' && github.event.workflow_run.run_attempt < 4",
    );
    expect(retry.on).toEqual({ workflow_run: { workflows: await Promise.all(names), types: ["completed"] } });
  });

  it("pin every action to a full commit", async () => {
    for (const [name, workflow] of Object.entries(await workflows())) {
      for (const step of allSteps(workflow)) {
        if (step.uses === undefined) continue;
        expect(step.uses, `${name}: ${step.uses}`).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
      }
    }
  });

  it("never leave the checkout token on disk for dependencies and tests to find", async () => {
    for (const [name, workflow] of Object.entries(await workflows())) {
      // It never checks the code out.
      if (name === "retry.yml") continue;
      const checkouts = allSteps(workflow).filter((step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkouts.length, name).toBeGreaterThan(0);
      for (const checkout of checkouts) expect(checkout.with?.["persist-credentials"], name).toBe(false);
    }
  });

  it("give CI a read-only token", async () => {
    const { "ci.yml": ci } = await workflows();

    expect(ci?.permissions).toEqual({ contents: "read" });
    expect(Object.values(ci?.jobs ?? {}).every((job) => job.permissions === undefined)).toBe(true);
  });

  it("give the nightly tests a token that can only read", async () => {
    const { "nightly.yml": nightly } = await workflows();

    expect(nightly?.permissions).toEqual({ contents: "read", actions: "read" });
    expect(Object.values(nightly?.jobs ?? {}).every((job) => job.permissions === undefined)).toBe(true);
  });

  it("only test conditions a step can see: never its own env", async () => {
    for (const [name, workflow] of Object.entries(await workflows())) {
      for (const step of allSteps(workflow)) {
        const condition = step.if ?? "";
        expect(condition, `${name}: ${step.name ?? step.run}`).not.toMatch(/secrets\./);
        for (const [, variable] of condition.matchAll(/env\.([A-Za-z0-9_]+)/g)) {
          expect(Object.keys(step.env ?? {}), `${name}: ${step.name}`).not.toContain(variable);
        }
      }
    }
  });

  it("release only from version tags, writing the notarization key when it is set", async () => {
    const release = (await workflows())["release.yml"];
    if (!release) throw new Error("no release workflow");
    const job = release.jobs.installers;

    expect(release.permissions).toEqual({ contents: "write" });
    expect(job?.if).toBe("startsWith(github.ref, 'refs/tags/v')");
    expect(release.jobs.draft?.if).toBe(job?.if);
    expect(job?.needs).toBe("draft");
    const writeKey = stepOf(release, (step) => step.name === "Write the notarization key");
    expect(writeKey.if).toBe("runner.os == 'macOS' && env.HAS_APPLE_API_KEY == 'true'");
    expect(job?.env?.HAS_APPLE_API_KEY).toBe(expression("secrets.APPLE_API_KEY_BASE64 != ''"));
  });

  it("hand secrets only to the steps that sign and upload, each on the OS that uses it", async () => {
    const release = (await workflows())["release.yml"];
    if (!release) throw new Error("no release workflow");
    const upload = stepOf(release, (step) => step.name === "Build and upload the installers");
    const writeKey = stepOf(release, (step) => step.name === "Write the notarization key");
    const draft = stepOf(release, (step) => step.name === "Create the draft release");

    // Creating the draft runs only GitHub's own command, before any code is checked out.
    expect(release.jobs.draft?.steps).toEqual([draft]);
    expect(draft.env).toEqual({ GH_TOKEN: expression("secrets.GITHUB_TOKEN") });
    // Every other step (install, lint, build, test) runs third-party code and sees no secrets.
    for (const step of allSteps(release)) {
      if (step === upload || step === writeKey || step === draft) continue;
      expect(secretRefs(JSON.stringify(step)), step.name ?? step.run).toEqual([]);
    }
    expect(secretRefs(JSON.stringify(release.env ?? {}))).toEqual([]);
    for (const [variable, value] of Object.entries(upload.env ?? {})) {
      if (variable === "GH_TOKEN") {
        expect(value).toBe(expression("secrets.GITHUB_TOKEN"));
      } else if (variable.startsWith("CSC_") && variable !== "CSC_IDENTITY_AUTO_DISCOVERY") {
        expect(value, variable).toMatch(/^\$\{\{ runner\.os == 'macOS' && secrets\.\w+ \|\| '' \}\}$/);
      } else if (variable.startsWith("APPLE_")) {
        expect(value, variable).toMatch(/^\$\{\{ runner\.os == 'macOS' && secrets\.\w+ \|\| '' \}\}$/);
      } else if (variable.startsWith("AZURE_")) {
        expect(value, variable).toMatch(/^\$\{\{ runner\.os == 'Windows' && (secrets|vars)\.\w+ \|\| '' \}\}$/);
      } else {
        expect(secretRefs(value), variable).toEqual([]);
      }
    }
  });
});
