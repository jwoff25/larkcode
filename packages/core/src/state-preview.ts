import type { ModelProvider } from "@larkcode/providers";
import type { PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import { refineUniquePaths, WritablePathSchema } from "./file-content.js";
import type { FileContent, GitHelper } from "./git.js";
import { textsShownOn } from "./mock-compare.js";
import type { PageCapture } from "./page-audit.js";
import { commitExplorer } from "./project-tools.js";
import { type RolePrompt, runRole } from "./roles.js";
import { renderFile } from "./snapshot.js";

/** Most states of a chunk's screens a preview shows, each opened at every width. */
export const MAX_PREVIEW_STATES = 3;

/** What every file of a preview has in its path, so it can't be taken for the project's or replace one. */
const PREVIEW_NAME = "larkcode-preview";

/**
 * A page that shows parts of a chunk the project's own first page doesn't, such as a screen behind a match, a sign-in
 * or an error. It only ever exists in a commit on top of the chunk's, which the design review opens and forgets.
 */
export interface StatePreview {
  files: FileContent[];
  /** Each state and where it opens, relative to the preview's address. */
  states: { name: string; path: string }[];
}

const StatePreviewReplySchema = z.strictObject({
  /** Null when everything the chunk shows is on the opened page, or it changes nothing a person sees. */
  preview: z
    .strictObject({
      files: z
        .array(
          z.strictObject({
            path: WritablePathSchema.refine((path) => path.includes(PREVIEW_NAME), {
              message: `Every file of the preview has "${PREVIEW_NAME}" in its path`,
            }),
            content: z.string().min(1),
          }),
        )
        .min(1)
        .max(4)
        .superRefine(refineUniquePaths),
      states: z
        .array(
          z.strictObject({
            name: z.string().trim().min(1).max(100),
            path: z
              .string()
              .trim()
              .regex(
                /^\/?[\w-](?:(?!\.\.)[^:\\])*$/,
                "Give a path on the project's own site, such as /larkcode-preview?state=live",
              ),
          }),
        )
        .min(1)
        .max(MAX_PREVIEW_STATES),
    })
    .nullable(),
});

interface StatePreviewInput {
  chunk: Pick<PlanChunk, "title" | "intent">;
  /** The chunk's files, whole. */
  files: readonly FileContent[];
  paths: readonly string[];
  /** The preview's address as the project's settings have it. */
  address: string;
  /** What the user said is wrong with the chunk, when the page is to show that rather than what the chunk built. */
  request?: string;
  /** What went wrong with the last try, when there was one. */
  failed?: { files: readonly FileContent[]; errors: readonly string[] };
}

const statePreviewPrompt: RolePrompt<StatePreviewInput, z.infer<typeof StatePreviewReplySchema>> = {
  role: "planner",
  name: "state_preview",
  system:
    "You help the design reviewer in LarkCode, a coding harness that builds software in small reviewed chunks. The " +
    "reviewer opens the project's page after each chunk, but what this chunk built isn't on it: a person has to do " +
    "something first (meet another user, sign in, lose the connection). Write a throwaway page that shows it, so the " +
    "reviewer can look at it. The page is opened once by the project's own dev server and is never part of the project.\n" +
    `- Show the ${MAX_PREVIEW_STATES} most telling states at most, the ones where most of what the chunk built is seen, each ` +
    "at a path of its own (a query parameter such as ?state=live picks it).\n" +
    "- Import the project's real components and styles, and render the largest one that takes its data from outside, " +
    "inside the same wrappers as in the product. Never copy their markup or restyle anything: the reviewer judges the " +
    "real code. Add no heading, menu or frame of your own.\n" +
    "- When the product's layout has something beside or around that component, such as a side column, keep its place " +
    "filled with the real component, or use the layout the product has without it: an empty column looks like a fault.\n" +
    "- Read which state to show while the page renders, on the server too when it renders there, and never in an effect " +
    "afterwards: a screenshot taken early would show another state than it should.\n" +
    "- Give it realistic made-up data through props, or through the context or store it reads. It must not connect to a " +
    "server, wait for one, or depend on the time of day: pass fixed values. Where a component makes its own " +
    "connection, render the part below it.\n" +
    "- Where people write text or a list grows, give one of the states the most the product accepts, such as the " +
    "longest name, a message of full length and a full list, and another the least, such as a one-word message: that " +
    "is where a layout breaks.\n" +
    `- Every file you write is new and has "${PREVIEW_NAME}" in its path, where the framework finds it: for example ` +
    `app/${PREVIEW_NAME}/page.tsx in Next.js, or ${PREVIEW_NAME}.html with its own entry script for Vite. In a project ` +
    "whose server renders its pages from templates, that is a new page that renders the real template with made-up " +
    "values, where the framework serves a new file without a change to another one.\n" +
    "- Return `preview: null` when new files alone can't show it, the chunk changes nothing that can be seen, or a person sees all of it on the first " +
    "page. Look up the types and imports you aren't sure of first.",
  schema: StatePreviewReplySchema,
  render: ({ chunk, files, paths, address, request, failed }) => [
    {
      role: "user",
      content: [
        `The chunk: ${chunk.title}\nIntent: ${chunk.intent}`,
        `The page the reviewer opens: ${address}`,
        ...(request === undefined
          ? []
          : [
              `The user sent the chunk back with this:\n${request}\n` +
                "It was changed to fix that. Show only the screen and state they mean, with the data that brings it " +
                "about, so the reviewer can compare it before and after the fix. The page has to work with both " +
                "versions. Return `preview: null` when a still picture can't show it, as with what a click does.",
            ]),
        `The project's files:\n${paths.join("\n")}`,
        `What the chunk wrote:\n\n${files.map((file) => renderFile(file.path, file.content)).join("\n\n")}`,
        ...(failed === undefined
          ? []
          : [
              `You wrote this preview:\n\n${failed.files.map((file) => renderFile(file.path, file.content)).join("\n\n")}`,
              `It didn't show anything:\n${failed.errors.map((error) => `- ${error}`).join("\n")}\nWrite it again, corrected.`,
            ]),
      ].join("\n\n"),
    },
  ],
};

/** What writing a preview needs. */
export interface StatePreviewContext {
  writer: ModelProvider;
  git: GitHelper;
  sha: string;
  chunk: PlanChunk;
  files: readonly FileContent[];
  address: string;
  /** See `StatePreviewInput`. */
  request?: string;
  signal?: AbortSignal;
}

/** Has the model write a page for what the chunk built and the opened page doesn't show; undefined when there is nothing. */
export async function writeStatePreview(
  { writer, git, sha, chunk, files, address, request, signal }: StatePreviewContext,
  failed?: StatePreviewInput["failed"],
): Promise<StatePreview | undefined> {
  const paths = await git.listFilesAt(sha);
  const { value } = await runRole(
    writer,
    statePreviewPrompt,
    { chunk, files, paths, address, request, failed },
    { signal, explorer: await commitExplorer(git, sha) },
  );
  return value.preview ?? undefined;
}

/** Whether the opened page reads the same at every width as it did before the chunk, so shows nothing new. */
export function readsTheSame(captures: readonly PageCapture[], before: readonly PageCapture[]): boolean {
  return captures.every((capture) => {
    const earlier = before.find(({ viewport }) => viewport.name === capture.viewport.name);
    return earlier !== undefined && readingOf(earlier) === readingOf(capture);
  });
}

function readingOf(capture: PageCapture): string {
  return [...new Set(textsShownOn(capture))].sort().join("\n");
}

/** Whether a preview's page shows something: neither blank nor the framework's "not found" page. */
export function showsSomething(capture: PageCapture): boolean {
  const texts = textsShownOn(capture);
  if (texts.length === 0) return false;
  return texts.length > 4 || !texts.some((text) => /^404\b|not be found|not found|^cannot get/i.test(text));
}
