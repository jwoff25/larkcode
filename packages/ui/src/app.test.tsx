import type { ActionResult, MethodHandlers, SessionView } from "@larkcode/rpc";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { chatTurn, fakeSession, harnessView, planChunk, result, sessionView, userError } from "./test-fixtures.js";

// Interactions use fireEvent: @testing-library/user-event had a burst of releases after a long pause (late 2026) and
// is held back until those are reviewed.

/** Renders the app with a project already open at `view`. */
async function openApp(view: SessionView, overrides: Partial<MethodHandlers> = {}) {
  const session = fakeSession({
    "app.listRecentProjects": vi.fn(async () => [
      { path: view.projectRoot, name: view.projectName, openedAt: "2026-11-29T10:00:00.000Z" },
    ]),
    "app.openProject": vi.fn(async () => view),
    ...overrides,
  });
  render(<App client={session.client} />);
  fireEvent.click(await screen.findByRole("button", { name: /demo/ }));
  return session;
}

describe("the start screen", () => {
  it("opens a recent project, then sets LarkCode up in it with the chosen mode", async () => {
    const notSetUp = sessionView(null);
    const init = vi.fn(async () => result(sessionView(harnessView({ phase: "SPEC", presented: null })), ["Set up."]));
    const { handlers } = await openApp(notSetUp, { "session.init": init });

    expect(await screen.findByText(/isn't set up in this folder yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Pro:/ }));
    fireEvent.click(screen.getByRole("button", { name: "Set up LarkCode here" }));

    expect(await screen.findByText("What should we build in demo?")).toBeTruthy();
    expect(init).toHaveBeenCalledWith({ mode: "pro", provider: "anthropic" });
    expect(handlers["app.openProject"]).toHaveBeenCalledWith({ path: "/work/demo" });
  });

  it("picks the first provider with a key, and sets up with the one the user chooses", async () => {
    const keys = {
      canSave: true,
      keys: [
        { name: "ANTHROPIC_API_KEY", saved: false, inEnvironment: false, inKeysFile: false },
        { name: "GOOGLE_GENERATIVE_AI_API_KEY", saved: false, inEnvironment: false, inKeysFile: true },
      ],
    };
    const init = vi.fn(async () => result(sessionView(harnessView({ phase: "SPEC", presented: null }))));
    await openApp(sessionView(null), { "session.init": init, "app.listApiKeys": vi.fn(async () => keys) });

    const google = await screen.findByRole("radio", { name: /Google \(Gemini\).*\(key found\)/ });
    await waitFor(() => expect((google as HTMLInputElement).checked).toBe(true));
    expect(screen.queryByRole("note")).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /Ollama/ }));
    fireEvent.click(screen.getByRole("button", { name: "Set up LarkCode here" }));
    await waitFor(() => expect(init).toHaveBeenCalledWith({ mode: "learn", provider: "ollama" }));
  });

  it("offers the mainland-China platform for providers that have one, and sets up with it", async () => {
    const init = vi.fn(async () => result(sessionView(harnessView({ phase: "SPEC", presented: null }))));
    await openApp(sessionView(null), { "session.init": init });

    fireEvent.click(await screen.findByRole("radio", { name: /^DeepSeek/ }));
    expect(screen.queryByRole("checkbox", { name: /mainland-China/ })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /^Qwen/ }));
    expect(screen.getByRole("note").textContent).toMatch(/Add your DASHSCOPE_API_KEY/);
    fireEvent.click(
      screen.getByRole("checkbox", { name: /My Qwen \(Alibaba Cloud\) account is on the mainland-China/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Set up LarkCode here" }));

    await waitFor(() => expect(init).toHaveBeenCalledWith({ mode: "learn", provider: "qwen", region: "china" }));
  });

  it("asks for a missing key, and notices it once saved in the API keys dialog", async () => {
    const none = { name: "ANTHROPIC_API_KEY", saved: false, inEnvironment: false, inKeysFile: false };
    const listApiKeys = vi.fn(async () => ({ canSave: true, keys: [none] }));
    await openApp(sessionView(null), { "app.listApiKeys": listApiKeys });

    const note = await screen.findByRole("note");
    expect(note.textContent).toMatch(/Add your ANTHROPIC_API_KEY before you ask for an HLD/);

    listApiKeys.mockResolvedValue({ canSave: true, keys: [{ ...none, saved: true }] });
    fireEvent.click(within(note).getByRole("button", { name: "API keys…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("note")).toBeNull());
  });

  it("shows the project the window was opened with, without the start screen", async () => {
    const { client, handlers } = fakeSession({ "app.currentProject": vi.fn(async () => sessionView()) });
    render(<App client={client} />);

    expect(await screen.findByRole("button", { name: "Approve" })).toBeTruthy();
    expect(handlers["app.openProject"]).not.toHaveBeenCalled();
  });

  it("opens a folder from the picker", async () => {
    const choose = vi.fn(async () => sessionView());
    const { client } = fakeSession({ "app.chooseProject": choose });
    render(<App client={client} />);

    fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));

    expect(await screen.findByRole("button", { name: "Approve" })).toBeTruthy();
  });
});

describe("the workspace", () => {
  it("approves the chunk and shows what happened in the chat", async () => {
    const turn = chatTurn({
      trigger: { type: "action", label: "Approve chunk 001" },
      route: undefined,
      reasoning: "",
      steps: [],
      reply: ["Approved chunk 001."],
    });
    const after = sessionView(harnessView({ chunkId: "002", chat: [turn] }));
    const approve = vi.fn(async () => result(after, ["Approved chunk 001."]));
    await openApp(sessionView(), { "session.approve": approve });

    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));

    expect(await screen.findByText("Approved chunk 001.")).toBeTruthy();
    expect(approve).toHaveBeenCalledWith({});
  });

  it("moves on from an approved chunk with Next chunk, and warns what changing it would undo", async () => {
    const approved = harnessView({
      plan: { chunks: [planChunk("001", "approved"), planChunk("002")] },
      keptChunks: [{ chunkId: "002", isApproved: true }],
    });
    const approve = vi.fn(async () => result(sessionView()));
    const changed = vi.fn(async () => false);
    await openApp(sessionView(approved), { "session.approve": approve, "session.changedSinceApproval": changed });

    expect(await screen.findByText(/You approved this chunk already/)).toBeTruthy();
    expect(screen.getByText(/undoes the approval of the approved chunk after it/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next chunk" }));

    await waitFor(() => expect(approve).toHaveBeenCalledWith({}));
    expect(changed).toHaveBeenCalled();
  });

  it("asks before moving on from an approved chunk the user changed, which undoes the later approvals", async () => {
    const approved = harnessView({
      plan: { chunks: [planChunk("001", "approved"), planChunk("002"), planChunk("003")] },
      keptChunks: [
        { chunkId: "002", isApproved: true },
        { chunkId: "003", isApproved: true },
      ],
    });
    const approve = vi.fn(async () => result(sessionView()));
    await openApp(sessionView(approved), {
      "session.approve": approve,
      "session.changedSinceApproval": vi.fn(async () => true),
    });

    fireEvent.click(await screen.findByRole("button", { name: "Next chunk" }));
    const warning = await screen.findByText(/You changed this chunk since you approved it/);
    expect(warning.textContent).toMatch(/the 2 approved chunks after it/);
    expect(approve).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Never mind" }));
    expect(screen.queryByText(/You changed this chunk since you approved it/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Next chunk" }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep my change and redo later chunks" }));
    await waitFor(() => expect(approve).toHaveBeenCalledWith({}));
  });

  it("asks why before rejecting, and passes the discard choice", async () => {
    const reject = vi.fn(async () => result(sessionView()));
    await openApp(sessionView(), { "session.reject": reject });

    fireEvent.click(await screen.findByRole("checkbox", { name: /Discard my edits/ }));
    fireEvent.click(screen.getByRole("button", { name: "Reject…" }));
    fireEvent.change(screen.getByRole("textbox", { name: /Why reject it/ }), { target: { value: "too clever" } });
    fireEvent.click(screen.getByRole("button", { name: "Reject chunk" }));

    await waitFor(() => expect(reject).toHaveBeenCalledWith({ reason: "too clever", discardEdits: true }));
  });

  it("shows a user error and re-reads the session", async () => {
    const { handlers } = await openApp(sessionView(), {
      "session.back": vi.fn(async () => userError("Undoing chunk 001 would lose your changes to src/sum.js.")),
    });

    fireEvent.click(await screen.findByRole("button", { name: "Back" }));

    expect(await screen.findByText("Undoing chunk 001 would lose your changes to src/sum.js.")).toBeTruthy();
    expect(handlers["session.getView"]).toHaveBeenCalled();
  });

  it("shows progress while an action runs and offers Cancel", async () => {
    let finish: () => void = () => {};
    const next = vi.fn(
      () =>
        new Promise<ReturnType<typeof result>>((resolve) => {
          finish = () => resolve(result(sessionView()));
        }),
    );
    const view = sessionView(harnessView({ phase: "GENERATE_CHUNK", presented: null }));
    const { server, handlers } = await openApp(view, { "session.next": next });

    fireEvent.click(await screen.findByRole("button", { name: "Show next chunk" }));
    server.notify("session.progress", { message: "Explaining it..." });

    const live = await screen.findByRole("article", { name: "Preparing the next chunk" });
    expect(await within(live).findByText("Explaining it...")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(handlers["session.cancel"]).toHaveBeenCalled());
    finish();
    expect(await screen.findByRole("button", { name: "Approve" })).toBeTruthy();
  });

  it("asks the planner's question and sends the answer", async () => {
    const view = sessionView(harnessView({ phase: "SPEC", presented: null, request: null }));
    const { server, handlers } = await openApp(view, {
      "session.chat": vi.fn(() => new Promise<ActionResult>(() => {})),
    });

    fireEvent.change(await screen.findByRole("textbox", { name: "Message LarkCode" }), {
      target: { value: "sum numbers" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    server.notify("session.question", { questionId: "q1", question: "Which language?", suggestions: [] });
    expect(await screen.findByText("Which language?")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), { target: { value: "JavaScript" } });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));

    await waitFor(() =>
      expect(handlers["session.answerQuestion"]).toHaveBeenCalledWith({ questionId: "q1", answer: "JavaScript" }),
    );
    expect(handlers["session.chat"]).toHaveBeenCalledWith({ message: "sum numbers", mode: "code" });
    expect(screen.queryByText("Which language?")).toBeNull();
  });

  it("offers the planner's suggested answers as numbered choices", async () => {
    const view = sessionView(harnessView({ phase: "SPEC", presented: null, request: null }));
    const { server, handlers } = await openApp(view, {
      "session.chat": vi.fn(() => new Promise<ActionResult>(() => {})),
    });
    const ask = (questionId: string) =>
      server.notify("session.question", {
        questionId,
        question: "Which stack?",
        suggestions: ["React + Node", "Vue + Python", "Svelte + Go"],
      });

    fireEvent.change(await screen.findByRole("textbox", { name: "Message LarkCode" }), {
      target: { value: "a todo app" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    ask("q1");
    const card = await screen.findByRole("region", { name: "The planner has a question" });
    expect(
      within(card)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["1React + Node", "2Vue + Python", "3Svelte + Go", "Other (type your own)", "Let the planner decide"]);
    fireEvent.click(within(card).getByRole("button", { name: "Vue + Python" }));
    await waitFor(() =>
      expect(handlers["session.answerQuestion"]).toHaveBeenCalledWith({ questionId: "q1", answer: "Vue + Python" }),
    );
    expect(screen.queryByText("Which stack?")).toBeNull();

    // "Other" moves to the chat box for an answer of the user's own.
    ask("q2");
    fireEvent.click(await screen.findByRole("button", { name: "Other (type your own)" }));
    const answerBox = screen.getByRole("textbox", { name: "Your answer" });
    expect(document.activeElement).toBe(answerBox);
    fireEvent.change(answerBox, { target: { value: "Solid" } });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    await waitFor(() =>
      expect(handlers["session.answerQuestion"]).toHaveBeenCalledWith({ questionId: "q2", answer: "Solid" }),
    );

    ask("q3");
    fireEvent.click(await screen.findByRole("button", { name: "Let the planner decide" }));
    await waitFor(() =>
      expect(handlers["session.answerQuestion"]).toHaveBeenCalledWith({ questionId: "q3", answer: "" }),
    );
  });

  it("carries out menu commands the phase allows", async () => {
    const { server, handlers } = await openApp(sessionView());
    await screen.findByRole("button", { name: "Approve" });

    server.notify("app.menuCommand", { command: "approve" });
    server.notify("app.menuCommand", { command: "next" });

    await waitFor(() => expect(handlers["session.approve"]).toHaveBeenCalledTimes(1));
    expect(handlers["session.next"]).not.toHaveBeenCalled();
  });

  it("opens the reject form from the menu", async () => {
    const { server } = await openApp(sessionView());
    await screen.findByRole("button", { name: "Approve" });

    server.notify("app.menuCommand", { command: "reject" });

    expect(await screen.findByRole("textbox", { name: /Why reject it/ })).toBeTruthy();
  });

  it("opens another project from the menu while a step runs, leaving the step running", async () => {
    let finish: (value: ActionResult) => void = () => {};
    const approve = vi.fn(() => new Promise<ActionResult>((resolve) => (finish = resolve)));
    // The host opens it in another window, so this window keeps its project.
    const choose = vi.fn(async () => null);
    const { server } = await openApp(sessionView(), { "session.approve": approve, "app.chooseProject": choose });
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(approve).toHaveBeenCalled());

    server.notify("app.menuCommand", { command: "openProject" });
    await waitFor(() => expect(choose).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();

    const turn = chatTurn({ trigger: { type: "action", label: "Approve" }, reply: ["Approved chunk 001."] });
    finish(result(sessionView(harnessView({ chat: [turn] })), ["Approved chunk 001."]));
    expect(await screen.findByText("Approved chunk 001.")).toBeTruthy();
  });

  it("switches project in this window from the menu, but not while a step runs, since that would cancel it", async () => {
    let finish: (value: ActionResult) => void = () => {};
    const approve = vi.fn(() => new Promise<ActionResult>((resolve) => (finish = resolve)));
    const other = { ...sessionView(), projectRoot: "/work/other", projectName: "other" };
    const choose = vi.fn(async () => other);
    const { server } = await openApp(sessionView(), { "session.approve": approve, "app.chooseProject": choose });
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(approve).toHaveBeenCalled());

    server.notify("app.menuCommand", { command: "openProjectHere" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(choose).not.toHaveBeenCalled();

    finish(result(sessionView()));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
    server.notify("app.menuCommand", { command: "openProjectHere" });
    expect(await screen.findByRole("heading", { name: "other" })).toBeTruthy();
    expect(choose).toHaveBeenCalledWith({ inThisWindow: true });
  });

  it("shows why another project didn't open, and keeps this one", async () => {
    const choose = vi.fn(async () => userError("/work/gone doesn't exist. Choose another folder."));
    const { server } = await openApp(sessionView(), { "app.chooseProject": choose });
    expect(await screen.findByRole("button", { name: "Approve" })).toBeTruthy();

    server.notify("app.menuCommand", { command: "openProject" });

    expect(await screen.findByText(/doesn't exist/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
  });
});
