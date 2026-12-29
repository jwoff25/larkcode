import { readFile, writeFile } from "node:fs/promises";
import {
  hasErrorCode,
  LarkCodeError,
  mockProblems,
  mockSections,
  type RolePrompt,
  renderMocks,
  runRole,
  SCREEN_MOCK_RULES,
  ScreenMockSchema,
} from "@larkcode/core";
import type { ModelProvider } from "@larkcode/providers";
import { z } from "zod";

// A design whose mocks only show a desktop, with a phone view drawn too: to see what that does for the chunks.

const VIEWS = ["desktop", "mobile"] as const;

const PhoneDesignSchema = z.strictObject({ mocks: z.array(ScreenMockSchema) });

const PHONE_DESIGN_PROMPT: RolePrompt<{ spec: string; count: number }, z.output<typeof PhoneDesignSchema>> = {
  role: "planner",
  name: "phone_design",
  system:
    "You are the planner in LarkCode, a coding harness that delivers code to a human in small chunks. The mocks in this " +
    "High Level Design show each screen on a desktop only, and the user wants phones supported just as well. Return " +
    "every mock, in the same order and with the same screen name, with the views desktop and mobile: its desktop view " +
    "stays exactly as it is, and you design the phone view.\n\n" +
    `How mocks are drawn:\n${SCREEN_MOCK_RULES}`,
  schema: PhoneDesignSchema,
  render: ({ spec, count }) => [{ role: "user", content: `${spec}\n\nReturn all ${count} mocks.` }],
};

/**
 * The design saved in `file`; when there is no such file, `spec` with its mocks drawn for a phone too by the planner,
 * and saved there. Keeping it lets every run be written from the same design.
 * @throws LarkCodeError when `spec` has no mocks, or the planner didn't draw each of them for both views.
 */
export async function phoneDesign(file: string, spec: string, planner: () => Promise<ModelProvider>): Promise<string> {
  try {
    return await readFile(file, "utf8");
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT")) throw err;
  }
  const sections = mockSections(spec);
  if (sections.length === 0) throw new LarkCodeError("The design has no mocks to draw for a phone.");
  const { value } = await runRole(await planner(), PHONE_DESIGN_PROMPT, { spec, count: sections.length });
  const problem =
    value.mocks.length === sections.length
      ? mockProblems({ designDirection: "-", views: VIEWS, mocks: value.mocks })
      : `It has ${value.mocks.length} mocks instead of ${sections.length}.`;
  if (problem) throw new LarkCodeError(`The planner's phone design can't be used. ${problem}`);
  // Each in its old one's place, so that a chunk's "Mock 1" still names the same screen.
  const drawn = mockSections(renderMocks(value.mocks));
  const design = sections.reduce((text, { text: old }, i) => text.replace(old, () => drawn[i]?.text ?? old), spec);
  await writeFile(file, design);
  return design;
}
