import { t } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import type { PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import { narrate, trackActivity } from "./activity.js";
import { captureStates, type DesignReviewContext, newIssues, openPreview, openStates } from "./design-review.js";
import { LarkCodeError } from "./errors.js";
import type { FileContent } from "./git.js";
import { withoutApproved } from "./mock-compare.js";
import { auditIssues, type PageCapture, type PageRenderer } from "./page-audit.js";
import { eitherSignal } from "./review-limit.js";
import { type RolePrompt, runRole } from "./roles.js";
import type { StatePreview } from "./state-preview.js";
import { uiKindOfFiles } from "./ui-skills.js";

// A fix the user asked for passes every test and can still change nothing on the screen, or spoil what is next to it.
// So the screen they spoke of is opened at the version they saw and at the fixed one, and the planner compares the two. A
// small change done in one chunk, which has no design to be reviewed against, is looked at the same way.

/** Most things the reviewer may say a fix made worse. */
const MAX_WORSE = 4;

const FixReviewSchema = z.strictObject({
  /** The same place in both versions, at each width: what is really there. */
  widths: z
    .array(
      z.strictObject({
        width: z.string().trim().min(1).max(60),
        before: z.string().trim().min(1).max(500),
        after: z.string().trim().min(1).max(500),
      }),
    )
    .max(12),
  verdict: z.enum(["fixed", "not_fixed", "not_shown"]),
  /** What is still wrong and what to change; empty unless the verdict is `not_fixed`. */
  stillWrong: z.string().trim().max(800),
  worse: z
    .array(z.strictObject({ problem: z.string().trim().min(1).max(500), fix: z.string().trim().min(1).max(500) }))
    .max(MAX_WORSE),
});
type FixVerdict = z.infer<typeof FixReviewSchema>;

interface FixReviewInput {
  /** Whether it is a small change to the project rather than a fix of a chunk. */
  isChange: boolean;
  /** The user's own words. */
  request: string;
  chunk: Pick<PlanChunk, "title" | "intent">;
  images: readonly string[];
  /** Whether the two versions look exactly the same in every picture. */
  isSame: boolean;
  /** Whether the pictures are of a page made to show what the user spoke of. */
  isOwnPage: boolean;
}

export const fixReviewPrompt: RolePrompt<FixReviewInput, FixVerdict> = {
  role: "planner",
  name: "fix_review",
  system:
    "You check a fix in LarkCode, a coding harness that builds software in small reviewed chunks. The user either " +
    "tried a chunk and said what is wrong with it, or asked for a small change to their project. You see the screen " +
    "as it was before and as it is after the work, which is called the fix here in both cases. Answer one question: " +
    "is what they asked for there to see, and is nothing else worse?\n\n" +
    "- Find the place they mean first. In `widths`, say for each width what is really there before and after, from " +
    "the pictures and not from what the fix was meant to do.\n" +
    "- `fixed`: what they asked for can be seen at every width where it applies, all of it. `not_fixed`: the place " +
    "is in the pictures and what they said is still wrong or missing there, or nothing about it changed; say in " +
    "`stillWrong` what you see " +
    "and what has to change. `not_shown`: the pictures can't tell, because the place or state they mean isn't in " +
    "them, or it is about what happens (a click, a sound, saved data) rather than how something looks.\n" +
    "- In `worse`, list only what looks worse after the fix than before it, such as a part that is gone, cut off, " +
    "squeezed or covered, each with the specific change that keeps the fix. What follows from what they asked for " +
    "isn't worse, and neither is anything that was already wrong before, nor data that differs between two visits.\n" +
    "- Never ask for anything else: they saw the rest of this screen and were fine with it.",
  schema: FixReviewSchema,
  render: ({ isChange, request, chunk, images, isSame, isOwnPage }) => [
    {
      role: "user",
      content: [
        `${isChange ? "The change the user asked for" : "What the user said"}:\n${request}`,
        `The chunk: ${chunk.title}\nIntent: ${chunk.intent}`,
        ...(isOwnPage
          ? [
              "The pictures are of a throwaway page with made-up data, made to show what the user means. What is " +
                "missing around it is in the real app.",
            ]
          : []),
        ...(isSame ? ["The two versions look exactly the same in every picture."] : []),
        `The attached images, in order:\n${images.map((image, i) => `${i + 1}. ${image}`).join("\n")}`,
      ].join("\n\n"),
    },
  ],
};

/** A fix to look at: the version the user saw, and what they said about it. */
export interface ReviewedFix {
  request: string;
  chunk: PlanChunk;
  /** The commit of the version the user sent back; for a change, of the project before it. */
  shownSha: string;
  /** Set for a small change to the project, done in one chunk: `request` is what it should do. */
  isChange?: boolean;
}

/** Looks at the screen with the fix at `sha`, whose chunk has `files`: what is wrong with it, or empty. `signal` stops it early. */
export type FixReviewer = (sha: string, files: readonly FileContent[], signal?: AbortSignal) => Promise<string[]>;

/**
 * A reviewer of tries at one fix. It compares the first page, and when that doesn't show what the user spoke of, a page
 * the model writes to show it. What can't be opened or judged from a picture is let through: this never stops a fix.
 */
export function fixReviewer(
  context: DesignReviewContext & { reviewer: ModelProvider; renderPage: PageRenderer },
  { request, chunk, shownSha, isChange = false }: ReviewedFix,
): FixReviewer {
  const work = isChange ? "change" : "fix";
  const workShown = isChange ? t`change` : t`fix`;
  const { renderPage, reviewer, git } = context;
  let firstPage: Promise<PageCapture[]> | undefined;
  /** The page made for the fix, once the first page turned out not to show it; undefined inside when none can. */
  let ownPage: { preview: StatePreview | undefined; before: PageCapture[] } | undefined;

  const compare = async (
    before: readonly PageCapture[],
    after: readonly PageCapture[],
    signal: AbortSignal | undefined,
  ): Promise<FixVerdict> => {
    const isOwnPage = after.some(({ state }) => state !== undefined);
    const { value } = await trackActivity(t`Comparing the screen before and after the ${workShown}`, () =>
      runRole(
        reviewer,
        fixReviewPrompt,
        {
          isChange,
          request,
          chunk,
          images: [
            ...before.map((page) => `${isChange ? `Before the change` : `As the user saw it`}${placeOf(page)}`),
            ...after.map((page) => `After the ${work}${placeOf(page)}`),
          ],
          isSame: looksTheSame(before, after),
          isOwnPage,
        },
        { signal, images: [...before, ...after].map((page) => page.screenshot) },
      ),
    );
    return value;
  };

  const review: FixReviewer = async (sha, files, signal) => {
    const looking = { ...context, signal };
    const changed = await git.changedFiles(shownSha, sha, ["."]);
    if (uiKindOfFiles([...chunk.files, ...changed]) !== "web") return [];
    if (ownPage === undefined) {
      firstPage ??= openPreview(looking, renderPage, shownSha).then((pages) => pages ?? []);
      const before = await firstPage;
      const after = (await openPreview(looking, renderPage, sha)) ?? [];
      if (after.length === 0) {
        if (isChange) narrate(t`I don't know how to open this project's page, so nobody has looked at the screen yet.`);
        return [];
      }
      const measured = newlyMeasured(before, after);
      // A page that didn't change at all doesn't show the place, or the fix does nothing there: its own page tells.
      if (before.length > 0 && !looksTheSame(before, after)) {
        const verdict = await compare(before, after, signal);
        if (verdict.verdict !== "not_shown") return [...measured, ...problemsOf(verdict)];
        measured.push(...problemsOf(verdict));
      }
      if (measured.length > 0) return measured;
    }
    const isFirstLook = ownPage === undefined;
    let after: PageCapture[];
    if (ownPage === undefined) {
      const address = context.preview?.url ?? "index.html";
      const opened = await trackActivity(t`Preparing the screen you spoke of`, () =>
        openStates(looking, renderPage, { writer: reviewer, git, sha, chunk, files, address, request, signal }),
      );
      const before = opened ? await captureStates(looking, renderPage, shownSha, opened.preview) : [];
      ownPage = { preview: opened?.preview, before };
      after = opened?.captures ?? [];
    } else {
      after = ownPage.preview ? await captureStates(looking, renderPage, sha, ownPage.preview) : [];
    }
    // Without the version they saw there is nothing to compare with.
    if (after.length === 0 || ownPage.before.length === 0) return [];
    const verdict = await compare(ownPage.before, after, signal);
    if (verdict.verdict === "not_shown" && isFirstLook) {
      narrate(t`Pictures of the screen can't show whether this ${workShown} works, so try it yourself.`);
    }
    return [...newlyMeasured(ownPage.before, after), ...problemsOf(verdict)];
  };

  return async (sha, files, limit) => {
    const signal = eitherSignal(context.signal, limit);
    try {
      return await review(sha, files, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      const why = err instanceof LarkCodeError ? `: ${err.message.split("\n")[0]}` : "";
      narrate(t`I couldn't compare the screen before and after this ${workShown}, so only its tests ran${why}`);
      return [];
    }
  };
}

export function problemsOf({ verdict, stillWrong, worse }: FixVerdict): string[] {
  return [
    ...(verdict === "not_fixed"
      ? [t`What the user said is still wrong on the screen. ${stillWrong || t`Nothing about it changed.`}`]
      : []),
    ...worse.map(({ problem, fix }) => t`The fix made this worse: ${problem} Fix: ${fix}`),
  ];
}

/** What can be measured on the pages after the fix, such as a page that scrolls sideways, and wasn't there before it. */
function newlyMeasured(before: readonly PageCapture[], after: readonly PageCapture[]): string[] {
  if (before.length === 0) return [];
  // Its colours and type are the user's to ask for, so they are held against no design system.
  const issuesOf = (pages: readonly PageCapture[]) =>
    pages.flatMap((page) =>
      auditIssues({ ...page, audit: withoutApproved(page.audit, pages === before ? [] : before) }, null),
    );
  return newIssues(issuesOf(after), issuesOf(before));
}

function looksTheSame(before: readonly PageCapture[], after: readonly PageCapture[]): boolean {
  return (
    before.length === after.length &&
    after.every((page, i) => page.screenshot.data === before[i]?.screenshot.data && page.state === before[i]?.state)
  );
}

function placeOf({ state, viewport }: PageCapture): string {
  return `${state === undefined ? "" : `, in the state “${state}”`}, at the ${viewport.name} width (${viewport.width}px)`;
}
