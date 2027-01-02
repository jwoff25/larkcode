import { t } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import { z } from "zod";
import { narrate } from "./activity.js";
import { hideIfEnvFile } from "./env-files.js";
import { WritablePathSchema } from "./file-content.js";
import type { FileContent, GitHelper } from "./git.js";
import { type RolePrompt, type RunRoleOptions, runRole } from "./roles.js";
import { renderFile } from "./snapshot.js";

/** One small edit: `find`, copied exactly from the file, is replaced by `replace`. */
export const FileEditSchema = z.strictObject({ find: z.string().min(1), replace: z.string() });
export type FileEdit = z.infer<typeof FileEditSchema>;

/**
 * A file as a model changes it: small `edits` to a file that exists, or its full new `content`. Null counts as left
 * out, since some models fill in every field.
 */
export const FileChangeSchema = z
  .strictObject({
    path: WritablePathSchema,
    content: z.string().nullish(),
    edits: z.array(FileEditSchema).nullish(),
  })
  .superRefine((file, ctx) => {
    const hasContent = typeof file.content === "string";
    if (hasContent && (file.edits?.length ?? 0) > 0) {
      ctx.addIssue({ code: "custom", message: `${file.path} has both content and edits: give only one of them` });
    } else if (!hasContent && !file.edits) {
      ctx.addIssue({ code: "custom", message: `${file.path} needs either edits or content` });
    }
  });
export type FileChange = z.infer<typeof FileChangeSchema>;

/** Tells a model how to return the files it changes, as one item of a list of rules. */
export const FILE_CHANGES_RULE =
  "Return each file you change once, with either `edits` or `content`, never both. For a file that exists, use " +
  "`edits`, a list of {find, replace}: `find` is text copied exactly from the file as it is now, with its " +
  "indentation and without line numbers, and with enough around it to appear only once in the file; `replace` is " +
  "what goes in its place (empty to delete it). Keep each edit to the lines that change plus what makes it unique. " +
  "Edits to a file apply in order. Use `content`, the file's full new contents, only for a new file or when most of " +
  "the file changes. Read a file you haven't seen before you edit it.";

/** What came of applying a file's edits. */
export type EditResult = { ok: true; content: string } | { ok: false; problem: string };

/**
 * Applies `edits` in order to `content`. Each `find` must appear exactly once, so an edit never lands in the wrong
 * place; in a file with Windows line endings it may be written with plain ones. Pure.
 */
export function applyEdits(content: string, edits: readonly FileEdit[]): EditResult {
  const isWindows = content.includes("\r\n");
  const toFileEndings = (text: string) => (isWindows ? text.replace(/\r?\n/g, "\r\n") : text);
  let result = content;
  for (const [i, edit] of edits.entries()) {
    const find = toFileEndings(edit.find);
    const start = result.indexOf(find);
    const quoted = JSON.stringify(edit.find.length > 200 ? `${edit.find.slice(0, 200)}...` : edit.find);
    if (start === -1) return { ok: false, problem: `edit ${i + 1}'s find text isn't in the file: ${quoted}` };
    if (result.indexOf(find, start + 1) !== -1) {
      return { ok: false, problem: `edit ${i + 1}'s find text appears more than once in the file: ${quoted}` };
    }
    result = result.slice(0, start) + toFileEndings(edit.replace) + result.slice(start + find.length);
  }
  return { ok: true, content: result };
}

/** What came of applying the edits that fit: the file with them made, and what was wrong with the others. */
export interface PartialEditResult {
  content: string;
  /** How many of the edits were made. */
  applied: number;
  problems: string[];
}

/**
 * `applyEdits`, leaving out the edits that don't fit rather than all of them, so only those have to be written again.
 * Pure.
 */
export function applyFittingEdits(content: string, edits: readonly FileEdit[]): PartialEditResult {
  let result = content;
  const problems: string[] = [];
  edits.forEach((edit, i) => {
    const next = applyEdits(result, [edit]);
    if (next.ok) result = next.content;
    else problems.push(next.problem.replace("edit 1", `edit ${i + 1}`));
  });
  return { content: result, applied: edits.length - problems.length, problems };
}

/** A changed file as whole contents, from what it holds now (undefined when it doesn't exist). Pure. */
export function resolveChange(change: FileChange, current: string | undefined): EditResult {
  if (typeof change.content === "string") return { ok: true, content: change.content };
  if (current === undefined) return { ok: false, problem: "the file doesn't exist yet, so it needs its full content" };
  return applyEdits(current, change.edits ?? []);
}

/** A model's reply that changes files, and the same reply with every file's whole new contents. */
export interface FilesReply {
  files: FileChange[];
  /** On a fix that changes nothing: what the user should know and do, as the code isn't at fault (see `bug-hunt.ts`). */
  notTheCode?: string;
}
export type WithWholeFiles<T extends FilesReply> = Omit<T, "files"> & ChangedFiles;

/** Changes to a project: the files written, whole, and the paths of those taken out. */
export interface ChangedFiles {
  files: FileContent[];
  deleted?: string[];
}

/**
 * A fix attempt with what the previous attempt changed and it left out added back, so resending only the corrected
 * files doesn't drop the rest of the work (such as a chunk's package.json, which would leave nothing to install).
 */
export function withOmittedFiles<T extends ChangedFiles>(fix: T, previous: ChangedFiles): T {
  const written = new Set(fix.files.map((file) => file.path));
  const deleted = [...new Set([...(previous.deleted ?? []), ...(fix.deleted ?? [])])].filter((p) => !written.has(p));
  const kept = previous.files.filter((file) => !written.has(file.path) && !deleted.includes(file.path));
  if (kept.length === 0 && deleted.length === (fix.deleted?.length ?? 0)) return fix;
  return { ...fix, files: [...fix.files, ...kept], ...(deleted.length > 0 ? { deleted } : {}) };
}

/** A file whose edits couldn't all be applied. */
interface FailedChange {
  path: string;
  /** The file with the edits that did fit; undefined when it doesn't exist. */
  current: string | undefined;
  problems: string[];
}

/**
 * `runRole` for a prompt whose reply changes files: applies the reply's edits to what `readCurrent` says each file
 * holds and returns whole files. When some edits don't fit their file (a misquoted line, usually), the model is shown
 * those files and asked for those edits again; the rest of its reply stands.
 * @throws LarkCodeError as `runRole` does, also when the model can't correct its edits.
 */
export async function runFilesRole<TInput, TOutput extends FilesReply>(
  provider: ModelProvider,
  prompt: RolePrompt<TInput, TOutput>,
  input: TInput,
  options: RunRoleOptions & { readCurrent: (path: string) => Promise<string | undefined> },
): Promise<WithWholeFiles<TOutput>> {
  const { readCurrent, ...roleOptions } = options;
  const { value } = await runRole(provider, prompt, input, roleOptions);
  const files: FileContent[] = [];
  const failed: FailedChange[] = [];
  for (const change of value.files) {
    const current = typeof change.content === "string" ? undefined : await readCurrent(change.path);
    const result = resolveChange(change, current);
    if (result.ok) files.push({ path: change.path, content: result.content });
    else if (current === undefined) failed.push({ path: change.path, current, problems: [result.problem] });
    else {
      const { content, problems } = applyFittingEdits(current, change.edits ?? []);
      failed.push({ path: change.path, current: content, problems });
    }
  }
  if (failed.length > 0) {
    narrate(
      t`Some edits to ${failed.map((file) => `\`${file.path}\``).join(", ")} didn't match the file, so I'm asking for those edits again.`,
    );
    const again = await runRole(provider, correctionPrompt(prompt, value, failed), input, roleOptions);
    const resend = new Map(again.value.files.map((change) => [change.path, change]));
    for (const { path, current } of failed) {
      const change = resend.get(path);
      const result = change && resolveChange(change, current);
      if (!result?.ok) throw new Error(`runFilesRole: the correction for ${path} passed its schema but doesn't apply`);
      files.push({ path, content: result.content });
    }
  }
  return { ...value, files };
}

/** Reads what each file holds before a reply's edits: the previous attempt's version, else the one in `baseSha`. */
export function currentFileReader(
  git: GitHelper,
  baseSha: string,
  previous: ChangedFiles = { files: [] },
): (path: string) => Promise<string | undefined> {
  const attempted = new Map(previous.files.map((file) => [file.path, file.content]));
  const deleted = new Set(previous.deleted);
  return async (path) =>
    deleted.has(path)
      ? undefined
      : (attempted.get(path) ?? (await hideIfEnvFile(git.cwd, path, await git.tryShowFile(baseSha, path))));
}

/** `prompt` asked again after `reply`, for only the edits that `failed`; its schema checks that they now apply. */
function correctionPrompt<TInput, TOutput extends FilesReply>(
  prompt: RolePrompt<TInput, TOutput>,
  reply: TOutput,
  failed: readonly FailedChange[],
): RolePrompt<TInput, TOutput> {
  return {
    ...prompt,
    schema: prompt.schema.superRefine((value, ctx) => {
      for (const { path, current } of failed) {
        const change = value.files.find((file) => file.path === path);
        const result = change && resolveChange(change, current);
        if (result?.ok) continue;
        const problem = result?.problem ?? "it is missing from files";
        ctx.addIssue({
          code: "custom",
          path: ["files"],
          message: `${path}: ${problem}. Copy it exactly, or send the full content`,
        });
      }
    }),
    render: (input) => [
      ...prompt.render(input),
      { role: "assistant", content: JSON.stringify(reply) },
      {
        role: "user",
        content:
          `These edits couldn't be applied:\n${failed.flatMap((f) => f.problems.map((problem) => `- ${f.path}: ${problem}`)).join("\n")}\n\n` +
          "All your other edits and files are in: don't send them again. For each file listed here, return only the " +
          "edits that are still missing, in `edits`, with each `find` copied exactly from the file as it is below. " +
          "Return empty `edits` for a file that needs nothing more, and full `content` only for one that doesn't " +
          "exist yet.\n\n" +
          failed
            .map(({ path, current }) =>
              current === undefined ? `${path} doesn't exist yet.` : `Now:\n${renderFile(path, current)}`,
            )
            .join("\n\n"),
      },
    ],
  };
}
