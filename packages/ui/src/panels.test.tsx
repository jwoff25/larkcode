import type { BigRequestView, HarnessView, MethodHandlers, QuizQuestionPrompt, SessionView } from "@larkcode/rpc";
import type { Review } from "@larkcode/schema";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import type { Highlighter } from "./highlight.js";
import { CHUNK, fakeSession, findPanel, harnessView, planChunk, result, SUM, sessionView } from "./test-fixtures.js";
import { NOTES_MODE_STORAGE_KEY } from "./workspace-nav.js";

async function openApp(view: SessionView, overrides: Partial<MethodHandlers> = {}, highlighter?: Highlighter) {
  const session = fakeSession({ "app.chooseProject": vi.fn(async () => view), ...overrides });
  render(<App client={session.client} highlighter={highlighter} />);
  fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
  await screen.findByText(view.projectName);
  return session;
}

/** Shows notes in a card beside the code (hover and pin) instead of in the code, as the window remembers. */
function notesBeside(): void {
  localStorage.setItem(NOTES_MODE_STORAGE_KEY, "beside");
}

function notes(): HTMLElement {
  return screen.getByRole("complementary", { name: "Notes for src/sum.js" });
}

describe("the Changes panel", () => {
  it("shows a note while a marked line is hovered or focused, and pins it on click", async () => {
    notesBeside();
    await openApp(sessionView());
    const changes = await findPanel("Changes");
    expect(within(notes()).getByText(/Hover over a marked line/)).toBeTruthy();

    const firstLine = within(changes).getByText("export function sum(a, b) {").closest("tr");
    if (!firstLine) throw new Error("no row for line 1");
    fireEvent.mouseEnter(firstLine);
    expect(within(notes()).getByText("Declares sum.")).toBeTruthy();
    expect(within(notes()).queryByText("Plain addition is enough.")).toBeNull();
    fireEvent.mouseLeave(firstLine);

    const marker = within(changes).getByRole("button", { name: "Note for line 2" });
    fireEvent.focus(marker);
    // The narrowest note comes first: the line's why-note, then the block around it.
    expect(
      within(notes())
        .getAllByRole("paragraph")
        .map((p) => p.textContent),
    ).toEqual(["Plain addition is enough.", "Declares sum."]);
    fireEvent.click(marker);
    fireEvent.blur(marker);
    expect(within(notes()).getByText("Why, line 2 (pinned)")).toBeTruthy();
    expect(marker.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(marker);
    expect(within(notes()).getByText(/Hover over a marked line/)).toBeTruthy();
  });

  it("keeps the file tabs and the view toggle above the code, out of its scroll area", async () => {
    await openApp(sessionView());
    const changes = await findPanel("Changes");
    const code = within(changes).getByTestId("changes-code");
    // Only the code scrolls, so the header stays in view however far down the file is scrolled.
    expect(within(code).getByText("export function sum(a, b) {")).toBeTruthy();
    expect(within(code).queryByRole("tablist", { name: "Files in this chunk" })).toBeNull();
    expect(within(code).queryByRole("button", { name: "Diff" })).toBeNull();
    const header = within(changes).getByRole("tablist", { name: "Files in this chunk" }).parentElement;
    expect(header?.classList.contains("changes-header")).toBe(true);
    expect(header?.compareDocumentPosition(code)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("switches between the diff and the full file, and between files", async () => {
    const second = { file: "src/main.js", patch: "--- a/src/main.js\n+++ b/src/main.js\n@@ -1 +1 @@\n-old\n+new\n" };
    const chunk = { ...CHUNK, changes: [...CHUNK.changes, second] };
    const view = sessionView(
      harnessView({
        presented: {
          chunk,
          position: 1,
          total: 2,
          files: [
            { file: "src/sum.js", content: SUM },
            { file: "src/main.js", content: "first\nnew\n" },
          ],
        },
      }),
    );
    await openApp(view);
    const changes = await findPanel("Changes");

    expect(within(changes).getByText("2 files")).toBeTruthy();
    fireEvent.click(within(changes).getByRole("tab", { name: "src/main.js" }));
    expect(within(changes).getByText("old")).toBeTruthy();
    fireEvent.click(within(changes).getByRole("button", { name: "Full file" }));

    expect(within(changes).queryByText("old")).toBeNull();
    expect(within(changes).getByText("first")).toBeTruthy();
    expect(within(within(changes).getByTestId("changes-code")).getByText("new")).toBeTruthy();
  });

  it("describes the open file in plain language, with what the chunk changed marked", async () => {
    const changedFile = {
      file: "src/main.js",
      patch: "--- a/src/main.js\n+++ b/src/main.js\n@@ -1 +1 @@\n-old\n+new\n",
    };
    const chunk = {
      ...CHUNK,
      changes: [...CHUNK.changes, changedFile],
      fileSummaries: [
        { file: "src/sum.js", summary: "Adds two numbers together.", before: null },
        { file: "src/main.js", summary: "Starts the app. It also prints a total.", before: "Starts the app." },
      ],
    };
    const files = [
      { file: "src/sum.js", content: SUM },
      { file: "src/main.js", content: "new\n" },
    ];
    await openApp(sessionView(harnessView({ presented: { chunk, position: 1, total: 2, files } })));
    const changes = await findPanel("Changes");

    // A new file is all new, so nothing in its summary is marked.
    const added = within(changes).getByRole("region", { name: "About src/sum.js" });
    expect(added.textContent).toBe("About this fileNew fileAdds two numbers together.");
    expect(added.querySelector("mark")).toBeNull();

    fireEvent.click(within(changes).getByRole("tab", { name: "src/main.js" }));
    const updated = within(changes).getByRole("region", { name: "About src/main.js" });
    expect(updated.querySelector(".file-summary-text")?.textContent).toBe("Starts the app. It also prints a total.");
    expect([...updated.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["It also prints a total."]);
    expect(within(updated).getByText("Red: changed by this chunk")).toBeTruthy();
  });

  it("tints file tabs by kind, marks new files and unit tests, and links each test to the code it checks", async () => {
    notesBeside();
    const test = {
      file: "src/sum.test.js",
      patch: "--- /dev/null\n+++ b/src/sum.test.js\n@@ -0,0 +1,2 @@\n+test('adds', () => {\n+});\n",
    };
    const config = { file: "package.json", patch: "--- a/package.json\n+++ b/package.json\n@@ -1 +1 @@\n-{}\n+{ }\n" };
    const chunk = {
      ...CHUNK,
      changes: [...CHUNK.changes, test, config],
      filePurposes: [{ file: "src/sum.js", purpose: "Adds two numbers." }],
      folderPurposes: [{ folder: "src", purpose: "The program's code." }],
      unitTests: [
        {
          file: "src/sum.test.js",
          range: { startLine: 1, endLine: 2 },
          name: "adds",
          covers: { file: "src/sum.js", name: "sum", range: { startLine: 1, endLine: 3 } },
        },
      ],
    };
    const view = sessionView(
      harnessView({
        presented: {
          chunk,
          position: 1,
          total: 2,
          files: [
            { file: "src/sum.js", content: SUM },
            { file: "src/sum.test.js", content: "test('adds', () => {\n});\n" },
            { file: "package.json", content: "{ }\n" },
          ],
        },
      }),
    );
    await openApp(view);
    const changes = await findPanel("Changes");

    expect(within(changes).getByRole("tab", { name: "src/sum.js, new file" }).className).toContain("file-kind-code");
    expect(within(changes).getByRole("tab", { name: "package.json" }).className).toContain("file-kind-config");
    const testTab = within(changes).getByRole("tab", { name: "src/sum.test.js, new file, unit tests" });
    expect(testTab.className).toContain("file-kind-test");
    // Files are grouped by folder, with the folder written once and only the file names on the tabs.
    const groups = [...changes.querySelectorAll(".file-group")].map((g) => g.textContent);
    expect(groups).toEqual(["src/sum.jsnewsum.test.jsnewunit tests", "top levelpackage.json"]);

    // Resting on a tab or a folder name says what it's for; old chunks without descriptions show just the path.
    fireEvent.focus(within(changes).getByRole("tab", { name: "src/sum.js, new file" }));
    const tip = screen.getByRole("tooltip");
    expect(tip.textContent).toBe("Adds two numbers.src/sum.js · Code");
    expect(within(changes).getByRole("tab", { name: "src/sum.js, new file" }).getAttribute("aria-describedby")).toBe(
      tip.id,
    );
    fireEvent.blur(within(changes).getByRole("tab", { name: "src/sum.js, new file" }));
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseEnter(within(changes).getByText("src/"));
    expect((await screen.findByRole("tooltip")).textContent).toBe("The program's code.src/");
    fireEvent.mouseLeave(within(changes).getByText("src/"));
    fireEvent.focus(within(changes).getByRole("tab", { name: "package.json" }));
    expect(screen.getByRole("tooltip").textContent).toBe("package.json · Config, build file or asset");
    fireEvent.blur(within(changes).getByRole("tab", { name: "package.json" }));

    fireEvent.click(testTab);
    fireEvent.click(within(changes).getByRole("button", { name: "Note for line 1" }));
    const testNotes = screen.getByRole("complementary", { name: "Notes for src/sum.test.js" });
    expect(within(testNotes).getByText(/Unit test, lines 1–2/)).toBeTruthy();
    expect(testNotes.textContent).toContain("adds checks sum in src/sum.js, lines 1–3.");

    fireEvent.click(within(testNotes).getByRole("button", { name: "Go to sum" }));
    expect(within(changes).getByRole("tab", { name: "src/sum.js, new file" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    // The tested code's note is pinned, and links back to the test.
    expect(notes().textContent).toContain("Checked by adds.");
    fireEvent.click(within(notes()).getByRole("button", { name: "Go to the test" }));
    expect(testTab.getAttribute("aria-selected")).toBe("true");
  });

  it("colours code with the highlighter's tokens", async () => {
    const highlighter: Highlighter = {
      tokenize: async (code) =>
        code.split("\n").map((line) => [{ content: line, color: line.includes("return") ? "#ff0000" : undefined }]),
    };
    await openApp(sessionView(), {}, highlighter);
    const changes = await findPanel("Changes");

    await waitFor(() => {
      const token = within(changes).getByText("return a + b;");
      expect(token.tagName).toBe("SPAN");
      expect(token.style.color).toBe("rgb(255, 0, 0)");
    });
  });
});

describe("Changes", () => {
  it("reads top to bottom: the chunk's title and summary, its code with the notes in it, then why and how to check it", async () => {
    await openApp(sessionView());
    const chunk = await findPanel("Changes");

    expect(within(chunk).getByText(/^Chunk \d+ of \d+$/)).toBeTruthy();
    const summary = within(chunk).getByText("Adds a sum function.");
    const code = within(chunk).getByTestId("changes-code");
    const why = within(chunk).getByRole("region", { name: "Why" });
    expect(summary.compareDocumentPosition(code)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(code.compareDocumentPosition(why)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(why).getByText("Instead of")).toBeTruthy();
    expect(within(why).getByText("It hoists.")).toBeTruthy();
    expect(within(chunk).getByRole("region", { name: "Verify" })).toBeTruthy();
    expect(screen.queryByText("What's next")).toBeNull();
  });

  it("shows each note in the code just above the first line it explains, widest first", async () => {
    await openApp(sessionView());
    const chunk = await findPanel("Changes");
    const code = within(chunk).getByTestId("changes-code");

    // No hovering needed, and no card beside the code.
    expect(screen.queryByRole("complementary", { name: "Notes for src/sum.js" })).toBeNull();
    const cards = within(code).getAllByRole("note");
    expect(cards.map((card) => card.textContent)).toEqual([
      "Notelines 1–3Declares sum.",
      "Whyline 2Plain addition is enough.",
    ]);
    const rows = [...code.querySelectorAll("tr")];
    const rowOf = (el: Element) => rows.indexOf(el.closest("tr") as HTMLTableRowElement);
    const lineRow = (text: string) => rowOf(within(code).getByText(text));
    expect(rowOf(cards[0] as Element)).toBeLessThan(lineRow("export function sum(a, b) {"));
    expect(rowOf(cards[1] as Element)).toBeGreaterThan(lineRow("export function sum(a, b) {"));
    expect(rowOf(cards[1] as Element)).toBeLessThan(lineRow("return a + b;"));
    // Marked lines don't respond to the pointer: their notes are already showing.
    expect(within(code).queryByRole("button", { name: /Note for line/ })).toBeNull();
  });

  it("moves the notes beside the code or hides them, and the window remembers the choice", async () => {
    await openApp(sessionView());
    const chunk = await findPanel("Changes");
    const toggle = within(chunk).getByRole("group", { name: "Notes" });
    expect(within(toggle).getByRole("button", { name: "In the code" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(within(toggle).getByRole("button", { name: "Beside" }));
    expect(within(chunk).queryAllByRole("note")).toHaveLength(0);
    expect(notes()).toBeTruthy();
    expect(localStorage.getItem(NOTES_MODE_STORAGE_KEY)).toBe("beside");

    fireEvent.click(within(toggle).getByRole("button", { name: "Hidden" }));
    expect(within(chunk).queryAllByRole("note")).toHaveLength(0);
    expect(screen.queryByRole("complementary", { name: "Notes for src/sum.js" })).toBeNull();
    // The marked lines stay tinted.
    expect(within(chunk).getByText("return a + b;").closest("tr")?.className).toContain("has-note");
  });
});

const REVIEW: Review = {
  chunkId: "001",
  appliedSha: "b".repeat(40),
  editsSha: "c".repeat(40),
  hunks: [
    { id: "h1", file: "src/sum.js", patch: "@@ -2 +2 @@\n-  return a + b;\n+  return a - b;\n" },
    { id: "h2", file: "src/sum.js", patch: "@@ -3 +3 @@\n-}\n+} // end\n" },
  ],
  items: [
    {
      category: "bug",
      hunks: ["h1"],
      summary: "Subtracts instead of adding.",
      confidence: 0.9,
      problem: "sum now subtracts.",
      fix: {
        sha: "d".repeat(40),
        changes: [{ file: "src/sum.js", patch: "@@ -2 +2 @@\n-  return a - b;\n+  return a + b;\n" }],
      },
      decision: "pending",
    },
    {
      category: "ambiguous",
      hunks: ["h2"],
      summary: "Adds a comment.",
      confidence: 0.4,
      question: "Style?",
      guess: null,
    },
  ],
};

describe("the Review panel", () => {
  it("decides on proposals and answers questions, and holds Approve until nothing is pending", async () => {
    const view = sessionView(harnessView({ phase: "RECONCILE", review: REVIEW, pendingReviewItems: [1, 2] }));
    const { handlers } = await openApp(view, { "session.decideReviewItem": vi.fn(async () => result(view)) });
    const review = await findPanel("Review");

    expect(within(review).getByText("2 items need you before the chunk can be approved.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve" })).toHaveProperty("disabled", true);
    fireEvent.click(within(review).getByRole("button", { name: "Accept fix" }));
    await waitFor(() =>
      expect(handlers["session.decideReviewItem"]).toHaveBeenCalledWith({ item: 1, decision: "accept" }),
    );

    fireEvent.click(within(review).getByRole("button", { name: "A style preference" }));
    await waitFor(() =>
      expect(handlers["session.answerReviewItem"]).toHaveBeenCalledWith({ item: 2, category: "style" }),
    );
  });

  it("answers a question in the user's own words in its own box", async () => {
    const view = sessionView(harnessView({ phase: "RECONCILE", review: REVIEW, pendingReviewItems: [2] }));
    const { handlers } = await openApp(view);
    const review = await findPanel("Review");

    fireEvent.click(within(review).getByRole("button", { name: "Other (say it in your own words)" }));
    const answer = within(review).getByRole("button", { name: "Answer" });
    expect(answer).toHaveProperty("disabled", true);
    fireEvent.change(within(review).getByRole("textbox", { name: "What is this edit?" }), {
      target: { value: "  A note for myself.  " },
    });
    fireEvent.click(answer);

    await waitFor(() =>
      expect(handlers["session.answerReviewItem"]).toHaveBeenCalledWith({ item: 2, text: "A note for myself." }),
    );
  });
});

describe("the Review panel's diffs", () => {
  it("colour removed and added lines in the file's language, tinted by side", async () => {
    const highlighter: Highlighter = {
      tokenize: async (code) =>
        code.split("\n").map((line) => [{ content: line, color: line.includes("return") ? "#ff0000" : undefined }]),
    };
    const view = sessionView(harnessView({ phase: "RECONCILE", review: REVIEW, pendingReviewItems: [1, 2] }));
    await openApp(view, {}, highlighter);
    const review = await findPanel("Review");

    // The proposed fix removes `return a - b;` and adds `return a + b;`; both sides are coloured.
    const coloured = (text: string, side: string) =>
      within(review)
        .getAllByText(text)
        .some((token) => token.style.color === "rgb(255, 0, 0)" && token.closest(`.patch-${side}`) !== null);
    await waitFor(() => expect(coloured("return a - b;", "removed")).toBe(true));
    expect(coloured("return a + b;", "added")).toBe(true);
  });
});

describe("the HLD panel", () => {
  it("has a ? that explains the High Level Design", async () => {
    const view = sessionView(harnessView({ phase: "SPEC_REVIEW", chunkId: null, presented: null }));
    await openApp(view);
    const panel = await findPanel("HLD");

    const help = within(panel).getByRole("button", { name: "What is the High Level Design?" });
    const tip = document.getElementById(help.getAttribute("aria-describedby") ?? "");
    expect(tip?.textContent).toMatch(/what will be built and why/);
  });
});

describe("the Plan panel", () => {
  it("lists the chunks at plan review, with feedback going through the chat", async () => {
    const view = sessionView(harnessView({ phase: "PLAN_REVIEW", chunkId: null, presented: null }));
    const { handlers } = await openApp(view);
    const plan = await findPanel("LLD");

    expect(within(plan).getAllByRole("listitem")).toHaveLength(2);
    // Chunks go by their titles, which say what each one is for, not by their numbers.
    expect(within(plan).getByText("Chunk 001 title", { selector: "strong" })).toBeTruthy();
    expect(within(plan).queryByText(/^001 /)).toBeNull();
    expect(within(plan).getByText(/tell LarkCode what to change in the chat/)).toBeTruthy();
    const box = screen.getByRole("textbox", { name: "Message LarkCode" });
    expect(box.getAttribute("placeholder")).toBe("Ask for changes to the LLD…");
    fireEvent.change(box, { target: { value: "fewer chunks" } });
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() =>
      expect(handlers["session.chat"]).toHaveBeenCalledWith({
        message: "fewer chunks",
        mode: "code",
      }),
    );
  });

  it("shows the Low Level Design above the chunks, with a ? that explains both designs", async () => {
    const lld = "# Sum\n\n_Low Level Design (LLD)_\n\n## File structure\n\nsrc/sum.mjs";
    const view = sessionView(harnessView({ phase: "PLAN_REVIEW", chunkId: null, presented: null, lld }));
    await openApp(view);
    const plan = await findPanel("LLD");

    expect(within(plan).getByRole("heading", { name: "File structure" })).toBeTruthy();
    const help = within(plan).getByRole("button", { name: "What is the Low Level Design?" });
    const tip = document.getElementById(help.getAttribute("aria-describedby") ?? "");
    expect(tip?.textContent).toMatch(/how it will be built: the file structure/);
    // The ? sits in the design's summary but doesn't fold it away.
    fireEvent.click(help);
    expect(plan.querySelector("details.lld")?.hasAttribute("open")).toBe(true);
  });

  const atPlanTab = { phase: "PLAN_REVIEW", chunkId: null, presented: null } as const;
  const big: Omit<BigRequestView, "state"> = {
    id: "big-1",
    title: "Profile pages",
    request: "add public profile pages",
    attachments: [],
    suggested: "this-plan",
    addition: null,
    problem: null,
  };

  it("shows only what a big request adds to the plan, to approve or change", async () => {
    const addition = {
      hld: "Everyone gets a page.",
      lld: "One module.",
      chunks: [{ title: "Show a profile", intent: "Adds the page.", files: ["src/profile.ts"], estLines: 40 }],
      before: null,
    };
    const { handlers } = await openApp(
      sessionView(harnessView({ ...atPlanTab, bigRequests: [{ ...big, state: "review", addition }] })),
    );
    const review = await screen.findByRole("region", { name: "Added to the plan: Profile pages" });
    expect(review.textContent).toContain("adds 1 chunk (about 40 lines) at the end");
    expect(within(review).getByText("Everyone gets a page.")).toBeTruthy();

    fireEvent.click(within(review).getByRole("button", { name: "Ask for changes" }));
    fireEvent.change(within(review).getByLabelText("What should be different?"), { target: { value: "no photos" } });
    fireEvent.click(within(review).getByRole("button", { name: "Draft it again" }));
    await waitFor(() =>
      expect(handlers["session.changeRequest"]).toHaveBeenCalledWith({
        id: "big-1",
        change: { type: "revise", feedback: "no photos" },
      }),
    );
  });

  it("lists the plans up next, to edit or remove", async () => {
    const view = sessionView(harnessView({ ...atPlanTab, bigRequests: [{ ...big, state: "next-plan" }] }));
    const { handlers } = await openApp(view, { "session.changeRequest": vi.fn(async () => result(view)) });
    const upNext = await screen.findByRole("region", { name: "Up next" });
    expect(within(upNext).queryByRole("button", { name: "Start next plan" })).toBeNull();

    fireEvent.click(within(upNext).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(upNext).getByLabelText("What to build"), { target: { value: "profiles with photos" } });
    fireEvent.click(within(upNext).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(handlers["session.changeRequest"]).toHaveBeenCalledWith({
        id: "big-1",
        change: { type: "edit", title: "Profile pages", request: "profiles with photos" },
      }),
    );

    // One more press, so a slip doesn't lose the request.
    fireEvent.click(await within(upNext).findByRole("button", { name: "Remove" }));
    fireEvent.click(within(upNext).getByRole("button", { name: "Remove for good?" }));
    await waitFor(() =>
      expect(handlers["session.changeRequest"]).toHaveBeenCalledWith({ id: "big-1", change: { type: "remove" } }),
    );
  });

  it("says which fixes are being planned, until the host reports that they joined the plan", async () => {
    // The Plan tab shows the LLD by itself at this phase.
    const atPlan = { phase: "PLAN_REVIEW", chunkId: null, presented: null } as const;
    const waiting = sessionView(
      harnessView({
        ...atPlan,
        waitingFixes: [{ id: "fix-1", title: "Fix the footer", place: "last", asksPlace: false, isPlanned: false }],
      }),
    );
    const { server } = await openApp(waiting);
    await findPanel("LLD");
    expect(screen.getByText(/Planning a fix you asked for/).textContent).toContain("Fix the footer");

    const chunks = [planChunk("001", "presented"), planChunk("002"), planChunk("003")];
    act(() => server.notify("session.updated", { view: sessionView(harnessView({ ...atPlan, plan: { chunks } })) }));

    await waitFor(() => expect(screen.queryByText(/Planning a fix you asked for/)).toBeNull());
    expect(screen.getByText("Chunk 003 title", { selector: "strong" })).toBeTruthy();
  });

  it("shows the proposed re-plan with its diff and drift", async () => {
    const view = sessionView(
      harnessView({
        phase: "REPLAN_REVIEW",
        presented: null,
        plan: { chunks: [planChunk("001", "approved"), planChunk("002")] },
        replan: {
          chunkId: "001",
          triggers: ["direction-change"],
          status: "proposed",
          reasons: ["Use subtraction instead."],
          baseSha: "e".repeat(40),
          proposal: {
            previousAnswerKeySha: "f".repeat(40),
            changedFiles: ["src/sum.js"],
            affected: ["002"],
            chunks: [planChunk("002")],
            stages: [{ chunkId: "002", sha: "1".repeat(40), changedLines: 4, build: "passed" }],
            diff: [{ kind: "modified", chunkId: "002", title: "Chunk 002 title", reason: "Now subtracts." }],
            drift: { chunksAdded: 0, chunksRemoved: 0, chunksModified: 1, answerKeyLines: 4 },
          },
        },
      }),
    );
    const reject = vi.fn(async () => result(sessionView()));
    await openApp(view, { "session.reject": reject });
    const plan = await findPanel("LLD");

    expect(within(plan).getByText("Proposed changes after “Chunk 001 title”")).toBeTruthy();
    expect(within(plan).getByText("Use subtraction instead.")).toBeTruthy();
    expect(within(plan).getByText(/Chunk 002 title: Now subtracts\./)).toBeTruthy();
    expect(within(plan).getByText(/1 changed, 0 added, 0 removed; 4 answer-key lines changed/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep the old LLD" }));
    await waitFor(() => expect(reject).toHaveBeenCalledWith({ discardEdits: false }));
  });
});

describe("the Quiz panel", () => {
  const choice: QuizQuestionPrompt = {
    kind: "multiple-choice",
    prompt: "What does sum(2, 3) return?",
    concept: "addition",
    code: null,
    choices: ["5", "23"],
  };
  const lines: QuizQuestionPrompt = {
    kind: "multiple-choice",
    prompt: "What does line 2 do?",
    concept: "return",
    code: "export function sum(a, b) {\n  return a + b;\n}\n",
    choices: ["Returns the total", "Logs the total"],
  };
  const graded = (question: QuizQuestionPrompt) => ({
    ...question,
    choices: question.choices.map((text) => ({ text, why: `Why ${text}.` })),
    correct: 0,
    explanation: "It adds.",
  });

  it("starts a gated quiz from the actions bar, with no way to skip or approve", async () => {
    const { handlers } = await openApp(sessionView(harnessView({ phase: "QUIZ" })));
    // Until the questions are written the chunk's changes stay in front; the Quiz tab is a click away.
    await waitFor(() => expect(document.querySelector(".dv-tab.dv-active-tab")?.textContent).toBe("Changes"));
    const quiz = await showPanel("Quiz");

    expect(within(quiz).getByText(/you need 80% to go on/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Skip the quiz" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    fireEvent.click(within(quiz).getByRole("button", { name: "Take the quiz" }));
    await waitFor(() => expect(handlers["session.startQuiz"]).toHaveBeenCalledWith({}));
  });

  it("offers to skip an optional quiz", async () => {
    const view = sessionView(
      harnessView({ phase: "QUIZ", quiz: { mode: "optional", passThreshold: 0.8, rounds: [] } }),
    );
    const { handlers } = await openApp(view);

    fireEvent.click(await screen.findByRole("button", { name: "Skip the quiz" }));
    await waitFor(() => expect(handlers["session.skipQuiz"]).toHaveBeenCalledWith({}));
  });

  it("sends the picked letters once every question is answered, showing a question's code", async () => {
    const view = sessionView(
      harnessView({
        phase: "QUIZ",
        quiz: {
          mode: "gated",
          passThreshold: 0.8,
          rounds: [{ graded: false, reexplanation: null, questions: [choice, lines] }],
        },
      }),
    );
    const { handlers } = await openApp(view);
    const quiz = await findPanel("Quiz");
    const check = within(quiz).getByRole("button", { name: "Check my answers" });

    expect(screen.getByRole("button", { name: "Take the quiz" }).hasAttribute("disabled")).toBe(true);
    // The snippet is numbered in a gutter that isn't part of its text, and its lines stay where they were.
    const code = within(quiz).getByText("return a + b;", { exact: false }).closest("pre");
    expect(code?.classList.contains("is-numbered")).toBe(true);
    expect(code?.textContent).toBe("export function sum(a, b) {\n  return a + b;\n}");
    expect(within(quiz).getByText("0 of 2 answered")).toBeTruthy();
    expect(within(quiz).queryByRole("textbox")).toBeNull();
    fireEvent.click(within(quiz).getByRole("radio", { name: "A) 5" }));
    expect(check.hasAttribute("disabled")).toBe(true);
    fireEvent.click(within(quiz).getByRole("radio", { name: "B) Logs the total" }));
    fireEvent.click(check);

    await waitFor(() => expect(handlers["session.submitQuiz"]).toHaveBeenCalledWith({ answers: ["A", "B"] }));
  });

  it("shows a failed round's results with the picked choice and why, and asks for new questions", async () => {
    const view = sessionView(
      harnessView({
        phase: "QUIZ",
        quiz: {
          mode: "gated",
          passThreshold: 0.8,
          rounds: [
            {
              graded: true,
              reexplanation: null,
              questions: [graded(choice), graded(lines)],
              result: {
                answers: [
                  { response: "B", verdict: "incorrect", feedback: "Why 23. The answer is A. It adds." },
                  { response: "A", verdict: "correct", feedback: "It adds." },
                ],
                score: 0.5,
                passThreshold: 0.8,
                passed: false,
              },
            },
          ],
        },
      }),
    );
    const { handlers } = await openApp(view);
    const quiz = await findPanel("Quiz");

    expect(within(quiz).getByText("Not passed yet: 50%")).toBeTruthy();
    expect(within(quiz).getByText(/1 of 2 right/)).toBeTruthy();
    // The wrong pick and the right answer are both shown, with why the pick was wrong and why the answer is right.
    const first = within(quiz)
      .getAllByRole("listitem")
      .find((li) => li.textContent?.includes("sum(2, 3)"));
    if (!first) throw new Error("no first question");
    const picked = within(first).getByText("Your answer").closest("li");
    expect(picked?.textContent).toContain("B)");
    expect(picked?.textContent).toContain("Why 23.");
    expect(within(first).getByText("Right answer").closest("li")?.textContent).toContain("A)");
    expect(within(first).getByText("It adds.")).toBeTruthy();
    fireEvent.click(within(quiz).getByRole("button", { name: "New questions" }));
    await waitFor(() => expect(handlers["session.startQuiz"]).toHaveBeenCalledWith({}));
  });

  it("moves on to the decision from a passed quiz left waiting at QUIZ", async () => {
    const view = sessionView(
      harnessView({
        phase: "QUIZ",
        quiz: {
          mode: "gated",
          passThreshold: 0.8,
          rounds: [
            {
              graded: true,
              reexplanation: null,
              questions: [graded(choice)],
              result: {
                answers: [{ response: "A", verdict: "correct", feedback: "It adds." }],
                score: 1,
                passThreshold: 0.8,
                passed: true,
              },
            },
          ],
        },
      }),
    );
    const { handlers } = await openApp(view);
    const quiz = await findPanel("Quiz");

    expect(within(quiz).getByText("Passed: 100%")).toBeTruthy();
    expect(within(quiz).queryByRole("button", { name: "New questions" })).toBeNull();
    fireEvent.click(within(quiz).getByRole("button", { name: "Go to your decision" }));
    await waitFor(() => expect(handlers["session.skipQuiz"]).toHaveBeenCalledWith({}));
  });

  it("asks for the chunk to be explained again, aimed at what was unclear", async () => {
    const { handlers } = await openApp(sessionView());
    const description = await findPanel("Changes");

    fireEvent.change(within(description).getByRole("textbox"), { target: { value: "the return" } });
    fireEvent.click(within(description).getByRole("button", { name: "Explain it differently" }));
    await waitFor(() => expect(handlers["session.reexplain"]).toHaveBeenCalledWith({ focus: "the return" }));
    fireEvent.click(screen.getByRole("button", { name: "Re-explain" }));
    await waitFor(() => expect(handlers["session.reexplain"]).toHaveBeenCalledWith({}));
  });
});

describe("the Manual tests panel", () => {
  const tests = [
    { title: "Adds two numbers", steps: ["Open a terminal", "Run node sum.mjs 2 3"], expected: "5", checked: true },
    { title: "Adds negatives", steps: ["Run node sum.mjs -1 -2"], expected: "-3", checked: false },
  ];
  const verifying = (manualTests: Partial<HarnessView["manualTests"] & object> = {}) =>
    sessionView(
      harnessView({
        phase: "VERIFY",
        manualTests: {
          mode: "gated",
          note: null,
          prerequisites: [],
          tests: [],
          isWritten: false,
          testData: [],
          ...manualTests,
        },
      }),
    );

  it("gets the tests from the panel, with no way to skip gated ones or approve before they are written", async () => {
    const { handlers } = await openApp(verifying());
    // Until the tests are written the chunk's changes stay in front; the Manual tests tab is a click away.
    await waitFor(() => expect(document.querySelector(".dv-tab.dv-active-tab")?.textContent).toBe("Changes"));
    const panel = await showPanel("Manual tests");

    expect(within(panel).getByText(/check each one off before you approve it/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Skip manual tests" })).toBeNull();
    expect(screen.getByRole("button", { name: "Approve" })).toHaveProperty("disabled", true);
    fireEvent.click(within(panel).getByRole("button", { name: "Get manual tests" }));
    await waitFor(() => expect(handlers["session.startManualTests"]).toHaveBeenCalledWith({}));
  });

  it("checks tests off one at a time and holds Approve until every one is checked", async () => {
    const view = verifying({
      isWritten: true,
      note: "Open a terminal first.",
      tests,
      testData: ["/home/dana/.config/larkcode/projects/app-1/test-data/numbers.txt"],
    });
    const { handlers } = await openApp(view, { "session.checkManualTests": vi.fn(async () => result(view)) });
    const panel = await findPanel("Manual tests");

    expect(within(panel).getByText("1 of 2 checked off")).toBeTruthy();
    expect(within(panel).getByText("Open a terminal first.")).toBeTruthy();
    expect(within(panel).getByText(/LarkCode made these files for the tests/)).toBeTruthy();
    expect(within(panel).getByText("/home/dana/.config/larkcode/projects/app-1/test-data/numbers.txt")).toBeTruthy();
    expect(within(panel).getByText("Run node sum.mjs 2 3")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Get manual tests" })).toBeNull();
    expect(screen.getByRole("button", { name: "Approve" })).toHaveProperty("disabled", true);

    fireEvent.click(within(panel).getByRole("checkbox", { name: "Adds negatives" }));
    await waitFor(() =>
      expect(handlers["session.checkManualTests"]).toHaveBeenCalledWith({ numbers: [2], checked: true }),
    );
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Adds two numbers" }));
    await waitFor(() =>
      expect(handlers["session.checkManualTests"]).toHaveBeenCalledWith({ numbers: [1], checked: false }),
    );
  });

  it("puts the prerequisites first, then the test cases", async () => {
    const view = verifying({
      isWritten: true,
      prerequisites: ["Run: pnpm install", "Run: pnpm dev and wait for http://localhost:5173"],
      tests,
      testData: ["/home/dana/.config/larkcode/projects/app-1/test-data/numbers.txt"],
    });
    await openApp(view);
    const panel = await findPanel("Manual tests");

    const prerequisites = within(panel).getByRole("region", { name: "Prerequisites" });
    const cases = within(panel).getByRole("region", { name: "Test cases" });
    expect(prerequisites.compareDocumentPosition(cases) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(prerequisites).getByText("Do these once, in order, before the tests.")).toBeTruthy();
    expect(within(prerequisites).getByText("Run: pnpm install")).toBeTruthy();
    expect(
      within(prerequisites).getByText("/home/dana/.config/larkcode/projects/app-1/test-data/numbers.txt"),
    ).toBeTruthy();
    expect(within(cases).getByText("1 of 2 checked off")).toBeTruthy();
    expect(within(cases).getByText("Run node sum.mjs 2 3")).toBeTruthy();
  });

  it("shows no Prerequisites heading when there is nothing to prepare", async () => {
    await openApp(verifying({ isWritten: true, tests }));
    const panel = await findPanel("Manual tests");
    expect(within(panel).queryByRole("region", { name: "Prerequisites" })).toBeNull();
    expect(within(panel).getByRole("region", { name: "Test cases" })).toBeTruthy();
  });

  it("shows code in a step as a laid-out block, and the expected result apart", async () => {
    const step =
      'Send this body to /sum:\n```json\n{"numbers":[1,2,3],"label":"three small numbers to add","currency":"EUR"}\n```';
    const view = verifying({
      isWritten: true,
      tests: [{ title: "Sums a list", steps: [step], expected: "6", checked: false }],
    });
    await openApp(view);
    const panel = await findPanel("Manual tests");

    expect(within(panel).getByText("Send this body to /sum:")).toBeTruthy();
    // Laid out at once, then by Prettier, which spreads the long object and keeps the short array on one line.
    await waitFor(() =>
      expect(
        within(panel)
          .getByText(/"numbers"/)
          .closest("pre")?.textContent,
      ).toBe('{\n  "numbers": [1, 2, 3],\n  "label": "three small numbers to add",\n  "currency": "EUR"\n}'),
    );
    expect(within(panel).getByText("Expect")).toBeTruthy();
  });

  it("enables Approve once every test is checked off, and offers to skip optional ones", async () => {
    const done = tests.map((test) => ({ ...test, checked: true }));
    const view = verifying({ mode: "optional", isWritten: true, tests: done });
    const { handlers } = await openApp(view, { "session.approve": vi.fn(async () => result(view)) });

    const approve = await screen.findByRole("button", { name: "Approve" });
    expect(approve).toHaveProperty("disabled", false);
    fireEvent.click(approve);
    await waitFor(() => expect(handlers["session.approve"]).toHaveBeenCalledWith({}));
    fireEvent.click(screen.getByRole("button", { name: "Skip manual tests" }));
    await waitFor(() => expect(handlers["session.skipManualTests"]).toHaveBeenCalledWith({}));
  });
});

/** Brings a dock panel to the front by clicking its tab. */
async function showPanel(title: string): Promise<HTMLElement> {
  // The title can be on the page before its tab is, so wait for the tab.
  const tab = await screen.findByText(title, { selector: ".dv-default-tab-content" });
  fireEvent.pointerDown(tab.closest(".dv-tab") ?? tab, { button: 0 });
  return screen.findByRole("region", { name: title });
}

describe("the Code panel", () => {
  const NOTE = {
    id: "n1",
    file: "src/sum.js",
    range: { startLine: 1, endLine: 3 },
    kind: "block" as const,
    text: "Adds two numbers.",
    source: "chunk" as const,
    chunkId: "001",
    blockHash: "a".repeat(64),
    createdAt: "2026-12-10T10:00:00.000Z",
  };

  it("lists the project's files as a tree and shows a file with its margin notes", async () => {
    const readFile = vi.fn(async ({ path }: { path: string }) => ({
      path,
      content: path === "src/sum.js" ? SUM : "# demo\n",
      notes: path === "src/sum.js" ? [NOTE] : [],
      summary:
        path === "src/sum.js"
          ? { text: "Adds two numbers together.", isCurrent: true }
          : { text: "Old.", isCurrent: false },
    }));
    const { handlers } = await openApp(sessionView(), {
      "session.listFiles": vi.fn(async () => [
        { path: "README.md", noteCount: 0 },
        { path: "src/sum.js", noteCount: 1 },
      ]),
      "session.readFile": readFile,
    });
    const code = await showPanel("Code");

    // The first file with notes opens by default.
    await waitFor(() => expect(readFile).toHaveBeenCalledWith({ path: "src/sum.js" }));
    const tree = within(code).getByRole("navigation", { name: "Project files" });
    expect(within(tree).getByRole("button", { name: /src/ })).toBeTruthy();
    expect(await within(code).findByText("1 margin note", { selector: ".code-file-header span" })).toBeTruthy();
    const line = within(code).getByText("export function sum(a, b) {").closest("tr");
    if (!line) throw new Error("no row for line 1");
    fireEvent.mouseEnter(line);
    expect(within(code).getByText("Adds two numbers.")).toBeTruthy();
    expect(within(code).getByText("From “Chunk 001 title”")).toBeTruthy();

    expect(within(code).getByRole("region", { name: "About src/sum.js" }).textContent).toContain(
      "Adds two numbers together.",
    );
    expect(within(code).queryByText("The file has changed since this was written")).toBeNull();

    fireEvent.click(within(tree).getByRole("button", { name: "README.md" }));
    expect(within(tree).getByRole("button", { name: "README.md" }).getAttribute("aria-current")).toBe("true");
    await waitFor(() => expect(readFile).toHaveBeenCalledWith({ path: "README.md" }));
    expect(await within(code).findByText("No margin notes")).toBeTruthy();
    expect(within(code).getByText("The file has changed since this was written")).toBeTruthy();

    fireEvent.click(within(code).getByRole("checkbox", { name: "Only files with notes" }));
    expect(within(tree).queryByRole("button", { name: "README.md" })).toBeNull();
    fireEvent.click(within(code).getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(handlers["session.listFiles"]).toHaveBeenCalledTimes(2));
  });

  it("tags the files the chunk on show creates, and no others", async () => {
    const changed = {
      file: "src/main.js",
      patch: "--- a/src/main.js\n+++ b/src/main.js\n@@ -1 +1 @@\n-old\n+new\n",
    };
    const chunk = { ...CHUNK, changes: [...CHUNK.changes, changed] };
    await openApp(sessionView(harnessView({ presented: { chunk, position: 1, total: 2, files: [] } })), {
      "session.listFiles": vi.fn(async () =>
        ["README.md", "src/main.js", "src/sum.js"].map((path) => ({ path, noteCount: 0 })),
      ),
    });
    const code = await showPanel("Code");

    expect(await within(code).findByRole("button", { name: /^sum\.js ?new$/ })).toBeTruthy();
    expect(within(code).getByRole("button", { name: "main.js" })).toBeTruthy();
    expect(within(code).getByRole("button", { name: "README.md" })).toBeTruthy();
  });

  it("says when a file can't be shown or read", async () => {
    await openApp(sessionView(), {
      "session.listFiles": vi.fn(async () => [{ path: "logo.png", noteCount: 0 }]),
      "session.readFile": vi.fn(async ({ path }: { path: string }) => ({
        path,
        content: null,
        notes: [],
        summary: null,
      })),
    });
    const code = await showPanel("Code");
    fireEvent.click(await within(code).findByRole("button", { name: "logo.png" }));
    expect(await within(code).findByText("This file is binary or too large to show.")).toBeTruthy();
  });
});

describe("the History panel", () => {
  const SHA = "a".repeat(40);
  const COMMIT = {
    sha: SHA,
    chunkId: "001",
    title: "Add the sum function",
    date: "2026-12-17T08:00:00.000Z",
    files: [
      { path: "src/sum.js", status: "added" as const, reverted: false },
      { path: "README.md", status: "modified" as const, reverted: true },
    ],
    reverted: "some" as const,
  };

  it("lists the chunk commits and reverts a file only after a second click", async () => {
    const view = sessionView();
    const { handlers } = await openApp(view, { "session.chunkCommits": vi.fn(async () => [COMMIT]) });

    const panel = await showPanel("History");
    expect(await within(panel).findByText("Add the sum function")).toBeTruthy();
    expect(within(panel).getByText("partly reverted")).toBeTruthy();
    expect(within(panel).getByText("aaaaaaa")).toBeTruthy();
    expect(
      (within(panel).getByRole("button", { name: "Revert README.md in “Add the sum function”" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    fireEvent.click(within(panel).getByRole("button", { name: "Revert src/sum.js in “Add the sum function”" }));
    expect(handlers["session.revertCommit"]).not.toHaveBeenCalled();
    fireEvent.click(within(panel).getByRole("button", { name: "Confirm revert" }));

    await waitFor(() =>
      expect(handlers["session.revertCommit"]).toHaveBeenCalledWith({ sha: SHA, files: ["src/sum.js"] }),
    );
  });

  it("reverts a whole chunk, and can be talked out of it", async () => {
    const { handlers } = await openApp(sessionView(), { "session.chunkCommits": vi.fn(async () => [COMMIT]) });
    const panel = await showPanel("History");
    const revertChunk = await within(panel).findByRole("button", { name: "Revert “Add the sum function”" });

    fireEvent.click(revertChunk);
    fireEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
    expect(within(panel).queryByRole("button", { name: "Confirm revert" })).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Revert “Add the sum function”" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Confirm revert" }));

    await waitFor(() => expect(handlers["session.revertCommit"]).toHaveBeenCalledWith({ sha: SHA }));
  });

  it("says when nothing is committed yet", async () => {
    await openApp(sessionView());
    const panel = await showPanel("History");
    expect(await within(panel).findByText(/No chunks committed yet/)).toBeTruthy();
  });
});

describe("asking about selected lines", () => {
  const lineNumber = (region: HTMLElement, text: string): HTMLElement => {
    const row = within(region).getByText(text).closest("tr");
    const cell = row?.querySelectorAll("td.line-number")[1];
    if (!(cell instanceof HTMLElement)) throw new Error(`no line number for ${text}`);
    return cell;
  };

  it("selects a chunk's lines by their numbers and asks about them in the chat", async () => {
    notesBeside();
    const { handlers } = await openApp(sessionView());
    const changes = await findPanel("Changes");

    fireEvent.click(lineNumber(changes, "export function sum(a, b) {"));
    fireEvent.click(lineNumber(changes, "return a + b;"), { shiftKey: true });
    expect(within(notes()).getByText("Lines 1–2 of src/sum.js selected")).toBeTruthy();
    // Selecting doesn't pin the line's notes.
    expect(within(notes()).queryByText(/pinned/)).toBeNull();
    fireEvent.click(within(notes()).getByRole("button", { name: "Ask LarkCode" }));

    const chat = screen.getByRole("region", { name: "Chat" });
    expect(within(chat).getByText("Lines 1–2 of src/sum.js")).toBeTruthy();
    const box = within(chat).getByRole("textbox", { name: "Message LarkCode" });
    expect(document.activeElement).toBe(box);
    fireEvent.change(box, { target: { value: "Why not an arrow function?" } });
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() =>
      expect(handlers["session.chat"]).toHaveBeenCalledWith({
        message: "Why not an arrow function?",
        mode: "code",
        code: {
          file: "src/sum.js",
          range: { startLine: 1, endLine: 2 },
          view: "diff",
          text: "+export function sum(a, b) {\n+  return a + b;",
        },
      }),
    );
    expect(within(chat).queryByRole("button", { name: /Don't ask about/ })).toBeNull();
  });

  it("selects the lines dragged across in the Code panel, and sends them alone to be explained", async () => {
    const { handlers } = await openApp(sessionView(), {
      "session.listFiles": vi.fn(async () => [{ path: "src/sum.js", noteCount: 0 }]),
      "session.readFile": vi.fn(async ({ path }: { path: string }) => ({
        path,
        content: SUM,
        notes: [],
        summary: null,
      })),
    });
    const code = await showPanel("Code");
    fireEvent.click(await within(code).findByRole("button", { name: /^sum\.js/ }));
    const first = await within(code).findByText("export function sum(a, b) {");
    const last = within(code).getByText("}");
    const selection = document.getSelection();
    if (!selection) throw new Error("no selection");
    selection.setBaseAndExtent(last, 0, first, 1);
    fireEvent.mouseUp(within(code).getByRole("table"));

    const bar = within(code).getByText("Lines 1–3 of src/sum.js selected").closest("div");
    if (!(bar instanceof HTMLElement)) throw new Error("no selection bar");
    fireEvent.click(within(bar).getByRole("button", { name: "Ask LarkCode" }));
    const chat = screen.getByRole("region", { name: "Chat" });
    const box = within(chat).getByRole("textbox", { name: "Message LarkCode" });
    expect(box.getAttribute("placeholder")).toMatch(/Ask about the selected lines/);
    fireEvent.click(within(chat).getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(handlers["session.chat"]).toHaveBeenCalledWith({
        message: "Explain these lines.",
        mode: "code",
        code: { file: "src/sum.js", range: { startLine: 1, endLine: 3 }, view: "file", text: SUM.trimEnd() },
      }),
    );
  });

  it("lets the selection be cleared, or taken out of the chat box", async () => {
    notesBeside();
    await openApp(sessionView());
    const changes = await findPanel("Changes");
    fireEvent.click(lineNumber(changes, "return a + b;"));
    expect(within(notes()).getByText("Line 2 of src/sum.js selected")).toBeTruthy();
    fireEvent.click(within(notes()).getByRole("button", { name: "Clear the selection" }));
    expect(within(notes()).queryByText(/selected/)).toBeNull();

    fireEvent.click(lineNumber(changes, "return a + b;"));
    fireEvent.click(within(notes()).getByRole("button", { name: "Ask LarkCode" }));
    const chat = screen.getByRole("region", { name: "Chat" });
    fireEvent.click(within(chat).getByRole("button", { name: "Don't ask about line 2 of src/sum.js" }));
    expect(within(chat).queryByText("Line 2 of src/sum.js")).toBeNull();
  });
});

describe("notes beside the code while scrolling", () => {
  it("measures the sticky header, so the notes stick under it rather than behind it", async () => {
    notesBeside();
    await openApp(sessionView());
    const chunk = await findPanel("Changes");
    const panel = chunk.querySelector(".panel.changes") as HTMLElement;
    // jsdom has no layout, so the heights are 0px here; in the app they're the header's and the panel's.
    expect(panel.style.getPropertyValue("--changes-header-height")).toMatch(/^\d+px$/);
    expect(panel.style.getPropertyValue("--changes-view-height")).toMatch(/^\d+px$/);
    expect(panel.style.getPropertyValue("--changes-code-top")).toMatch(/^-?\d+px$/);
    expect(panel.style.getPropertyValue("--changes-scroll")).toBe("0px");
    const { default: css } = await import("./styles.css?raw");
    const card = /\n\.changes \.note-card \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(card).toContain("top: calc(var(--changes-header-height)");
    // A long note scrolls inside its card, which always fits in the part of the panel below its top.
    expect(card.replace(/\s+/g, " ")).toContain(
      "max-height: calc( var(--changes-view-height) - max(var(--changes-header-height) + 8px, var(--changes-code-top) - var(--changes-scroll)) - 8px );",
    );
    expect(card).toContain("overflow-y: auto");
    expect(card).toContain("overscroll-behavior: contain");
  });
});
