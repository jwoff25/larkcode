import { type Language, type TextTag, translator } from "@larkcode/i18n";
import type { MessageImage, ModelProvider } from "@larkcode/providers";
import { type Budget, ChunkIdSchema, type Plan, type PlanAddition, type PlanChunk, type Role } from "@larkcode/schema";
import { z } from "zod";
import { LLD_CHANGES_RULE } from "./changes-only.js";
import { MAX_PLAN_CHUNKS } from "./chunk-plan.js";
import { decisionsLogAt } from "./document-language.js";
import { GitHelper } from "./git.js";
import {
  type LldDesign,
  LldDesignSchema,
  lldIssues,
  type OutlinedChunk,
  OutlinedChunkSchema,
  outlineIssues,
  outlinePrompt,
  repairOutlineChunks,
} from "./outline-plan.js";
import { snapshotExplorer, workingTreeSource } from "./project-tools.js";
import { type RolePrompt, runRole } from "./roles.js";
import { readProjectSnapshot, renderSnapshot, workingTreeReader } from "./snapshot.js";
import { snapshotFor } from "./snapshot-fit.js";
import { renderFigures } from "./spec.js";
import { writingGuide } from "./writing-guide.js";

/** What a big request changes in the High Level Design, as the planner returns it. */
const HldAdditionSchema = z.strictObject({
  /** What is added and why, in a few sentences. */
  summary: z.string().min(1),
  /** What it changes in the design as approved; empty when it only adds to it. */
  changes: z.array(z.string().min(1)).max(20),
  requirements: z.array(z.string().min(1)).min(1).max(40),
  /** The choices made, each with its reason, and what was assumed where the user didn't say. */
  decisions: z.array(z.string().min(1)).max(20),
});
type HldAddition = z.infer<typeof HldAdditionSchema>;

/** What both prompts are given. */
interface AdditionInput {
  title: string;
  /** What the user asked for, with the text files they attached. */
  request: string;
  spec: string;
  /** The project as it is now, the chunk on show included, as prompt text. */
  project: string;
  plan: Plan;
  /** Set when the user wants the last draft changed. */
  revision?: { previous: PlanAddition; feedback: string };
}

/** The input once the design change is written: what the chunker plans from. */
interface ChunksInput extends AdditionInput {
  lld: string;
  hldAddition: string;
  budget: Budget;
}

/** What the chunker returns for a big request. */
interface ChunksAddition {
  design: LldDesign;
  chunks: OutlinedChunk[];
  before: string | null;
}

const hldAdditionPrompt: RolePrompt<AdditionInput, HldAddition> = {
  role: "planner",
  name: "hld_addition",
  system:
    "You are the planner in LarkCode, a coding harness that designs a solution and delivers it to a human in small " +
    "reviewed chunks.\n\n" +
    "The High Level Design (HLD) below is approved and its chunks are being delivered. The user has asked for something " +
    "more and wants it in this plan. Write only what the request adds to the design or changes in it. The user reads " +
    "just that, so never repeat what stays the same. Rules:\n" +
    "- summary says what is added and how it fits the design, in two to four sentences.\n" +
    "- changes lists what the approved design says that is different from now on, each as what it was and what it " +
    "becomes. Keep these few: chunks that are approved stay as they are, and a new chunk changes their code only " +
    "where the request needs it. Empty when nothing changes.\n" +
    "- requirements covers everything the request asks for, one checkable statement each, and nothing it doesn't.\n" +
    "- decisions holds each choice you made with its reason. Nobody can answer questions now, so where the request " +
    'leaves something open, choose, and begin that entry with "Assumed:".\n' +
    "- A new or changed screen keeps the design's look: say what is on it and how it behaves.\n\n" +
    writingGuide("spec"),
  schema: HldAdditionSchema,
  render: (input) => [
    {
      role: "user",
      content: [
        `Approved High Level Design:\n${input.spec}`,
        `The project as it is now:\n${input.project}`,
        `The plan's chunks:\n${renderChunks(input.plan)}`,
        `What the user asks for ("${input.title}"):\n${input.request}`,
        ...(input.revision
          ? [
              `Your last draft:\n${input.revision.previous.hld}`,
              `The user read it, with the chunks planned from it, and wants this changed: ${input.revision.feedback}\n` +
                "Write the whole addition again with that change, and keep what it doesn't affect as it is.",
            ]
          : []),
      ].join("\n\n"),
    },
  ],
};

/** The chunker's prompt: a plan's own instructions, asked for only the chunks that `hldAddition` adds. */
function chunksPrompt(existingPaths: readonly string[], plan: Plan): RolePrompt<ChunksInput, ChunksAddition> {
  const pending = new Set(plan.chunks.filter((chunk) => chunk.status === "pending").map((chunk) => chunk.id));
  return {
    role: "chunker",
    name: "lld_addition",
    system: outlinePrompt(existingPaths).system,
    schema: z
      .strictObject({
        design: LldDesignSchema,
        chunks: z.array(OutlinedChunkSchema).min(1).max(MAX_PLAN_CHUNKS),
        before: ChunkIdSchema.nullable(),
      })
      .transform((addition) => ({
        ...addition,
        chunks: repairOutlineChunks(addition.chunks, existingPaths),
        // Only a chunk that isn't written yet can wait for these.
        before: addition.before !== null && pending.has(addition.before) ? addition.before : null,
      }))
      .superRefine((addition, ctx) => {
        for (const issue of [...lldIssues(addition.design, false), ...outlineIssues(addition.chunks, existingPaths)]) {
          ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
        }
      }),
    render: (input) => [
      {
        role: "user",
        content: [
          `Approved High Level Design:\n${input.spec}`,
          `The LLD as it is:\n${input.lld || "(none)"}`,
          `The project as it is now:\n${input.project}`,
          `The plan's chunks:\n${renderChunks(input.plan)}`,
          LLD_CHANGES_RULE,
          `Line budget per chunk (lines added plus removed, not counting test files): aim for ${input.budget.targetMin} ` +
            `to ${input.budget.targetMax}. A boilerplate chunk may go up to ${input.budget.boilerplateMax}.`,
          `The user asked for something more while these chunks are being delivered ("${input.title}"):\n${input.request}`,
          `What that adds to the HLD:\n${input.hldAddition}`,
          "Write the design and the chunks for this addition only. The chunks above stay as they are: never plan " +
            "their work again, and where approved code has to change, a new chunk changes it. Number the new chunks from " +
            "001, and let dependsOn name only new ones. They come after every chunk above, so they may use and change what those add. " +
            "Only when a chunk that is still pending can't be built right without them, set before to the id of the " +
            "first such chunk: they then come before it and can't count on it or on the ones after it. Otherwise " +
            "before is null.",
          ...(input.revision
            ? [
                `Your last draft:\n${input.revision.previous.lld}\n\nIts chunks:\n${JSON.stringify(input.revision.previous.chunks.map(asOutlined))}`,
                `The user wants this changed: ${input.revision.feedback}\nKeep what that doesn't affect as it is.`,
              ]
            : []),
        ].join("\n\n"),
      },
    ],
  };
}

function renderChunks(plan: Plan): string {
  return plan.chunks.map((c) => `- ${c.id} ${c.title} (${c.status}): ${c.intent}`).join("\n");
}

function asOutlined({ status: _status, attempts: _attempts, ...chunk }: PlanChunk): Partial<PlanChunk> {
  return chunk;
}

/** What `draftPlanAddition` needs. */
export interface PlanAdditionContext extends Omit<AdditionInput, "project"> {
  root: string;
  lld: string;
  budget: Budget;
  /** The project's conversation language, for the headings. */
  language: Language;
  /** Images the user attached to the request; only the planner sees them. */
  images: readonly MessageImage[];
  providerFor: (role: Role) => ModelProvider;
  signal?: AbortSignal;
}

/**
 * Drafts what a big request changes in the plan being delivered: the planner writes what it adds to the HLD, then the
 * chunker its design and its chunks. Reads the project as it is now and changes nothing.
 * @throws LarkCodeError when a model fails.
 */
export async function draftPlanAddition(context: PlanAdditionContext): Promise<PlanAddition> {
  const { root, plan, request, revision, images, language, providerFor, signal } = context;
  const [planner, chunker] = [providerFor("planner"), providerFor("chunker")];
  const git = new GitHelper(root, { signal });
  const snapshot = await readProjectSnapshot(await git.listFiles(), workingTreeReader(root));
  const shown = await snapshotFor(snapshot, [planner, chunker], {
    text: revision ? `${request}\n${revision.feedback}` : request,
  });
  const explorer = snapshotExplorer((paths) => workingTreeSource(git, root, paths), shown);
  const input = { ...context, project: renderSnapshot(shown) };
  const { value: hld } = await runRole(planner, hldAdditionPrompt, input, { signal, images, explorer });
  const hldAddition = renderHldAddition(hld, translator(language));

  // The new chunks may also change what the chunks still to come will have added.
  const paths = [...new Set([...snapshot.paths, ...plan.chunks.flatMap((chunk) => chunk.files)])];
  const { value } = await runRole(chunker, chunksPrompt(paths, plan), { ...input, hldAddition }, { signal, explorer });
  return {
    hld: hldAddition,
    lld: renderLldAddition(value.design, language),
    chunks: value.chunks.map((chunk) => ({ ...chunk, status: "pending", attempts: [] })),
    before: value.before,
  };
}

function renderHldAddition({ summary, changes, requirements, decisions }: HldAddition, say: TextTag): string {
  const list = (heading: string, items: readonly string[]) =>
    items.length === 0 ? [] : [`### ${heading}\n\n${items.map((item) => `- ${item.trim()}`).join("\n")}`];
  return [
    summary.trim(),
    ...list(say`Changes to the design`, changes),
    ...list(say`New requirements`, requirements),
    ...list(say`Decisions`, decisions),
  ].join("\n\n");
}

function renderLldAddition({ overview, fileStructure, diagrams, dataSchemas }: LldDesign, language: Language): string {
  const say = translator(language);
  return [
    overview.trim(),
    `${say`### File structure`}\n\n\`\`\`text\n${fileStructure.trim()}\n\`\`\``,
    ...(diagrams.length === 0 ? [] : [renderFigures(say`### Diagrams`, diagrams, language)]),
    `${say`### Data schemas`}\n\n${dataSchemas.trim()}`,
  ].join("\n\n");
}

/** A design document (`spec.md` or `lld.md`) with what a big request adds to it, unless it is in there already. */
export function withAddition(
  document: string,
  title: string,
  addition: string,
  { request, language = "en" }: { request?: string; language?: Language } = {},
): string {
  const say = translator(language);
  const asked = request === undefined ? "" : `\n\n${quote(say`You asked: ${request.trim()}`)}`;
  const section = `${say`## Added: ${title}`}${asked}\n\n${addition.trim()}`;
  if (document.includes(section)) return document;
  const log = decisionsLogAt(document);
  if (log === undefined) return `${document.trimEnd()}\n\n${section}\n`;
  return `${document.slice(0, log).trimEnd()}\n\n${section}\n\n${document.slice(log)}`;
}

function quote(text: string): string {
  return text
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
}
