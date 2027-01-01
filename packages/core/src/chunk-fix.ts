import type { PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import type { AlternativeOutput, AlternativePromptInput, AlternativeReply } from "./alternative.js";
import { NOT_THE_CODE_RULE, notTheCodeField, PROVE_CAUSE_RULES } from "./bug-hunt.js";
import { EXISTING_TESTS_RULE, REPLY_FILE_RULES } from "./chunk-code.js";
import { type FileChangeRules, type FilesPrompt, LOOP_FILE_RULES } from "./chunk-loop.js";
import { CODE_CRAFT_RULES } from "./code-craft.js";
import { renderDesignCode } from "./design-code.js";
import { isLockfile } from "./generated-files.js";
import type { GitHelper } from "./git.js";
import { renderCurrentFile } from "./snapshot.js";
import { hasUserEdits } from "./user-edits.js";
import { writingGuide } from "./writing-guide.js";

/** The chunker's instructions for a chunk the user sent back with a problem in it. */
const fixSystem = (rules: FileChangeRules, causeRules: string) =>
  "You are the chunker in LarkCode, a coding harness that delivers a planned implementation to a human in small " +
  "chunks, each reviewed before the next.\n\n" +
  "The user tried this chunk and sent it back with something to fix. The project you see has the chunk's code in it, " +
  "as the user saw it. Change what they ask for and nothing else. Rules:\n" +
  "- Make the smallest change that really fixes it. Code the user didn't mention was fine: leave it exactly as it " +
  "is, and never write a file again that a few edits can fix.\n" +
  "- Find the cause before you change anything. It may lie in a file of an earlier chunk, which you may change too.\n" +
  causeRules +
  "- Everything the chunk did before has to keep working, and what the user asked for in earlier rounds stays fixed.\n" +
  "- What they want back the way it was goes back exactly: never write it from memory. Leave the tests that guard it " +
  "as they are.\n" +
  "- The chunk's size is settled: never cut or shorten it.\n" +
  "- Return the chunk's title and intent as they are. `approach` says in one sentence what you fixed.\n" +
  "- When your own checks show something that is still wrong, fix it, or tell the user in plain words before you " +
  "finish. Never report only what went well.\n" +
  `- ${rules.change}\n` +
  "- When a test can show the problem, add one to the project's own tests. Have it go the way the program goes when it " +
  "is really used: in through the same door (the command line, a request, the public function, the screen), with the " +
  "real parts in between and events in the order they really come, not one call to the function you changed.\n" +
  "- Check the fix where the user saw the problem, not only in the code: run what they ran, and compare its output " +
  "before and after; measure something seen on a screen there, when the project has a way to. A fix that changes " +
  "nothing there isn't one. A test that only reads the source as text proves nothing, nor does one that supplies by " +
  "itself what another part of the program should have.\n" +
  "- Also try the most and the least the fixed part has to handle: the largest or longest input it accepts, a very " +
  "short one, a full list, an empty one and, for something on a screen, the smallest one it supports.\n" +
  `- ${EXISTING_TESTS_RULE}\n` +
  "- Follow the conventions the user's edits taught.\n\n" +
  `${CODE_CRAFT_RULES}\n\n` +
  writingGuide("code");

const READ_BEFORE_RULE =
  "To put something back the way it was before the chunk, read the file with `read_file` and `before`, and copy it from there.";

/**
 * The prompt for a fix to the chunk the user just saw. `problems.previous` holds that chunk's files, or those of the
 * latest try at the fix; `alternative` is the prompt whose answer it shares, and the last argument the chunk to fix.
 */
export function chunkFixPrompt(
  alternative: FilesPrompt<AlternativePromptInput, AlternativeReply>,
  { approach, title, intent }: AlternativeOutput,
): FilesPrompt<AlternativePromptInput, AlternativeReply> {
  return {
    ...alternative,
    name: "chunk_fix",
    system: fixSystem(REPLY_FILE_RULES, PROVE_CAUSE_RULES),
    render: (input) => [{ role: "user", content: renderFix(input) }],
    loop: {
      ...alternative.loop,
      system: `${fixSystem(LOOP_FILE_RULES, PROVE_CAUSE_RULES + NOT_THE_CODE_RULE)}\n\n${READ_BEFORE_RULE}`,
      // Nothing it has to say, so a fix whose checks pass is done even when the model never calls `finish`.
      finish: z
        .strictObject({
          approach: z.string().optional().describe("What you fixed, in one sentence"),
          notTheCode: notTheCodeField,
        })
        .transform(({ notTheCode, ...said }) => ({
          approach: said.approach ?? approach,
          title,
          intent,
          ...(notTheCode ? { notTheCode } : {}),
        })),
      isFrugal: true,
    },
  };
}

function renderFix(input: AlternativePromptInput): string {
  const { spec, designCode, conventions, chunk, laterChunks, problems } = input;
  const earlier = chunk.attempts.slice(0, -1);
  const deleted = problems?.previous.deleted ?? [];
  return [
    `Approved spec:\n${spec}`,
    ...renderDesignCode(designCode),
    `Conventions:\n${conventions}`,
    laterChunks.length === 0
      ? "This is the last chunk."
      : `Chunks still to come:\n${laterChunks.map((c) => `- ${c.id} ${c.title}: ${c.intent}`).join("\n")}`,
    `This chunk (${chunk.id}): ${chunk.title}\nIntent: ${chunk.intent}`,
    ...(earlier.length === 0
      ? []
      : [
          `What the user said about earlier versions:\n${earlier
            .map(({ kind, reason }) => `- ${kind === "fix" ? "To fix" : "Rejected"}: ${reason ?? "(no reason given)"}`)
            .join("\n")}`,
        ]),
    ...(problems?.previous.files ?? []).map((file) => renderCurrentFile(file.path, file.content)),
    ...(deleted.length === 0 ? [] : [`The chunk deletes: ${deleted.join(", ")}`]),
    `What the user wants fixed:\n${chunk.attempts.at(-1)?.reason ?? "(no reason given)"}`,
    ...(problems === undefined || problems.issues.length === 0
      ? []
      : [
          "The files above have your last try at the fix in them. It didn't pass LarkCode's checks:\n" +
            `${problems.issues.map((issue) => `- ${issue}`).join("\n")}\n\nCorrect it.`,
        ]),
  ].join("\n\n");
}

/** Whether the chunk's newest attempt was sent back to be fixed rather than rejected. */
export function isFixing(chunk: PlanChunk): boolean {
  return chunk.attempts.at(-1)?.kind === "fix";
}

/**
 * The files of the chunk the user sent back to be fixed, for the fix to go on from; undefined when the newest attempt
 * isn't a fix, its code is no longer known, or the project's own copy of those files has changed since.
 */
export async function chunkToFix(
  git: GitHelper,
  chunk: PlanChunk,
  baseSha: string,
): Promise<AlternativeOutput | undefined> {
  const attempt = chunk.attempts.at(-1);
  if (attempt?.kind !== "fix" || attempt.sha === undefined) return undefined;
  const { sha } = attempt;
  // Its lockfiles are LarkCode's to bring in line again (see `withLockfiles`).
  const paths = (await git.changedFiles(`${sha}^`, sha, ["."])).filter((path) => !isLockfile(path));
  if (paths.length === 0 || (await hasUserEdits(git, `${sha}^`, baseSha, paths))) return undefined;
  const contents = await Promise.all(paths.map(async (path) => ({ path, content: await git.tryShowFile(sha, path) })));
  const deleted = contents.flatMap(({ path, content }) => (content === undefined ? [path] : []));
  return {
    approach: attempt.summary,
    title: chunk.title,
    intent: chunk.intent,
    files: contents.flatMap(({ path, content }) => (content === undefined ? [] : [{ path, content }])),
    ...(deleted.length > 0 ? { deleted } : {}),
  };
}
