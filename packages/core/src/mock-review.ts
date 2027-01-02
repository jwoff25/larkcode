import { t } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import { z } from "zod";
import { trackActivity } from "./activity.js";
import { LarkCodeError } from "./errors.js";
import { captureMocks, type MockCapture } from "./mock-compare.js";
import { auditIssues, type PageRenderer, VIEWPORTS } from "./page-audit.js";
import { type RolePrompt, runRole } from "./roles.js";
import type { ScreenMock } from "./screen-mocks.js";

// The planner writes a mock without seeing it, and a chunker carries over what it says, mistakes included. So before
// the user sees the design, each mock is opened in each of its views, measured, and shown to the planner once.

/** Most problems the planner may report with its own mocks. */
const MAX_MOCK_PROBLEMS = 10;

const MockReviewSchema = z
  .strictObject({
    pictures: z.array(
      z.strictObject({
        picture: z.string().trim().min(1).max(200),
        /** What is really there, from the back to the front and from top to bottom. */
        shows: z.string().trim().min(1).max(1_200),
        isRight: z.boolean(),
      }),
    ),
    problems: z
      .array(
        z.strictObject({
          picture: z.string().trim().min(1).max(200),
          problem: z.string().trim().min(1).max(500),
          fix: z.string().trim().min(1).max(500),
        }),
      )
      .max(MAX_MOCK_PROBLEMS),
  })
  .transform(({ problems }) => problems);

/** Has the planner look at pictures of the mocks it wrote. */
const mockReviewPrompt: RolePrompt<
  { direction: string; pictures: readonly string[]; measured: readonly string[] },
  z.output<typeof MockReviewSchema>
> = {
  role: "planner",
  name: "mock_review",
  system:
    "You are the planner in LarkCode, a coding harness that designs software first and builds it in small chunks. You " +
    "wrote the screen mocks of a design as HTML without seeing them. These are pictures of them. The user approves " +
    "them next, and a cheaper model then copies them exactly, so a mistake left in now ends up in the product.\n\n" +
    "Go through every picture in `pictures` first: say what it really shows, from the background to the front and from " +
    "top to bottom, not what it was meant to. Then judge it as a demanding designer would: is everything the screen " +
    "needs in view, in the order the design's own words give it? Is any text or control on top of another, cut off, " +
    "squeezed or hard to read? Is each drawing whole, in proportion, large enough and together with its labels " +
    "and shadows? Do columns line up, and is each table, chart and list complete and easy to scan? Does the background reach every edge, without bare stripes or bands? Does a narrow view use its " +
    "space as well as the wide one, and show the same parts? Views of one screen must be the same product.\n\n" +
    "Report in `problems` only what a designer would fix before showing it, each with the picture, what is wrong and " +
    "the specific change to the HTML or CSS that puts it right in that view and leaves the others alone. Skip what " +
    "was measured already. When the mocks are right, report none.",
  schema: MockReviewSchema,
  render: ({ direction, pictures, measured }) => [
    {
      role: "user",
      content: [
        `Design direction:\n${direction}`,
        measured.length === 0
          ? "Measuring them found nothing."
          : `Measuring them already found:\n${measured.map((issue) => `- ${issue}`).join("\n")}`,
        `The attached pictures, in order:\n${pictures.map((picture, i) => `${i + 1}. ${picture}`).join("\n")}`,
      ].join("\n\n"),
    },
  ],
};

/** What `reviewMocks` needs. */
export interface MockReviewContext {
  renderPage: PageRenderer;
  /** The planner, to look at the pictures; unset to only measure them. */
  reviewer?: ModelProvider;
  /** The design direction the mocks follow. */
  direction: string;
  signal?: AbortSignal;
}

/**
 * What is wrong with `mocks` when they are opened at the size of each view: what can be measured, and what the planner
 * sees in the pictures. Empty when nothing is, or when they can't be opened: this never stops a design.
 */
export async function reviewMocks(mocks: readonly ScreenMock[], context: MockReviewContext): Promise<string[]> {
  const { renderPage, reviewer, direction, signal } = context;
  let captures: MockCapture[];
  try {
    captures = await trackActivity(t`Opening the mocks in every view`, () =>
      captureMocks(renderPage, mocks, { viewports: VIEWPORTS, signal }),
    );
  } catch (err) {
    if (signal?.aborted) throw err;
    return [];
  }
  if (captures.length === 0) return [];
  // Its own colours and fonts can't be wrong here: the page is compared with them later.
  const measured = captures.flatMap(({ mock, capture }) =>
    auditIssues({ ...capture, consoleErrors: [] }, null).map((issue) => `Mock “${mock.screen}”: ${issue}`),
  );
  if (reviewer === undefined) return measured;
  try {
    const { value: problems } = await trackActivity(t`Looking at the mocks in every view`, () =>
      runRole(
        reviewer,
        mockReviewPrompt,
        {
          direction,
          pictures: captures.map(({ mock, capture: { viewport } }) => `“${mock.screen}”, ${viewport.name} view`),
          measured,
        },
        { signal, images: captures.map(({ capture }) => capture.screenshot) },
      ),
    );
    return [...measured, ...problems.map((p) => `Mock ${p.picture}: ${p.problem} Fix: ${p.fix}`)];
  } catch (err) {
    // A planner that can't read images leaves only what was measured.
    if (signal?.aborted || !(err instanceof LarkCodeError)) throw err;
    return measured;
  }
}
