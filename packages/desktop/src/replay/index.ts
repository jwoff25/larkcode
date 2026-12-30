import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  aboutLanguages,
  type ChunkStart,
  canLoop,
  defaultKeysFile,
  defaultTrustFile,
  EndpointTrustStore,
  endpointTrust,
  guidedProviders,
  HARNESS_FILES,
  HarnessStore,
  LarkCodeError,
  loggingCalls,
  projectStateDir,
  providerForRole,
  UserKeyStore,
  withModelWindows,
} from "@larkcode/core";
import type { Role } from "@larkcode/schema";
import { app, safeStorage } from "electron";
import { ApiKeyStore, safeStorageCipher } from "../main/api-key-store.js";
import { modelEnv } from "../main/app-settings.js";
import { createElectronPageRenderer } from "../main/page-renderer.js";
import { APP_NAME } from "../main/window-session.js";
import { type BenchRun, benchTasks, runBench } from "./bench.js";
import { runExplainBench } from "./explain-bench.js";
import { phoneDesign } from "./phone-design.js";
import { type ReplayRun, replayChunk } from "./replay.js";
import { runReviewBench } from "./review-bench.js";
import { savingThoughts } from "./thoughts.js";

// `pnpm replay <project> --chunk <id or title>`: writes a chunk of a real project again with the full and the lean
// start, on copies, and compares them. With `--phone-design`, the copies get the design in that file, which the
// project's planner makes first if it doesn't exist: the project's own, with its mocks drawn for a phone too. Runs in Electron because the page is measured in its browser and the API keys
// may be in the OS keychain. It calls real models, so it costs what writing the chunk twice costs.
//
// Both keep what the models thought in the results' `thoughts` folder.
//
// `pnpm bench <project>`: writes the chunks of the small projects in `bench/` with that project's models, and scores
// them with tests the models never see. With `--no-guides`, the models get no language guides, to see what those are
// worth. With `--reviews`, only the logic review runs, on chunks written before; with `--explanations`, those are
// explained, in one answer and in several at once.

const USAGE = `Usage:
  pnpm replay <project folder> --chunk <id or title> [--only full|lean] [--phone-design <file>] [--out <new folder>] [--dry-run]
  pnpm bench <project folder> [--task <name>]... [--rounds <n>] [--only full|lean] [--no-guides] [--out <new folder>] [--dry-run]
  pnpm bench <project folder> --reviews <results folder>... [--max-thinking <tokens>] [--rounds <n>] [--out <new folder>]
  pnpm bench <project folder> --explanations <results folder>... [--rounds <n>] [--out <new folder>]`;
const BENCH_DIR = fileURLToPath(new URL("../../../../bench", import.meta.url));

app.setName(APP_NAME);
// The app may be open: read its keys, but share none of its browser data.
const keyFiles = [APP_NAME, "@larkcode/desktop"].map((name) => join(app.getPath("appData"), name, "api-keys.json"));

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: ownArguments(process.argv),
    allowPositionals: true,
    options: {
      chunk: { type: "string" },
      only: { type: "string" },
      "phone-design": { type: "string" },
      out: { type: "string" },
      "dry-run": { type: "boolean" },
      bench: { type: "boolean" },
      "no-guides": { type: "boolean" },
      task: { type: "string", multiple: true },
      reviews: { type: "string", multiple: true },
      explanations: { type: "string", multiple: true },
      "max-thinking": { type: "string" },
      rounds: { type: "string", default: "1" },
    },
  });
  const [project] = positionals;
  if (!project || !(values.chunk || values.bench)) throw new LarkCodeError(USAGE);
  const projectRoot = resolve(project);
  const starts = startsFor(values.only);
  const rounds = Number(values.rounds);
  if (!Number.isInteger(rounds) || rounds < 1) throw new LarkCodeError(USAGE);
  const tasks = values.bench ? await tasksFor(values.task) : [];
  const out = values.out ? resolve(values.out) : await mkdtemp(join(tmpdir(), "larkcode-replay-"));
  await mkdir(out, { recursive: true });
  app.setPath("userData", join(out, "electron"));
  await app.whenReady();

  const baseEnv = { ...process.env };
  const stateDir = projectStateDir(projectRoot, baseEnv);
  // From here on, LarkCode's own folder is one of the copies'.
  process.env.LARKCODE_CONFIG_DIR = join(out, "config");
  const cipher = safeStorageCipher(safeStorage, process.platform);
  const warn = (problem: string) => console.warn(problem);
  const cliKeys = new UserKeyStore(defaultKeysFile(baseEnv));
  let env: Readonly<Record<string, string | undefined>> = baseEnv;
  for (const file of keyFiles) env = await modelEnv(env, new ApiKeyStore(file, cipher, warn), cliKeys);
  const trustFile = defaultTrustFile(baseEnv);
  const trust = endpointTrust(new EndpointTrustStore(trustFile));

  const providersFor = async (store: HarnessStore) => {
    const config = await withModelWindows(await store.readConfig(), { env, trustFile });
    console.log(`Chunks by ${config.models.chunker?.provider}:${config.models.chunker?.model}`);
    const thoughts = join(out, "thoughts", `${basename(store.projectRoot)}-${basename(dirname(store.projectRoot))}.md`);
    const providerFor = (role: Role) =>
      loggingCalls(savingThoughts(providerForRole(config, role, { env, trust }), role, thoughts), role, store);
    if (!canLoop(providerFor("chunker"))) {
      throw new LarkCodeError("This chunker can't work step by step, so both ways would be the same.");
    }
    const guided = guidedProviders(store.projectRoot, providerFor, { home: homedir(), env: baseEnv });
    // Last before the guides are added, so it also counts for a chunk that says which languages it is about.
    return values["no-guides"] ? (role: Role) => aboutLanguages(guided(role), []) : guided;
  };
  if (values.bench) {
    const { models } = await new HarnessStore(projectRoot, stateDir).readConfig();
    if (values["dry-run"]) {
      console.log(
        `Would write ${tasks.join(", ")} ${rounds} times each: ${starts.join(", then ")}. No model was called.`,
      );
      return;
    }
    if (values.reviews) {
      const reviews = await runReviewBench({
        benchDir: BENCH_DIR,
        resultDirs: values.reviews.map((dir) => resolve(dir)),
        rounds,
        models,
        maxThinkingTokens: values["max-thinking"] === undefined ? undefined : Number(values["max-thinking"]),
        workDir: out,
        providersFor,
        env,
        onRun: ({ chunk, round, issues }) => console.log(`[${chunk} ${round}] ${issues.length} problems`),
      });
      await writeFile(join(out, "reviews.json"), `${JSON.stringify(reviews, null, 2)}\n`);
      console.log(`Results: ${join(out, "reviews.json")}`);
      return;
    }
    if (values.explanations) {
      const explanations = await runExplainBench({
        benchDir: BENCH_DIR,
        resultDirs: values.explanations.map((dir) => resolve(dir)),
        rounds,
        models,
        workDir: out,
        providersFor,
        onRun: ({ chunk, round, way, ms }) => console.log(`[${chunk} ${round}] ${way}: ${Math.round(ms / 1000)} s`),
      });
      await writeFile(join(out, "explanations.json"), `${JSON.stringify(explanations, null, 2)}\n`);
      console.log(`Results: ${join(out, "explanations.json")}`);
      return;
    }
    const runs = await runBench({
      benchDir: BENCH_DIR,
      tasks,
      rounds,
      models,
      starts,
      workDir: out,
      providersFor,
      env,
      onRun: (run) => save(join(out, "results", `${run.task}-${run.round}-${run.start}`), run, benchSummary(run)),
      onNote: (run, note) => console.log(`[${run}] ${note}`),
    });
    console.log(JSON.stringify(runs.map(benchSummary), null, 2));
    console.log(`Results: ${join(out, "results")}`);
    return;
  }
  const source = new HarnessStore(projectRoot, stateDir);
  const designFile = values["phone-design"];
  const design =
    designFile === undefined || values["dry-run"]
      ? undefined
      : await phoneDesign(resolve(designFile), await source.readText(HARNESS_FILES.spec), async () => {
          // The call is logged with the copies, never in the project.
          const scratch = new HarnessStore(projectRoot, join(out, "phone-design"));
          await scratch.writeConfig(await source.readConfig());
          return (await providersFor(scratch))("planner");
        });
  const { chunk, runs } = await replayChunk({
    projectRoot,
    stateDir,
    chunk: values.chunk ?? "",
    starts: values["dry-run"] ? [] : starts,
    workDir: out,
    providersFor,
    env,
    renderPage: createElectronPageRenderer(),
    ...(design === undefined ? {} : { spec: design }),
    onRun: (run) => save(join(out, "results", run.start), run, summary(run)),
    onNote: (start, note) => console.log(`[${start}] ${note}`),
  });
  if (values["dry-run"]) {
    console.log(`Would write "${chunk.title}" again: ${starts.join(", then ")}. No model was called.`);
    return;
  }
  console.log(JSON.stringify(runs.map(summary), null, 2));
  console.log(`Results: ${join(out, "results")}`);
}

/** The arguments after this script: before it are Electron and any switches for Chromium. */
function ownArguments(argv: readonly string[]): string[] {
  const script = fileURLToPath(import.meta.url);
  return argv.slice(argv.findIndex((arg) => resolve(arg) === script) + 1).filter((arg) => arg !== "--");
}

function startsFor(only: string | undefined): readonly ChunkStart[] {
  if (only === undefined) return ["full", "lean"];
  if (only === "full" || only === "lean") return [only];
  throw new LarkCodeError(USAGE);
}

async function tasksFor(names: readonly string[] | undefined): Promise<readonly string[]> {
  const known = await benchTasks(BENCH_DIR);
  const unknown = names?.find((name) => !known.includes(name));
  if (unknown !== undefined) throw new LarkCodeError(`No task "${unknown}". There are: ${known.join(", ")}`);
  return names ?? known;
}

function benchSummary(run: BenchRun) {
  return { task: run.task, round: run.round, score: run.score, ...summary(run) };
}

/** A run without its code and pictures. */
function summary({ start, ms, usage, result }: ReplayRun) {
  if (!result.ok) return { start, ms, usage, error: result.error };
  const { checks, mockDifferences, measureNotes, files } = result;
  return { start, ms, usage, checks, mockDifferences, measureNotes, files: files.map((file) => file.path) };
}

/** Saves a run's summary, its code as a patch and its pictures, in the order they were taken. */
async function save(dir: string, run: ReplayRun, summarized: object): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "summary.json"), `${JSON.stringify(summarized, null, 2)}\n`);
  const { result } = run;
  if (!result.ok) return;
  await writeFile(join(dir, "chunk.patch"), result.patch);
  for (const [i, { viewport, screenshot }] of result.screenshots.entries()) {
    const name = `${String(i + 1).padStart(2, "0")}-${viewport.width}px.png`;
    await writeFile(join(dir, name), Buffer.from(screenshot.data, "base64"));
  }
}

// Nothing here opens a window that stays, and closing the last one mustn't end the run.
app.on("window-all-closed", () => {});
main().then(
  () => app.exit(0),
  (err: unknown) => {
    console.error(err instanceof LarkCodeError ? err.message : err);
    app.exit(1);
  },
);
