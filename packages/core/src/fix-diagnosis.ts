import { type ModelProvider, StructuredOutputError, withPerCallText } from "@larkcode/providers";
import { z } from "zod";
import { LarkCodeError } from "./errors.js";
import type { ProjectExplorer } from "./project-tools.js";
import { type RolePrompt, runRole } from "./roles.js";

/**
 * What the chunker found wrong with a failed attempt, before it writes the fix: the cause, and the change that fixes
 * it. Asked for on its own, after a fresh look at the project, as the chat does it: the chat follows an error to the
 * file or setting it names and then fixes it in one go, where a fix round that had to diagnose, decide and rewrite
 * whole files in one reply, from what it read before anything failed, guessed.
 */
export const FixDiagnosisSchema = z.strictObject({
  /** The cause, in one or two sentences, naming the file, setting, package or command at fault. */
  cause: z.string().trim().min(1),
  /** The change that fixes it: which files change, and how. */
  fix: z.string().trim().min(1),
});
export type FixDiagnosis = z.infer<typeof FixDiagnosisSchema>;

/** What the chunker looks at the project for in a fix round (see `ProjectExplorer.lookAgain`). */
export const FIX_LOOK_FOCUS =
  "Your last attempt failed LarkCode's checks (the problems are above). Follow the error before you diagnose it: " +
  "read the files it names and the settings that decide it, such as path aliases in tsconfig.json, the versions in " +
  "the dependency manifest, or the code a missing name should come from. Don't reread files the request already shows.";

/** Added after a fix round's request: diagnose only, and write the files in the next reply. */
export const DIAGNOSE_ONLY =
  "Before you write any files, diagnose the failure. Reply only with `cause` (what is wrong and where, in one or two " +
  "sentences, naming the file, setting, package or command at fault) and `fix` (the change that fixes it: which " +
  "files change and how). Work it out from the error and the project, as a person reading the error would: is the " +
  "cause in this chunk's code, in another file or a tool's configuration, in a package or its version, or in the " +
  "environment? No file contents in this reply; you write the fix next.";

/** The prompt that asks for a `FixDiagnosis`, from the same request as the fix itself. */
export function diagnosisPrompt<TInput>(prompt: RolePrompt<TInput, unknown>): RolePrompt<TInput, FixDiagnosis> {
  return {
    role: prompt.role,
    name: "fix_diagnosis",
    system: prompt.system,
    schema: FixDiagnosisSchema,
    render: (input) => withPerCallText(prompt.render(input), DIAGNOSE_ONLY),
  };
}

/**
 * Has the chunker look at the project again with the failure in hand (when `explorer` can show more than the request
 * does) and diagnose it. Undefined when it can't produce a diagnosis: the fix round then goes ahead without one.
 * @throws whatever else stops the step (a cancel, a provider error).
 */
export async function diagnoseFailure<TInput>(
  chunker: ModelProvider,
  prompt: RolePrompt<TInput, unknown>,
  input: TInput,
  options: { signal?: AbortSignal; explorer?: ProjectExplorer },
): Promise<FixDiagnosis | undefined> {
  options.explorer?.lookAgain(prompt.role, FIX_LOOK_FOCUS);
  try {
    return (await runRole(chunker, diagnosisPrompt(prompt), input, options)).value;
  } catch (err) {
    if (fixRoundGaveUp(err) !== undefined) return undefined;
    throw err;
  }
}

/** The diagnosis as the first problem the fix is asked to solve. */
export function diagnosisIssue(diagnosis: FixDiagnosis): string {
  return (
    `Your diagnosis, from the error and the files you looked at: ${diagnosis.cause} The fix: ${diagnosis.fix} ` +
    "Make that fix now, unless the project shows the diagnosis is wrong."
  );
}

/** The narrated line for a diagnosis. */
export function diagnosisNote(diagnosis: FixDiagnosis): string {
  return `The chunker's diagnosis: ${diagnosis.cause} The fix: ${diagnosis.fix}`;
}

/**
 * Why a fix round stopped, when the chunker model gave no usable reply to it (every try cut off at the output limit,
 * say), or undefined for any other error (a cancel, a network failure), which still stops the step.
 */
export function fixRoundGaveUp(err: unknown): string | undefined {
  if (!(err instanceof LarkCodeError && err.cause instanceof StructuredOutputError)) return undefined;
  return `The chunker couldn't write a fix: ${err.cause.message}`;
}
