import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mocksOf, renderMocks, type ScreenMock } from "@larkcode/core";
import { scriptedProvider } from "@larkcode/providers/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { phoneDesign } from "./phone-design.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "larkcode-phone-design-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const mock = (screen: string): ScreenMock => ({
  screen,
  caption: "A screen.",
  views: ["desktop"],
  html: `<h1>${screen}</h1>`,
});
const SPEC = `# T\n\n${renderMocks([mock("Home"), mock("Room")])}\n\n## Architecture\n`;
const PHONE_HTML = "<style>@media (max-width: 600px) { h1 { margin: 0 } }</style><h1>$& Home</h1>";
const both = (screen: string): ScreenMock => ({ ...mock(screen), views: ["desktop", "mobile"], html: PHONE_HTML });

it("puts each redrawn mock in its old one's place, and keeps the design for the next run", async () => {
  const file = join(dir, "design.md");
  const { provider, requests } = scriptedProvider([JSON.stringify({ mocks: [both("Home"), both("Room")] })]);

  const design = await phoneDesign(file, SPEC, async () => provider);

  expect(mocksOf(design)).toEqual([
    { screen: "Home", views: ["desktop", "mobile"], html: PHONE_HTML },
    { screen: "Room", views: ["desktop", "mobile"], html: PHONE_HTML },
  ]);
  expect(design).toContain("### Mock 2: Room");
  expect(design).toContain("## Architecture");
  expect(await readFile(file, "utf8")).toBe(design);
  expect(await phoneDesign(file, SPEC, async () => provider)).toBe(design);
  expect(requests).toHaveLength(1);
});

it("refuses a design that leaves a mock or a view out, and one without mocks", async () => {
  const file = join(dir, "design.md");
  const planner = async (mocks: ScreenMock[]) => scriptedProvider([JSON.stringify({ mocks })]).provider;
  await expect(phoneDesign(file, SPEC, () => planner([both("Home")]))).rejects.toThrow(/1 mocks instead of 2/);
  await expect(phoneDesign(file, SPEC, () => planner([both("Home"), mock("Room")]))).rejects.toThrow(/mobile view/);
  await expect(phoneDesign(file, "# T\n", () => planner([]))).rejects.toThrow(/no mocks/);
});
