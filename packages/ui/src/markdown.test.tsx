import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AnnotatedCode } from "./annotated-code.js";
import { App } from "./app.js";
import { InlineMarkdown, Markdown, parseBlocks, RichText } from "./chat/markdown.js";
import { QuestionCard } from "./chat/turn-view.js";
import { fakeSession, harnessView, planChunk, sessionView } from "./test-fixtures.js";

/** A spec as core's `renderSpec` writes it. */
const SPEC = [
  "# Live Debate Courtroom Platform",
  "> **Request**\n>\n> Two users debate live.\n> Spectators *watch*.",
  "## Goal\n\nLet two people debate with an audience.",
  "## Design\n\n### Rooms\n\n1. Pick a topic\n2. Wait for an opponent\n   - countdown starts when full\n   - spectators can join\n\n---\n\nUses `socket.io`, see [the docs](https://socket.io).",
  "## Assumptions\n\n_None._",
].join("\n\n");

describe("parseBlocks", () => {
  it("understands headings, quotes, rules and nested lists", () => {
    expect(parseBlocks("# Title ##\n> **Request**\n>\n> line one\n> line two\n\n- a\n  - b\n- c\n\n***")).toEqual([
      { kind: "heading", level: 1, text: "Title" },
      {
        kind: "quote",
        blocks: [
          { kind: "paragraph", text: "**Request**" },
          { kind: "paragraph", text: "line one\nline two" },
        ],
      },
      {
        kind: "list",
        ordered: false,
        start: 1,
        items: [
          {
            text: "a",
            children: [{ kind: "list", ordered: false, start: 1, items: [{ text: "b", children: [] }] }],
          },
          { text: "c", children: [] },
        ],
      },
      { kind: "rule" },
    ]);
  });

  it("keeps a numbered list's start, continues items onto later lines and treats `#hashtag` as text", () => {
    expect(parseBlocks("3. three\ncarried on\n4. four\n\n#hashtag")).toEqual([
      {
        kind: "list",
        ordered: true,
        start: 3,
        items: [
          { text: "three\ncarried on", children: [] },
          { text: "four", children: [] },
        ],
      },
      { kind: "paragraph", text: "#hashtag" },
    ]);
  });

  it("doesn't mistake bold at the start of a line for a list or a rule", () => {
    expect(parseBlocks("**Bold** start")).toEqual([{ kind: "paragraph", text: "**Bold** start" }]);
  });
});

describe("Markdown", () => {
  it("renders the spec's headings, quoted request, lists and inline styles, never raw Markdown", () => {
    const { container } = render(<Markdown text={SPEC} />);

    expect(screen.getByRole("heading", { level: 1, name: "Live Debate Courtroom Platform" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Design" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Rooms" })).toBeTruthy();
    const quote = container.querySelector("blockquote");
    expect(quote?.querySelector("strong")?.textContent).toBe("Request");
    expect(quote?.querySelector("em")?.textContent).toBe("watch");
    const steps = container.querySelector("ol");
    expect(within(steps as HTMLElement).getAllByRole("listitem")).toHaveLength(4);
    expect(steps?.querySelector("ul li")?.textContent).toBe("countdown starts when full");
    expect(container.querySelector("hr")).toBeTruthy();
    expect(container.querySelector("code")?.textContent).toBe("socket.io");
    expect(container.querySelector("em")?.textContent).toBe("watch");
    expect(screen.getByText("None.").tagName).toBe("EM");
    // Links show their text but can't navigate the app.
    expect(container.querySelector("a")).toBeNull();
    expect(screen.getByText("the docs").getAttribute("title")).toBe("https://socket.io");
    expect(container.textContent).not.toMatch(/[#>*]|\]\(/);
  });

  it("never renders HTML from the text", () => {
    const { container } = render(<Markdown text={"<img src=x onerror=alert(1)> **<b>hi</b>**"} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("inline Markdown", () => {
  const html = (text: string) => render(<InlineMarkdown text={text} />).container.innerHTML;

  it("lets code spans win, so stars and underscores inside them stay literal", () => {
    expect(html("run `a*b*c` then *go*")).toBe("run <code>a*b*c</code> then <em>go</em>");
    expect(html("**use `x_y`**")).toBe("<strong>use <code>x_y</code></strong>");
    expect(html("`` a`b ``")).toBe("<code>a`b</code>");
    expect(html("an ` unclosed tick")).toBe("an ` unclosed tick");
  });

  it("only styles text wrapped tightly in its markers, never maths or snake_case", () => {
    expect(html("2 * 3 * 4")).toBe("2 * 3 * 4");
    expect(html("my_var_name and __init__")).toBe("my_var_name and <strong>init</strong>");
    expect(html("_quiet_ and ~~old~~")).toBe("<em>quiet</em> and <del>old</del>");
    expect(html("*a **b** c*")).toBe("<em>a <strong>b</strong> c</em>");
  });

  it("honours backslash escapes and lets emphasis run onto the next line", () => {
    expect(html("\\*not italic\\* and \\`not code`")).toBe("*not italic* and `not code`");
    expect(html("**bold\nacross**")).toBe("<strong>bold\nacross</strong>");
  });
});

describe("tables", () => {
  it("parses pipe tables with alignment, escaped pipes and pipes inside code", () => {
    expect(parseBlocks("Intro\n| Name | Use |\n|:--|--:|\n| `a|b` | x \\| y |\n| short |")).toEqual([
      { kind: "paragraph", text: "Intro" },
      {
        kind: "table",
        align: ["left", "right"],
        header: ["Name", "Use"],
        rows: [
          ["`a|b`", "x | y"],
          ["short", ""],
        ],
      },
    ]);
  });

  it("renders a table with inline styles in its cells, and leaves a lone pipe line as text", () => {
    const { container } = render(
      <Markdown text={"| Flag | Effect |\n| --- | --- |\n| `--force` | **overwrites** |"} />,
    );
    expect(container.querySelector("th")?.textContent).toBe("Flag");
    expect(container.querySelector("td code")?.textContent).toBe("--force");
    expect(container.querySelector("td strong")?.textContent).toBe("overwrites");
    expect(parseBlocks("a | b\n---")).toEqual([{ kind: "paragraph", text: "a | b" }, { kind: "rule" }]);
  });
});

describe("margin notes", () => {
  it("render the note's Markdown instead of showing backticks and stars", () => {
    const text =
      "`shamefully-hoist=true` tells pnpm to flatten dependencies. A package can only import its *declared* " +
      "dependencies.\n\n- Vite plugins\n- dynamic `require`";
    const { container } = render(
      <AnnotatedCode
        file=".npmrc"
        rows={[{ key: "l1", kind: "line", text: "shamefully-hoist=true", newLine: 1 }]}
        annotations={[
          { index: 0, annotation: { file: ".npmrc", range: { startLine: 1, endLine: 1 }, kind: "line", text } },
        ]}
        tokens={undefined}
        notesMode="beside"
      />,
    );
    const row = screen.getByText("shamefully-hoist=true", { selector: "td.code-text *, td.code-text" }).closest("tr");
    if (!row) throw new Error("no row for line 1");
    fireEvent.mouseEnter(row);
    const note = container.querySelector(".note-card .note") as HTMLElement;
    expect(note.querySelector("code")?.textContent).toBe("shamefully-hoist=true");
    expect(note.querySelector("em")?.textContent).toBe("declared");
    expect(within(note).getAllByRole("listitem")).toHaveLength(2);
    expect(note.textContent).not.toMatch(/[`*]/);
  });

  it("render the same Markdown in a note shown in the code", () => {
    const { container } = render(
      <AnnotatedCode
        file=".npmrc"
        rows={[{ key: "l1", kind: "line", text: "x=1", newLine: 1 }]}
        annotations={[
          {
            index: 0,
            annotation: { file: ".npmrc", range: { startLine: 1, endLine: 1 }, kind: "line", text: "Sets *x*." },
          },
        ]}
        tokens={undefined}
      />,
    );
    const note = container.querySelector(".inline-note") as HTMLElement;
    expect(note.querySelector("em")?.textContent).toBe("x");
    expect(note.textContent).not.toMatch(/[`*]/);
  });
});

describe("model-written text elsewhere", () => {
  it("renders Markdown in the planner's question and its suggested answers", () => {
    const { container } = render(
      <QuestionCard
        question={{
          questionId: "q1",
          question: "Which store?\n\n- **SQLite**: one file\n- `Postgres`: a server",
          suggestions: ["Use `better-sqlite3`"],
        }}
        onAnswer={() => {}}
        onOther={() => {}}
      />,
    );
    const question = container.querySelector(".chat-question-text") as HTMLElement;
    expect(question.querySelector("strong")?.textContent).toBe("SQLite");
    expect(within(question).getAllByRole("listitem")).toHaveLength(2);
    const option = screen.getByRole("button", { name: /better-sqlite3/ });
    expect(option.querySelector("code")?.textContent).toBe("better-sqlite3");
    expect(container.textContent).not.toMatch(/[`*]/);
  });

  it("renders Markdown in the Plan panel's chunk titles and intents", async () => {
    const chunk = { ...planChunk("001"), title: "Add the `sum` helper", intent: "Uses **reduce**, not a loop." };
    const view = sessionView(
      harnessView({ phase: "PLAN_REVIEW", chunkId: null, presented: null, plan: { chunks: [chunk] } }),
    );
    const session = fakeSession({ "app.chooseProject": vi.fn(async () => view) });
    render(<App client={session.client} />);
    fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
    const plan = await screen.findByRole("region", { name: "LLD" });

    expect(within(plan).getByText("sum", { selector: "code" })).toBeTruthy();
    expect(within(plan).getByText("reduce", { selector: "strong" })).toBeTruthy();
    expect(plan.textContent).not.toMatch(/[`*]/);
  });
});

describe("the Spec panel", () => {
  it("renders the spec as Markdown and doesn't repeat the request the spec already quotes", async () => {
    const view = sessionView(
      harnessView({
        phase: "SPEC_REVIEW",
        request: "Two users debate live.",
        spec: SPEC,
        layout: { preset: "minimal" },
      }),
    );
    const session = fakeSession({ "app.chooseProject": vi.fn(async () => view) });
    render(<App client={session.client} />);
    fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Live Debate Courtroom Platform" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Request" })).toBeNull();
    expect(screen.getAllByText(/Two users debate live/)).toHaveLength(1);
  });
});

describe("code in Markdown", () => {
  it("tidies a fenced block's indents, and reflows it only where asked", async () => {
    const text = "```js\n    const total = items.reduce((sum,x)=>sum+x,0);\n```";
    const { container, rerender } = render(<Markdown text={text} />);
    expect(container.querySelector("pre")?.textContent).toBe("const total = items.reduce((sum,x)=>sum+x,0);");

    rerender(<Markdown text={text} reflowCode />);
    await waitFor(() =>
      expect(container.querySelector("pre")?.textContent).toBe("const total = items.reduce((sum, x) => sum + x, 0);"),
    );
  });

  it("renders one-paragraph text inline and text with a code block as blocks", () => {
    const { container, rerender } = render(<RichText text="Run `npm test`" />);
    expect(container.querySelector(".rich-inline code")?.textContent).toBe("npm test");
    expect(container.querySelector("pre")).toBeNull();

    rerender(<RichText text={"Run this:\n```bash\nnpm test\n```"} />);
    expect(container.querySelector(".rich-blocks p")?.textContent).toBe("Run this:");
    expect(container.querySelector(".rich-blocks pre")?.textContent).toBe("npm test");
  });
});
