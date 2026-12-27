import type { MessageImage, ModelProvider } from "@larkcode/providers";
import type { DesignFile, PlanChunk, Preview } from "@larkcode/schema";
import { z } from "zod";
import { narrate, trackActivity } from "./activity.js";
import type { CheckWorktree } from "./checks.js";
import type { SpecMock } from "./design-code.js";
import { offPaletteIssues, renderDesignSystem } from "./design-system.js";
import { errorMessage, LarkCodeError } from "./errors.js";
import { captureMocks, type MockCapture, mockDifferences, mockShownBy, withoutApproved } from "./mock-compare.js";
import {
  auditIssues,
  DESKTOP_VIEWPORT,
  MOBILE_VIEWPORT,
  PAGE_AUDIT_SCRIPT,
  type PageCapture,
  type PageRenderer,
  type Viewport,
} from "./page-audit.js";
import { detectStaticPreview, PreviewError, startPreview } from "./preview-server.js";
import { type RolePrompt, runRole } from "./roles.js";
import { DESIGN_DIRECTION_HEADING } from "./ui-skills.js";
import { writingGuide } from "./writing-guide.js";

/** Most problems the design reviewer may report for one chunk; the worst first. */
export const MAX_DESIGN_PROBLEMS = 6;

/** Most design references shown to the reviewer next to the screenshots. */
export const MAX_REVIEW_REFERENCES = 3;

/** One problem the design reviewer saw in the screenshots. */
export const DesignProblemSchema = z.strictObject({
  /** The element or area, as a person would point at it ("the score card", "the header on the phone screenshot"). */
  where: z.string().trim().min(1).max(200),
  problem: z.string().trim().min(1).max(500),
  /** The specific change, in the design system's terms: which token, size, spacing or layout to use. */
  fix: z.string().trim().min(1).max(500),
  /** `major`: a careful designer would send the chunk back for it. `minor`: polish. */
  severity: z.enum(["major", "minor"]),
});
export type DesignProblem = z.infer<typeof DesignProblemSchema>;

/** The design reviewer's verdict on one chunk's screenshots. */
export const DesignReviewSchema = z.strictObject({
  /** One or two sentences on how the screen looks, for the user. */
  summary: z.string().trim().min(1).max(600),
  problems: z.array(DesignProblemSchema).max(MAX_DESIGN_PROBLEMS),
});
export type DesignReview = z.infer<typeof DesignReviewSchema>;

/** Input to the design review prompt. */
export interface DesignReviewInput {
  /** The HLD's design direction and design system, as Markdown. */
  direction: string;
  chunk: Pick<PlanChunk, "title" | "intent">;
  laterChunks: readonly Pick<PlanChunk, "title">[];
  /** What the screenshots are, in the order the images are attached. */
  images: readonly string[];
  /** What the automatic checks already found, so the reviewer doesn't repeat it. */
  automatic: readonly string[];
}

/** Has the planner look at a chunk's screenshots, as a designer would, against the HLD's design direction. */
export const designReviewPrompt: RolePrompt<DesignReviewInput, DesignReview> = {
  role: "planner",
  name: "design_review",
  system:
    "You are the design reviewer in LarkCode, a coding harness that builds software in small reviewed chunks. You " +
    "see screenshots of the user interface just after one chunk was written, and send back what a careful product " +
    "designer would not let through, so the chunker can fix it before the user sees it.\n\n" +
    "Judge the screenshots against the design direction and design system below, and the design skills you have: " +
    "visual hierarchy (one clear primary action, what matters most stands out), spacing rhythm and alignment, the " +
    "type scale and weights, use of the palette and the kit's components, consistency, empty and error states, " +
    "and whether it looks distinctive and finished rather than like a generic generated page. When the " +
    "direction has screen mocks (HTML pages in mock blocks), the finished screens must look the same: any " +
    "visible difference in layout, spacing, type, colour or wording that isn't real data or a part still to come is major, and its fix is the mock's own " +
    "value. Never ask for anything the mock doesn't show. When " +
    "design references are attached, compare the look with them.\n" +
    "- Look closely at every icon and illustration. A drawing that doesn't read as its subject, has parts that are " +
    "detached, misplaced or cut off, or clashes in style with the rest is major. Fix it by simplifying it, using an " +
    "icon library or removing it, never by adding detail.\n" +
    "- Judge only what this chunk built. Later chunks add the parts listed under them: never ask for those.\n" +
    "- Each problem names where it is, what is wrong, and the specific fix in the design system's terms (which " +
    "token, size, spacing or layout), so it can be fixed without seeing the screenshot.\n" +
    "- major: a problem a careful designer would send the chunk back for (broken or cramped layout, unreadable " +
    "text, no hierarchy, off-palette or off-scale styles, clashing with the direction). minor: polish.\n" +
    "- Skip what the automatic checks already found. Return no problems when the screen is right.\n" +
    `- At most ${MAX_DESIGN_PROBLEMS} problems, the worst first.\n\n` +
    writingGuide("code"),
  schema: DesignReviewSchema,
  render: ({ direction, chunk, laterChunks, images, automatic }) => [
    {
      role: "user",
      content: [
        `Design direction:\n${direction}`,
        `This chunk: ${chunk.title}\nIntent: ${chunk.intent}`,
        laterChunks.length === 0
          ? "This is the last chunk of the plan."
          : `Later chunks (not built yet):\n${laterChunks.map((c) => `- ${c.title}`).join("\n")}`,
        automatic.length === 0
          ? "The automatic checks found nothing."
          : `The automatic checks already found:\n${automatic.map((issue) => `- ${issue}`).join("\n")}`,
        `The attached images, in order:\n${images.map((image, i) => `${i + 1}. ${image}`).join("\n")}`,
      ].join("\n\n"),
    },
  ],
};

/** The HLD's design direction section from `spec.md`, or "" when it has none. */
export function designDirectionOf(spec: string): string {
  const lines = spec.split("\n");
  const start = lines.findIndex((line) => line.trim() === DESIGN_DIRECTION_HEADING);
  if (start === -1) return "";
  const end = lines.findIndex((line, i) => i > start && /^## /.test(line));
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .trim();
}

/** The window sizes a UI is checked at: a phone as well, unless the HLD describes a desktop app. */
export function viewportsFor(spec: string): Viewport[] {
  const isDesktopApp = /\b(?:electron|tauri|desktop app(?:lication)?s?)\b/i.test(spec);
  return isDesktopApp ? [DESKTOP_VIEWPORT] : [DESKTOP_VIEWPORT, MOBILE_VIEWPORT];
}

/** What reviewing a chunk's design needs, besides the chunk. */
export interface DesignReviewContext {
  /** The model that looks at the screenshots (the planner's); unset to only compare the page with the mocks. */
  reviewer: ModelProvider | undefined;
  /** The HLD's screen mocks, which the page is measured against. */
  mocks: readonly SpecMock[];
  /** Opens and screenshots the page; without one only the source checks run. */
  renderPage: PageRenderer | undefined;
  /** The worktree the chunk was checked in, where its preview runs. */
  worktree: CheckWorktree;
  /** The environment the preview's dev server runs with, already scrubbed of credentials. */
  env: Readonly<Record<string, string>>;
  spec: string;
  design: DesignFile;
  referenceImages: readonly MessageImage[];
  /** The preview the config sets; without one LarkCode looks for a static `index.html`. */
  preview: Preview | undefined;
  signal?: AbortSignal;
}

/** A chunk whose design is reviewed: its commit, the files it wrote, its plan entry and what comes after it. */
export interface ReviewedChunk {
  sha: string;
  files: readonly { path: string; content: string }[];
  chunk: PlanChunk;
  laterChunks: readonly PlanChunk[];
}

/**
 * Reviews the design of a chunk that changes a web UI and returns what the chunker should fix (empty when nothing):
 * colours outside the design system's palette in the files it wrote; then, with a page renderer, the page's
 * automatic checks at each viewport (see `auditIssues`) and the reviewer model's major problems with the
 * screenshots, with the elements that differ from the screen's mock. Without a reviewer model, only the mock's
 * differences count. A page that can't be opened, or a model that can't read images, leaves those out with a note: the
 * review never stops a chunk.
 */
export async function reviewChunkDesign(
  context: DesignReviewContext,
  reviewed: ReviewedChunk,
): Promise<ChunkDesignReview> {
  const { reviewer, renderPage, design } = context;
  const sourceIssues = reviewer === undefined ? [] : offPaletteIssues(reviewed.files, design.system, context.mocks);
  if (!renderPage) return { issues: sourceIssues, mocks: [] };
  const captures = await capturePreview(context, renderPage, reviewed.sha);
  if (captures.length === 0) return { issues: sourceIssues, mocks: [] };
  const mocks = await renderedMocks(context, renderPage);
  const differences = captures.flatMap((capture) => mockDifferences(capture, mockShownBy(capture, mocks)));
  if (reviewer === undefined) return { issues: differences, mocks };
  const audited = captures.flatMap((capture) =>
    auditIssues({ ...capture, audit: withoutApproved(capture.audit, mocks) }, design.system),
  );
  const automatic = [...differences, ...sourceIssues, ...audited];
  const looked = await lookAtScreenshots({ ...context, reviewer }, reviewed, { captures, mocks, automatic });
  return { issues: [...automatic, ...looked], mocks };
}

/** What a design review found, and the rendered mocks it measured against, to measure a fix with. */
export interface ChunkDesignReview {
  issues: string[];
  mocks: MockCapture[];
}

/** Where the page at `sha` still differs from its mock; empty without mocks, or when the page can't be opened. */
export async function mockDifferencesOf(
  context: DesignReviewContext,
  sha: string,
  mocks: readonly MockCapture[],
): Promise<string[]> {
  if (!context.renderPage || mocks.length === 0) return [];
  const captures = await capturePreview(context, context.renderPage, sha);
  return captures.flatMap((capture) => mockDifferences(capture, mockShownBy(capture, mocks)));
}

/** The HLD's mocks, rendered to compare the page with; none when they can't be. */
async function renderedMocks(context: DesignReviewContext, renderPage: PageRenderer): Promise<MockCapture[]> {
  if (context.mocks.length === 0) return [];
  try {
    return await trackActivity("Measuring the design's mocks", () =>
      captureMocks(renderPage, context.mocks, { viewports: viewportsFor(context.spec), signal: context.signal }),
    );
  } catch (err) {
    if (context.signal?.aborted) throw err;
    narrate(`I couldn't open the HLD's mocks, so the page wasn't measured against them: ${reason(err)}`);
    return [];
  }
}

/** Opens the chunk's preview in the worktree and captures it at each viewport; empty when it can't. */
async function capturePreview(
  context: DesignReviewContext,
  renderPage: PageRenderer,
  sha: string,
): Promise<PageCapture[]> {
  const projectDir = await context.worktree.prepare(sha);
  const preview = context.preview ?? (await detectStaticPreview(projectDir));
  if (!preview) {
    narrate(
      "The design review checked the code only: LarkCode doesn't know how to open this UI. Set a preview command " +
        "and URL in Settings (or `checks.preview` in the project's config.json) to have it screenshotted.",
    );
    return [];
  }
  try {
    return await trackActivity("Opening the page and taking screenshots", async () => {
      const running = await startPreview(preview, { projectDir, env: context.env, signal: context.signal });
      try {
        return await renderPage.capture(running.url, {
          viewports: viewportsFor(context.spec),
          script: PAGE_AUDIT_SCRIPT,
          signal: context.signal,
        });
      } finally {
        await running.stop();
      }
    });
  } catch (err) {
    if (context.signal?.aborted) throw err;
    narrate(`I couldn't open the page to screenshot it, so the design review checked the code only: ${reason(err)}`);
    return [];
  }
}

function reason(err: unknown): string {
  return err instanceof PreviewError ? err.message : errorMessage(err);
}

/** The reviewer model's major problems with the screenshots; empty when it found none or couldn't look. */
async function lookAtScreenshots(
  context: DesignReviewContext & { reviewer: ModelProvider },
  reviewed: ReviewedChunk,
  seen: { captures: readonly PageCapture[]; mocks: readonly MockCapture[]; automatic: readonly string[] },
): Promise<string[]> {
  const { captures, mocks, automatic } = seen;
  const shown = [...new Set(captures.map((capture) => mockShownBy(capture, mocks)))].filter((m) => m !== undefined);
  const references = context.referenceImages.slice(-MAX_REVIEW_REFERENCES);
  // The HLD renders the design system inside its design direction; an edited spec may have dropped it.
  const direction =
    designDirectionOf(context.spec) ||
    (context.design.system ? renderDesignSystem(context.design.system) : "(none written: judge by the design skills)");
  try {
    const { value } = await trackActivity("Reviewing the design", () =>
      runRole(
        context.reviewer,
        designReviewPrompt,
        {
          direction,
          chunk: reviewed.chunk,
          laterChunks: reviewed.laterChunks,
          images: [
            ...captures.map((c) => `Screenshot at the ${c.viewport.name} width (${c.viewport.width}px)`),
            ...shown.map((m) => `The approved mock “${m.mock.screen}” at the ${m.capture.viewport.name} width`),
            ...references.map(() => "A design reference the user gave"),
          ],
          automatic,
        },
        {
          signal: context.signal,
          images: [...captures.map((c) => c.screenshot), ...shown.map((m) => m.capture.screenshot), ...references],
        },
      ),
    );
    const major = value.problems.filter((p) => p.severity === "major");
    narrate(`Design review: ${value.summary}`);
    return major.map((p) => `Design review, ${p.where}: ${p.problem} Fix: ${p.fix}`);
  } catch (err) {
    if (context.signal?.aborted || !(err instanceof LarkCodeError)) throw err;
    narrate(
      `The design reviewer couldn't look at the screenshots (${err.message.split("\n")[0]}), so only the automatic ` +
        "checks ran. Choose a planner model that reads images for the full review.",
    );
    return [];
  }
}
