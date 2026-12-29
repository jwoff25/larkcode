import { describe, expect, it } from "vitest";
import { leanDesigns, skillsNotNeeded } from "./lean-start.js";
import { UI_SKILLS } from "./ui-skills.js";

const mock = (n: number, screen: string) =>
  `### Mock ${n}: ${screen}\n\n\`\`\`mock desktop\n<h1>${screen}</h1>\n\`\`\``;
const DESIGN_CODE = `${mock(1, "Lobby")}\n\n${mock(2, "Board")}`;

describe("leanDesigns", () => {
  it("keeps what every chunk needs and holds back the rest, word for word", () => {
    const { designs, heldBack } = leanDesigns({
      spec: "# T\n\n## Background\n\nWhy.\n\n## Requirements\n\n- R\n\n## Architecture\n\nA\n\n## Risks\n\n- None\n\n## My notes\n\nMine.",
      lld: "# L\n\n## Overview\n\nIn short.\n\n## Diagrams\n\nD\n\n## Data schemas\n\nS",
      designCode: DESIGN_CODE,
      neededMocks: [2],
    });
    expect(designs.spec).toBe("# T\n\n## Requirements\n\n- R\n\n## Architecture\n\nA\n\n## My notes\n\nMine.");
    expect(designs.lld).toBe("# L\n\n## Overview\n\nIn short.\n\n## Data schemas\n\nS");
    expect(designs.designCode).toBe(mock(2, "Board"));
    expect(heldBack).toEqual([
      { name: "High Level Design: Background", text: "## Background\n\nWhy." },
      { name: "High Level Design: Risks", text: "## Risks\n\n- None" },
      { name: "Low Level Design: Diagrams", text: "## Diagrams\n\nD" },
      { name: "Mock 1: Lobby", text: mock(1, "Lobby") },
    ]);
  });

  it("doesn't take a line in a code fence for a heading", () => {
    const spec = "## Requirements\n\n```md\n## Risks\n```\n\nAfter.";
    const { designs, heldBack } = leanDesigns({ spec, lld: "", designCode: "" });
    expect(designs.spec).toBe(spec);
    expect(heldBack).toEqual([]);
  });

  it("keeps every mock when the chunk doesn't say which it builds", () => {
    const { designs, heldBack } = leanDesigns({ spec: "", lld: "", designCode: DESIGN_CODE });
    expect(designs.designCode).toBe(DESIGN_CODE);
    expect(heldBack).toEqual([]);
  });
});

describe("skillsNotNeeded", () => {
  it("names the design skills only for a chunk that copies a mock", () => {
    expect(skillsNotNeeded({ neededMocks: [1] })).toEqual(expect.arrayContaining([...UI_SKILLS]));
    expect(skillsNotNeeded({})).toEqual([]);
  });
});
