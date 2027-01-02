import { resolve } from "node:path";
import { t } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import type { Chunk, Role } from "@larkcode/schema";
import { changedFiles } from "./changed-files.js";
import { currentChunk, nextDeliveredChunk } from "./chunk-state.js";
import { explainPrompt } from "./explain.js";
import { describeFiles } from "./file-summaries.js";
import { GitHelper } from "./git.js";
import { requirePhase, type SessionOptions } from "./phases.js";
import { assertNotReadOnly } from "./read-only.js";
import { runRole } from "./roles.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";

/** Options for `reexplainChunk`. */
export interface ReexplainOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** What the user found unclear, such as "the reduce call". */
  focus?: string;
}

/**
 * Has the explainer explain the presented chunk again, differently from the explanation the user already read (and
 * aimed at `focus` when given), and saves it in `chunk.json` in place of the old one. The code is unchanged, so an
 * open quiz stays as it is.
 * @throws LarkCodeError at the wrong phase, or when the explainer fails.
 */
export async function reexplainChunk(projectRoot: string, options: ReexplainOptions): Promise<Chunk> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), t`explain the chunk again`);
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  requirePhase(cursor, ["QUIZ", "VERIFY", "AWAIT_DECISION"], t`explain the chunk again`);
  const plan = await store.readPlan();
  const { planChunk, index } = currentChunk(plan, cursor);
  const [chunk, config, spec] = await Promise.all([
    store.readChunk(planChunk.id),
    store.readConfig(),
    store.readText(HARNESS_FILES.spec),
  ]);
  const files = await changedFiles(new GitHelper(root, { signal: options.signal }), chunk.baseSha, chunk.appliedSha);
  const nextPlanChunk = nextDeliveredChunk(plan, index);
  const focus = options.focus?.trim();
  // The code is the same, so the summaries are still compared with how they read before the chunk.
  const summariesBefore = new Map(
    (chunk.fileSummaries ?? []).flatMap((s) => (s.before === null ? [] : [[s.file, s.before] as const])),
  );
  const explainer = options.providerFor("explainer");
  const { value: explanation } = await runRole(
    explainer,
    explainPrompt(files, nextPlanChunk !== undefined),
    {
      spec,
      depth: config.depth,
      chunk: planChunk,
      position: { index: index + 1, total: plan.chunks.length },
      files,
      nextChunk: nextPlanChunk,
      summariesBefore,
      previous: chunk,
      ...(focus ? { focus } : {}),
    },
    { signal: options.signal },
  );
  const fileSummaries = await describeFiles(explainer, {
    files,
    before: summariesBefore,
    // A reply without them keeps the summaries the user already read.
    replies: explanation.fileSummaries.length > 0 ? explanation.fileSummaries : (chunk.fileSummaries ?? []),
    signal: options.signal,
  });
  const reexplained: Chunk = {
    ...chunk,
    summary: explanation.summary,
    annotations: explanation.annotations,
    whyNotes: explanation.whyNotes,
    unitTests: explanation.unitTests,
    // What the files are for doesn't change with the wording, so a reply without purposes keeps the earlier ones.
    filePurposes: explanation.filePurposes.length > 0 ? explanation.filePurposes : chunk.filePurposes,
    folderPurposes: explanation.folderPurposes.length > 0 ? explanation.folderPurposes : chunk.folderPurposes,
    fileSummaries,
    next:
      nextPlanChunk === undefined || explanation.next === null
        ? null
        : { title: nextPlanChunk.title, ...explanation.next },
  };
  await store.writeChunk(reexplained);
  return reexplained;
}
