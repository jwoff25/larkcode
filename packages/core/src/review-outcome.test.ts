import type { PlanChunk, Review, ReviewItem } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { pendingItems, withConventions, withCorrections, withDecisions, withEarlyWork } from "./review-outcome.js";

const base = { hunks: ["h1"], summary: "An edit.", confidence: 0.9 };
const style: ReviewItem = { ...base, category: "style", convention: "Use const." };
const bug = (decision: "pending" | "accepted" | "rejected"): ReviewItem => ({
  ...base,
  category: "bug",
  problem: "Off by one.",
  fix: null,
  fixProblem: "None.",
  decision,
});
const question: ReviewItem = { ...base, category: "ambiguous", question: "What is it?", guess: null };
const early = (chunkId: string, completeness: "full" | "partial"): ReviewItem => ({
  ...base,
  category: "early-work",
  chunkId,
  completeness,
});

const review = (items: ReviewItem[]): Review => ({
  chunkId: "001",
  appliedSha: "a".repeat(40),
  editsSha: "b".repeat(40),
  hunks: items.map((_, i) => ({ id: `h${i + 1}`, file: "src/a.ts", patch: "+x\n" })),
  items: items.map((item, i) => ({ ...item, hunks: [`h${i + 1}`] })),
});

const chunk = (id: string, status: PlanChunk["status"]): PlanChunk => ({
  id,
  title: id,
  intent: "x",
  files: ["a.ts"],
  estLines: 1,
  dependsOn: [],
  verify: "x",
  status,
  attempts: [],
  boilerplate: false,
});

describe("pendingItems", () => {
  it("lists open questions and undecided proposals, numbered from 1", () => {
    const pending = pendingItems(review([style, bug("pending"), bug("accepted"), question, bug("rejected")]));

    expect(pending.map((p) => [p.number, p.item.category])).toEqual([
      [2, "bug"],
      [4, "ambiguous"],
    ]);
  });

  it("is empty when everything is settled", () => {
    expect(pendingItems(review([style, bug("rejected")]))).toEqual([]);
  });
});

describe("withConventions", () => {
  const template = "# Conventions\n\n_Learned from your edits._\n";

  it("adds new conventions as bullets", () => {
    expect(withConventions(template, ["Use const.", "Name tests as specs."])).toBe(
      `${template}\n- Use const.\n- Name tests as specs.\n`,
    );
  });

  it("doesn't repeat a convention already listed, or one given twice", () => {
    const once = withConventions(template, ["Use const."]);

    expect(withConventions(once, ["Use const.", " Use const. "])).toBe(once);
  });

  it("returns the text unchanged when there is nothing to add", () => {
    expect(withConventions(template, [])).toBe(template);
  });
});

describe("withDecisions", () => {
  it("appends entries to the decisions log at the end of the spec", () => {
    const spec = "# Spec\n\n## Decisions log\n\n- **No deps**: small.\n";

    expect(withDecisions(spec, "Save settings as JSON", ["Use JSON, not YAML."])).toBe(
      '# Spec\n\n## Decisions log\n\n- **No deps**: small.\n- **Changed during "Save settings as JSON"**: Use JSON, not YAML.\n',
    );
  });

  it("adds a decisions log when the user removed it", () => {
    expect(withDecisions("# Spec\n", "Add the sum command", ["X."])).toBe(
      '# Spec\n\n## Decisions log\n- **Changed during "Add the sum command"**: X.\n',
    );
  });

  it("returns the spec unchanged with no changes", () => {
    expect(withDecisions("# Spec\n", "Add the sum command", [])).toBe("# Spec\n");
  });
});

describe("withEarlyWork", () => {
  it("marks fully done chunks skipped and partly done ones partial, leaving done chunks alone", () => {
    const plan = {
      chunks: [chunk("001", "presented"), chunk("002", "pending"), chunk("003", "pending"), chunk("004", "approved")],
    };

    const marked = withEarlyWork(plan, [early("002", "partial"), early("003", "full"), early("004", "full"), style]);

    expect(marked.chunks.map((c) => c.status)).toEqual(["presented", "partial", "skipped", "approved"]);
  });

  it("prefers skipped when one item says full and another partial", () => {
    const plan = { chunks: [chunk("002", "pending")] };

    expect(withEarlyWork(plan, [early("002", "full"), early("002", "partial")]).chunks[0]?.status).toBe("skipped");
  });
});

describe("withCorrections", () => {
  it("adds what the user sent earlier chunks back for, and only that", () => {
    const attempt = { summary: "s" };
    const earlier = [
      {
        ...chunk("Title screen", "approved"),
        attempts: [{ ...attempt, kind: "fix" as const, reason: "Letters\nare squeezed." }],
      },
      { ...chunk("Map", "approved"), attempts: [attempt, { ...attempt, reason: "Too clever." }] },
    ];
    const text = withCorrections("- Use const.\n", earlier);
    expect(text).toMatch(/^- Use const\.\n\nWhat the user sent earlier chunks back for/);
    expect(text.split("\n").filter((line) => line.includes(' in "'))).toEqual([
      '- Had fixed in "Title screen": Letters are squeezed.',
      '- Turned down in "Map": Too clever.',
    ]);
    expect(withCorrections("- Use const.\n", [chunk("Map", "approved")])).toBe("- Use const.\n");
  });
});
