import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { Markdown, parseBlocks } from "./chat/markdown.js";
import { fakeSession, harnessView, sessionView } from "./test-fixtures.js";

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
