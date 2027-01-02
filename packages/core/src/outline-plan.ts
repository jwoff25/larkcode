import { LANGUAGES, type Language, translator } from "@larkcode/i18n";
import type { Message, ModelProvider } from "@larkcode/providers";
import {
  type Budget,
  ChunkIdSchema,
  fileKind,
  type Plan,
  type PlanChunk,
  PlanItemSchema,
  ProjectPathSchema,
  SUPPORT_ITEM_KINDS,
} from "@larkcode/schema";
import { z } from "zod";
import { hasProgram, LLD_CHANGES_RULE } from "./changes-only.js";
import {
  CHUNK_TITLE_RULE,
  chunkIdAt,
  MAX_PLAN_CHUNKS,
  type PlanIssue,
  PROTECTED_FILES_RULE,
  RUNNABLE_FIRST_RULE,
  SMALL_CHANGE_MAX_LINES,
  SPLIT_BY_FEATURE_RULE,
} from "./chunk-plan.js";
import { DESIGN_PLAN_RULE, mocksOf } from "./design-code.js";
import { type EntryPoint, renderEntryPoints } from "./entry-points.js";
import { refineUniquePaths } from "./file-content.js";
import type { ProjectExplorer } from "./project-tools.js";
import { type RolePrompt, runRole } from "./roles.js";
import { isPrivatePath } from "./snapshot.js";
import { DIAGRAM_RULES, FLOW_DIAGRAM_KINDS, REVISE_IN_PLACE_RULE, renderFigures, SpecDiagramSchema } from "./spec.js";
import { writingGuide } from "./writing-guide.js";

/** One chunk of a just-in-time plan, as the chunker outlines it: what it adds, item by item, but no code. */
export const OutlinedChunkSchema = z.strictObject({
  id: ChunkIdSchema,
  title: z.string().min(1).max(100),
  intent: z.string().min(1),
  /** Any project path: a private one (see `isPrivatePath`) is dropped by `repairOutlineChunks`, not refused. */
  files: z
    .array(ProjectPathSchema)
    .min(1)
    .superRefine((files, ctx) =>
      refineUniquePaths(
        files.map((path) => ({ path })),
        ctx,
      ),
    ),
  dependsOn: z.array(ChunkIdSchema),
  verify: z.string().min(1),
  boilerplate: z.boolean(),
  /** The chunker's estimate of the lines the chunk adds plus removes. */
  estLines: z.int().nonnegative(),
  items: z.array(PlanItemSchema).min(1),
});
export type OutlinedChunk = z.infer<typeof OutlinedChunkSchema>;

/** The longest code snippet (in lines) a Low Level Design may hold: it illustrates, it doesn't implement. */
export const MAX_LLD_SNIPPET_LINES = 15;

/** At most this many diagrams go in a Low Level Design. */
export const MAX_LLD_DIAGRAMS = 10;

/**
 * The Low Level Design (LLD): the implementation details the chunks are written from. Rendered into `lld.md`, shown
 * to the user with the plan, and given to the chunker with every chunk so the code stays on target.
 */
export const LldDesignSchema = z.strictObject({
  /** Markdown: the approach, each component's responsibility, interface and error handling, and how it is tested. */
  overview: z.string().min(1),
  /** The files and folders the plan leaves (in an existing project, those it changes), as an indented tree with roles. */
  fileStructure: z.string().min(1),
  /** The architecture first, then a UML diagram for each user flow, then class or entity diagrams where useful. */
  diagrams: z.array(SpecDiagramSchema).max(MAX_LLD_DIAGRAMS),
  /** Markdown: data models, storage tables or collections, API requests and responses, events and their payloads. */
  dataSchemas: z.string().min(1),
});
export type LldDesign = z.infer<typeof LldDesignSchema>;

/** The chunker's outline of a just-in-time plan: the Low Level Design and its chunks. */
export interface OutlineOutput {
  design: LldDesign;
  chunks: OutlinedChunk[];
}

/**
 * Problems with a Low Level Design: code blocks long enough to be whole functions and, when it `needsDiagrams`, a
 * missing architecture or flow diagram. Pure, so it runs inside schema validation.
 */
export function lldIssues(design: LldDesign, needsDiagrams: boolean): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const texts: [keyof LldDesign, string][] = [
    ["overview", design.overview],
    ["dataSchemas", design.dataSchemas],
  ];
  for (const [field, text] of texts) {
    for (const block of text.match(/```[^\n]*\n[\s\S]*?```/g) ?? []) {
      const lines = block.split("\n").length - 2;
      if (lines > MAX_LLD_SNIPPET_LINES) {
        issues.push({
          path: ["design", field],
          message: `a ${lines}-line code block is too long for the LLD: show at most ${MAX_LLD_SNIPPET_LINES} lines of the important part, or pseudocode, never a whole function`,
        });
      }
    }
  }
  if (!needsDiagrams) return issues;
  const kinds = new Set(design.diagrams.map((d) => d.kind));
  if (!kinds.has("architecture")) {
    issues.push({ path: ["design", "diagrams"], message: "the LLD needs an architecture diagram first" });
  }
  if (!FLOW_DIAGRAM_KINDS.some((kind) => kinds.has(kind))) {
    issues.push({
      path: ["design", "diagrams"],
      message: "the LLD needs a UML sequence, activity or state diagram for each user flow",
    });
  }
  return issues;
}

/** Renders a Low Level Design as the Markdown in `lld.md`. */
export function renderLld(design: LldDesign, title: string, language: Language = "en"): string {
  const say = translator(language);
  return [
    `# ${title}`,
    `_${say`Low Level Design (LLD)`}_`,
    `${say`## Overview`}\n\n${design.overview.trim()}`,
    `${say`## File structure`}\n\n\`\`\`text\n${design.fileStructure.trim()}\n\`\`\``,
    renderFigures(say`## Diagrams`, design.diagrams, language),
    `${say`## Data schemas`}\n\n${design.dataSchemas.trim()}`,
  ]
    .join("\n\n")
    .concat("\n");
}

/**
 * How the chunker orders a just-in-time plan: forwards from what runs, one piece of behaviour per chunk, with every
 * type, constant, config value and dependency arriving with the code that uses it.
 */
export const JUST_IN_TIME_ORDER_RULE =
  "- Divide the work the way a programmer writes it by hand, not the way it looks from above when finished. Work " +
  "forwards by functionality: start from what runs and add one working piece of behaviour per chunk, following " +
  "the program's flow. Never work backwards from the design: no chunk of only types, only constants, only " +
  "helpers or only config.\n" +
  "- A type, enum, constant, config value or dependency arrives in the first chunk whose code uses it, never " +
  "earlier, and its item names that code in usedBy. A shared types or constants file starts with what its first " +
  "chunk needs and grows chunk by chunk (action change).\n" +
  "- Split a big file across chunks by functionality: its first chunk sets it up with the functions that chunk " +
  "needs, later chunks add or fill in one related group of functions each.\n" +
  "- An interface (or abstract class, protocol, trait) comes in the same chunk as something that implements it.\n" +
  "- Build and run commands (package.json scripts, Gradle tasks, Makefile targets, Dockerfiles, CI) and " +
  "dependencies arrive in the chunk where the code they build or run is ready. A manifest starts with only what " +
  "its first chunk needs.\n" +
  "- Unit tests go in the same chunk as the code they test, never a later one.\n" +
  "- Every chunk must leave the project building and its tests passing.";

/** Tells the chunker how chunk ids work when it corrects an outline. */
const RENUMBERING_NOTE =
  "The chunks' order is their order in the list. Give a new chunk an id no chunk has, and name chunks by the ids " +
  "they have now in dependsOn: LarkCode renumbers them all afterwards.";

/**
 * The outline that `lld` and `plan` were made from, given its `design`, or undefined when the design isn't the one
 * `lld` shows (the user edited it) or the plan wasn't outlined chunk by chunk.
 */
export function outlineBehind(design: unknown, lld: string, title: string, plan: Plan): OutlineOutput | undefined {
  const parsed = LldDesignSchema.safeParse(design);
  if (!parsed.success) return undefined;
  if (!LANGUAGES.some((language) => renderLld(parsed.data, title, language) === lld)) return undefined;
  const chunks = plan.chunks.map(({ status: _status, attempts: _attempts, overBudget: _overBudget, ...chunk }) =>
    OutlinedChunkSchema.safeParse(chunk),
  );
  return chunks.every((chunk) => chunk.success)
    ? { design: parsed.data, chunks: chunks.map((chunk) => chunk.data) }
    : undefined;
}

/** Input to the outline prompt. */
export interface OutlinePromptInput {
  spec: string;
  /** The project as it is now, as prompt text (see `renderSnapshot`). */
  project: string;
  budget: Budget;
  /** Set when the user asked for changes at PLAN_REVIEW: the current LLD (`lld.md`) and chunks, and the feedback.
   * `previous` is the outline behind them, when the user hasn't edited it: the chunker then sends only corrections. */
  revision?: { lld: string; plan: Plan; feedback: string; previous?: OutlineOutput };
  /** For a plan written afresh after starting over: what the user asked for in the new plan. */
  guidance?: string;
  /** True for a request from the chat split by feature: one chunk for each (see `SPLIT_BY_FEATURE_RULE`). */
  quick?: boolean;
  /** Files the project's scripts run that don't exist yet: the chunker delivers these early. */
  entryPoints?: readonly EntryPoint[];
}

/**
 * Problems that make an outline impossible to follow chunk by chunk: ids out of sequence, dependencies on later
 * chunks, items in files the chunk doesn't list (or files with no item), something added twice or changed before it
 * exists, a type, constant, config value or dependency that no code in its chunk uses, and boilerplate chunks with
 * program code in them. `existingPaths` are the project's files before the plan. Pure, so it runs inside schema
 * validation and its messages go back to the model.
 */
export function outlineIssues(chunks: readonly OutlinedChunk[], existingPaths: readonly string[]): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const existing = new Set(existingPaths);
  const added = new Set<string>();
  const touched = new Set<string>();
  chunks.forEach((chunk, i) => {
    const at = (...rest: (string | number)[]) => ["chunks", i, ...rest];
    const id = chunkIdAt(i);
    if (chunk.id !== id) issues.push({ path: at("id"), message: `chunk ${i + 1} must have id ${id}` });
    for (const dep of chunk.dependsOn) {
      if (dep >= id) issues.push({ path: at("dependsOn"), message: `chunk ${id} can only depend on earlier chunks` });
    }
    if (chunk.boilerplate) {
      const code = chunk.files.filter((file) => fileKind(file) === "code");
      if (code.length > 0) {
        issues.push({
          path: at("boilerplate"),
          message: `chunk ${id} is marked boilerplate but has program code (${code.join(", ")}); only scaffolding, config and data may be boilerplate`,
        });
      }
    }
    const names = chunk.items.map((item) => item.name);
    for (const file of chunk.files.filter(isPrivatePath)) {
      issues.push({
        path: at("files"),
        message: `chunk ${id} only changes ${file}, which LarkCode never writes (.harness and .git folders)`,
      });
    }
    for (const file of chunk.files) {
      if (!chunk.items.some((item) => item.file === file)) {
        issues.push({ path: at("items"), message: `chunk ${id} lists ${file} but no item says what it adds there` });
      }
    }
    chunk.items.forEach((item, j) => {
      const itemAt = (...rest: string[]) => at("items", j, ...rest);
      const key = `${item.name} in ${item.file}`;
      if (!chunk.files.includes(item.file)) {
        issues.push({ path: itemAt("file"), message: `${key} is in a file chunk ${id} doesn't list` });
      }
      if (item.action === "add" && added.has(key)) {
        issues.push({ path: itemAt("action"), message: `${key} is added twice; later chunks use action change` });
      }
      if (item.action === "change" && !added.has(key) && !touched.has(item.file) && !existing.has(item.file)) {
        issues.push({
          path: itemAt("action"),
          message: `chunk ${id} changes ${key}, which nothing before it adds; use action add`,
        });
      }
      if (item.action === "add" && SUPPORT_ITEM_KINDS.has(item.kind)) {
        if (item.usedBy === undefined || item.usedBy === item.name || !names.includes(item.usedBy)) {
          issues.push({
            path: itemAt("usedBy"),
            message:
              `${item.kind} ${key} must be used by code in chunk ${id}: set usedBy to the name of another item of ` +
              "this chunk that uses it, or move it to the first chunk whose code needs it",
          });
        }
      }
    });
    for (const item of chunk.items) {
      added.add(`${item.name} in ${item.file}`);
      touched.add(item.file);
    }
  });
  return issues;
}

/**
 * Fixes the outline mistakes that have one obvious fix, so they don't cost a whole new outline (minutes of thinking
 * for a slow model): ids out of sequence are renumbered (and `dependsOn` follows), dependencies on the chunk itself or
 * later ones are dropped, items in a file LarkCode never writes (`.harness`, `.git`) are dropped unless that
 * would empty the chunk, a file an item is in joins the chunk's files and a listed file with no item leaves them,
 * `boilerplate` is cleared on a chunk with program code, a second `add` of the same thing becomes `change` and a
 * `change` of something that doesn't exist yet becomes `add`, and a support item whose `usedBy` names nothing in its
 * chunk is pointed at the chunk's first other item that isn't support. What is left for `outlineIssues` needs the
 * model: a support item alone in its chunk. Pure.
 */
export function repairOutlineChunks(
  chunks: readonly OutlinedChunk[],
  existingPaths: readonly string[],
): OutlinedChunk[] {
  const renamed = new Map(chunks.map((chunk, i) => [chunk.id, chunkIdAt(i)]));
  const existing = new Set(existingPaths);
  const added = new Set<string>();
  const touched = new Set<string>();
  return chunks.map((chunk, i) => {
    const id = chunkIdAt(i);
    const earlier = new Set(chunks.slice(0, i).map((_, j) => chunkIdAt(j)));
    const dependsOn = [
      ...new Set(chunk.dependsOn.map((dep) => renamed.get(dep) ?? dep).filter((dep) => earlier.has(dep))),
    ];
    // A private file (`.harness`, `.git`) can't be written, so its items leave the chunk rather than cost a
    // new outline; `outlineIssues` still flags a chunk that is nothing but protected files.
    const writable = chunk.items.filter((item) => !isPrivatePath(item.file));
    const kept = writable.length > 0 ? writable : chunk.items;
    const items = kept.map((item) => {
      const key = `${item.name} in ${item.file}`;
      const exists = added.has(key) || touched.has(item.file) || existing.has(item.file);
      const action =
        item.action === "add" && added.has(key) ? "change" : item.action === "change" && !exists ? "add" : item.action;
      return { ...item, action } as const;
    });
    const names = items.map((item) => item.name);
    const user = items.find((item) => !SUPPORT_ITEM_KINDS.has(item.kind))?.name;
    const linked = items.map((item) => {
      const isUnlinked =
        item.action === "add" &&
        SUPPORT_ITEM_KINDS.has(item.kind) &&
        (item.usedBy === undefined || item.usedBy === item.name || !names.includes(item.usedBy));
      return isUnlinked && user !== undefined ? { ...item, usedBy: user } : item;
    });
    const itemFiles = linked.map((item) => item.file).filter((file) => !isPrivatePath(file));
    const files = [...new Set([...chunk.files.filter((file) => itemFiles.includes(file)), ...itemFiles])];
    for (const item of linked) {
      added.add(`${item.name} in ${item.file}`);
      touched.add(item.file);
    }
    return {
      ...chunk,
      id,
      dependsOn,
      files: files.length === 0 ? chunk.files : files,
      boilerplate: chunk.boilerplate && files.every((file) => fileKind(file) !== "code"),
      items: linked,
    };
  });
}

/** Whether the whole plan is no bigger than a small change (`SMALL_CHANGE_MAX_LINES`), so its design needs no diagrams. */
function isSmallWork(chunks: readonly OutlinedChunk[]): boolean {
  let lines = 0;
  for (const chunk of chunks) lines += chunk.estLines;
  return lines <= SMALL_CHANGE_MAX_LINES;
}

/**
 * The outline's output schema for one project: shape, then `repairOutlineChunks`, then `lldIssues` and the
 * `outlineIssues` the repair couldn't fix.
 */
export function outlineOutputSchema(existingPaths: readonly string[], quick = false): z.ZodType<OutlineOutput> {
  return z
    .strictObject({ design: LldDesignSchema, chunks: z.array(OutlinedChunkSchema).min(1).max(MAX_PLAN_CHUNKS) })
    .transform((outline) => ({ ...outline, chunks: repairOutlineChunks(outline.chunks, existingPaths) }))
    .superRefine((outline, ctx) => {
      // Work in an existing project may leave its architecture and its flows as they are.
      const needsDiagrams = !quick && !hasProgram(existingPaths) && !isSmallWork(outline.chunks);
      const issues = [...lldIssues(outline.design, needsDiagrams), ...outlineIssues(outline.chunks, existingPaths)];
      for (const issue of issues) {
        ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
      }
    });
}

/** The chunker's prompt for a just-in-time plan. */
export function outlinePrompt(
  existingPaths: readonly string[],
  quick = false,
): RolePrompt<OutlinePromptInput, OutlineOutput> {
  return {
    role: "chunker",
    name: "chunk_plan",
    system:
      "You are the chunker in LarkCode, a coding harness that delivers an implementation to a human in small " +
      "chunks, each reviewed and explained before the next.\n\n" +
      "Write the Low Level Design (LLD) for the approved High Level Design (HLD): first the design, then the " +
      "ordered chunks that build it.\n\n" +
      "The design holds the nitty-gritty implementation details the HLD leaves out, fitted to the existing " +
      "project: overview (the approach; each component's responsibility, interface and error handling; how it is " +
      "tested), fileStructure (the project's files and folders after the plan, as an indented tree with each " +
      "entry's role), diagrams and dataSchemas (data models, storage, API requests and responses, events and their " +
      "payloads, as Markdown tables or short type sketches). Never write whole functions: illustrate an important " +
      `point with a short snippet or pseudocode, at most ${MAX_LLD_SNIPPET_LINES} lines.\n\n` +
      `${DIAGRAM_RULES}\n\n` +
      "Fit the design to the work. When all of it comes to about " +
      `${SMALL_CHANGE_MAX_LINES} lines or fewer, keep overview and dataSchemas to a few sentences each ("None." when ` +
      "nothing is stored or exchanged), show only the files that change in fileStructure, and leave out every " +
      "diagram that wouldn't tell the user something the text doesn't: none at all is fine then.\n\n" +
      "Then the chunks. Don't write code: each chunk's code is written later, " +
      "when the user reaches it, against the project as it is then. So the plan must carry everything needed to " +
      "write that code on target: in items, list every function, class, component, route, type, constant, config " +
      "value, dependency, script and test the chunk adds or changes, with its file and, in detail, its signature, " +
      "values or behaviour. Together the items must cover everything the spec asks for; anything left out of them " +
      "will be missing from the project. The request, the user's answers and their feedback are quoted at the top of " +
      "the HLD, and they are decisions: follow each to the letter, and where two disagree, or the HLD's own text reads " +
      "differently, the user's latest words win. Before you finish, go through them and the requirements one by one, " +
      "and check that an item delivers each and that none contradicts it. Rules:\n" +
      `${JUST_IN_TIME_ORDER_RULE}\n` +
      `${PROTECTED_FILES_RULE}\n` +
      "- One piece of behaviour per chunk. A chunk may touch several files when that behaviour needs them, such as " +
      "a function, its test and the line that wires it in.\n" +
      "- Aim for the line budget, but never by leaving work out of the estimate: estLines is how many lines the chunk " +
      "will really add plus remove, tests left out, and the user plans their reading by it. Add it up from the items, " +
      "each with its signature, doc comment, error handling and the lines that wire it in: about 20 for an ordinary " +
      "one, and often 60 or more for a screen or a drawing. When a chunk comes out far over the budget, move a second " +
      "piece of behaviour out of it if it has one, and otherwise give the real number. One that comes out small stays small: " +
      "don't put unrelated work in it to fill the budget. Work that fits one chunk is one chunk; never split a piece of behaviour, or add work, to have more of them. Number them 001, 002, ... in " +
      "order. dependsOn lists the earlier chunks a chunk builds on.\n" +
      "- files lists every file the chunk changes, and every file has at least one item.\n" +
      "- boilerplate is only for chunks of scaffolding, config or data with no program code.\n" +
      `${CHUNK_TITLE_RULE}\n` +
      `${RUNNABLE_FIRST_RULE}\n` +
      "- intent says what the chunk adds and why, in one or two sentences; verify is a command or a plain check " +
      "the user can run after the chunk.\n\n" +
      writingGuide("plan"),
    schema: outlineOutputSchema(existingPaths, quick),
    render: (input) => {
      const request: Message = { role: "user", content: renderOutlineRequest(input, hasProgram(existingPaths)) };
      const { revision } = input;
      if (!revision?.previous) return [request];
      return [
        request,
        { role: "assistant", content: JSON.stringify(revision.previous) },
        {
          role: "user",
          content: `The user read your LLD and its chunks. Their feedback: ${revision.feedback}\n\n${REVISE_IN_PLACE_RULE} ${RENUMBERING_NOTE}`,
        },
      ];
    },
    draftOf: ({ revision }) => revision?.previous,
  };
}

function renderOutlineRequest(input: OutlinePromptInput, isExisting: boolean): string {
  const { spec, project, budget, revision, guidance, quick, entryPoints = [] } = input;
  const parts = [
    `Approved High Level Design:\n${spec}`,
    ...(mocksOf(spec).length === 0 ? [] : [DESIGN_PLAN_RULE]),
    `The project as it is now:\n${project}`,
    ...(isExisting ? [LLD_CHANGES_RULE] : []),
    `Line budget per chunk (lines added plus removed, not counting test files): aim for ${budget.targetMin} to ` +
      `${budget.targetMax}. A boilerplate chunk may go up to ${budget.boilerplateMax}.`,
  ];
  if (entryPoints.length > 0) {
    parts.push(
      `Entry points the project's scripts run that don't exist yet:\n${renderEntryPoints(entryPoints).join("\n")}\n` +
        "Deliver each in the earliest chunk it can build in, as a minimal version that starts.",
    );
  }
  if (quick) parts.push(SPLIT_BY_FEATURE_RULE);
  if (guidance) {
    parts.push(
      `The user threw away the previous plan and wants a completely new one, written from scratch from the design above ` +
        `(don't try to recreate an earlier plan). Their instructions for it: ${guidance}`,
    );
  }
  if (revision && !revision.previous) {
    parts.push(
      `The current LLD:\n${revision.lld}\n\nIts chunks:\n${JSON.stringify(revision.plan)}\n\nRevise both to ` +
        `address this feedback from the user: ${revision.feedback}\nKeep what the feedback doesn't affect as it is.`,
    );
  }
  return parts.join("\n\n");
}

/** Progress reported while a just-in-time plan is written. */
export type OutlineEvent = { type: "plan-outlining" };

/** What `writeOutline` needs. */
export interface WriteOutlineContext {
  chunker: ModelProvider;
  input: OutlinePromptInput;
  /** The project's files before the plan, so items may change what is already there. */
  existingPaths: readonly string[];
  /** Lets the chunker look at project files the request leaves out. */
  explorer?: ProjectExplorer;
  onProgress: (event: OutlineEvent) => void;
  signal?: AbortSignal;
}

/** A just-in-time plan: its Low Level Design and its chunks. */
export interface Outline {
  design: LldDesign;
  chunks: PlanChunk[];
}

/**
 * Has the chunker write the Low Level Design and outline a just-in-time plan: one model call (retried with the
 * problems while the outline fails `lldIssues` or `outlineIssues`), no code and no builds. Each chunk's code is
 * written and checked when the user reaches it.
 * @throws LarkCodeError when the chunker fails or never writes a valid outline.
 */
export async function writeOutline(context: WriteOutlineContext): Promise<Outline> {
  const { chunker, input, existingPaths, explorer, onProgress, signal } = context;
  onProgress({ type: "plan-outlining" });
  const { value } = await runRole(chunker, outlinePrompt(existingPaths, input.quick), input, { signal, explorer });
  return {
    design: value.design,
    chunks: value.chunks.map((chunk) => ({
      id: chunk.id,
      title: chunk.title,
      intent: chunk.intent,
      files: chunk.files,
      estLines: chunk.estLines,
      dependsOn: chunk.dependsOn,
      verify: chunk.verify,
      status: "pending",
      attempts: [],
      boilerplate: chunk.boilerplate,
      items: chunk.items,
    })),
  };
}
