import type { Budget, ChunkId, PlanChunk } from "@larkcode/schema";
import { truncateDiff } from "./chunk-code.js";
import { CHUNK_TITLE_RULE, HUMAN_ORDER_RULE, PROTECTED_FILES_RULE, RUNNABLE_FIRST_RULE } from "./chunk-plan.js";
import { CODE_CRAFT_RULES } from "./code-craft.js";
import { designCodeRuleFor } from "./design-code.js";
import type { FileContent } from "./git.js";
import { nextFreeChunkId, type ReplanOutput, type ReplanShape, replanOutputSchema } from "./replan-plan.js";
import type { RolePrompt } from "./roles.js";
import { renderCurrentFile, renderFile } from "./snapshot.js";
import { writingGuide } from "./writing-guide.js";

/** Input to the re-plan prompt. */
export interface ReplanPromptInput {
  spec: string;
  conventions: string;
  trigger: PlanChunk;
  /** What changed in the trigger chunk, one line each. */
  reasons: readonly string[];
  /** How the project departs from what the plan expected after the trigger chunk: a unified diff, planned → actual. */
  departures: string;
  shape: ReplanShape;
  /** The old planned contents of each affected chunk's files after that chunk. */
  planned: readonly { chunkId: ChunkId; files: readonly FileContent[] }[];
  /** The project as it is now, for the changed files and the affected chunks' files; undefined: doesn't exist. */
  current: readonly { path: string; content: string | undefined }[];
  budget: Budget;
  /** Set when the user asked for changes to a proposed re-plan. */
  revision?: { previous: ReplanOutput; feedback: string };
  /** Set on a retry: the previous re-plan and what was wrong with it. */
  problems?: { previous: ReplanOutput; issues: readonly string[] };
}

/** The chunker's prompt for a minimal re-plan of the chunks after a change. */
export function replanPrompt(shape: ReplanShape): RolePrompt<ReplanPromptInput, ReplanOutput> {
  return {
    role: "chunker",
    name: "replan",
    system:
      "You are the chunker in LarkCode, a coding harness that delivers a planned implementation to a human in " +
      "small chunks, each reviewed before the next.\n\n" +
      "The user changed direction in the chunk they just approved, so the rest of the plan must adapt. Re-plan as " +
      "little as possible. Rules:\n" +
      '- List every chunk after the approved one, in order. Keep each unaffected chunk exactly as it is with {"kind":"keep","id":...}, in its original order.\n' +
      '- Regenerate only the affected chunks, as {"kind":"new",...} entries. A new chunk that replaces one affected ' +
      "chunk keeps its id (modified); one that adds work gets a new id (added). Every affected chunk is replaced " +
      'exactly once or listed in "removed" with a reason.\n' +
      "- The user's code wins. Build on the project as it is now, follow the user's direction and the spec's " +
      "decisions log, and never undo their changes.\n" +
      "- contents gives the full contents of each of a new chunk's files after that chunk. Applying the chunks in " +
      "order must leave the project building after every chunk. Don't change files a later kept chunk changes.\n" +
      "- Size new chunks to the line budget (test files don't count); one piece of behaviour per chunk. dependsOn " +
      "lists earlier chunks a chunk builds on. " +
      "reason says in one sentence why the chunk changed, for the user.\n" +
      CHUNK_TITLE_RULE +
      "\n" +
      RUNNABLE_FIRST_RULE +
      "\n" +
      PROTECTED_FILES_RULE +
      "\n" +
      HUMAN_ORDER_RULE +
      "\n\n" +
      `${CODE_CRAFT_RULES}\n\n` +
      writingGuide("plan"),
    schema: replanOutputSchema(shape),
    render: (input) => renderReplanMessages(input),
    draftOf: ({ problems, revision }) => problems?.previous ?? revision?.previous,
  };
}

function renderReplanMessages(input: ReplanPromptInput): { role: "user" | "assistant"; content: string }[] {
  const { spec, conventions, trigger, reasons, departures, shape, planned, current, budget, revision, problems } =
    input;
  const affected = new Set(shape.affected);
  const describe = (c: PlanChunk) =>
    `- ${c.id} [${affected.has(c.id) ? "AFFECTED" : "keep"}] ${c.title} (${c.files.join(", ")}; depends on ${c.dependsOn.join(", ") || "nothing"}; ${c.status}): ${c.intent}`;
  const parts = [
    `Approved spec:\n${spec}`,
    ...designCodeRuleFor(spec),
    `Conventions:\n${conventions}`,
    `The user just approved chunk ${trigger.id} (${trigger.title}). What changed:\n${reasons.map((r) => `- ${r}`).join("\n")}`,
    `How the project now differs from what the plan expected after chunk ${trigger.id} (planned → actual):\n${truncateDiff(departures)}`,
    `Chunks already done:\n${shape.done.map((c) => `- ${c.id} ${c.title}`).join("\n")}`,
    `The chunks after it in the current plan:\n${shape.remaining.map(describe).join("\n")}`,
    ...planned.map(
      ({ chunkId, files }) =>
        `Chunk ${chunkId} as planned before the change:\n${files.map((f) => renderFile(f.path, f.content)).join("\n\n")}`,
    ),
    ...current.map(({ path, content }) =>
      content === undefined ? `${path} doesn't exist now.` : renderCurrentFile(path, content),
    ),
    `New chunk ids start at ${nextFreeChunkId(shape)}.`,
    `Line budget per chunk (lines added plus removed): aim for ${budget.targetMin} to ${budget.targetMax}. A chunk ` +
      `marked boilerplate may go up to ${budget.boilerplateMax}.`,
  ];
  if (revision) {
    parts.push(
      `Your previous re-plan:\n${JSON.stringify(revision.previous)}\n\nRevise it to address this feedback from the ` +
        `user: ${revision.feedback}`,
    );
  }
  const messages: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: parts.join("\n\n") }];
  if (!problems) return messages;
  return [
    ...messages,
    { role: "assistant", content: JSON.stringify(problems.previous) },
    {
      role: "user",
      content: `That re-plan didn't pass LarkCode's checks:\n${problems.issues.map((i) => `- ${i}`).join("\n")}\n\nCorrect it.`,
    },
  ];
}
