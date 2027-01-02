import { setLanguage } from "@larkcode/i18n";
import type { SessionView } from "@larkcode/rpc";
import { DEFAULT_SETUP_MODELS } from "@larkcode/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { fakeSession, harnessView, result, SETTINGS, sessionView, userError } from "./test-fixtures.js";

afterEach(() => {
  cleanup();
  setLanguage("en");
});

async function openApp(view: SessionView, overrides: Parameters<typeof fakeSession>[0] = {}) {
  const session = fakeSession({ "app.chooseProject": vi.fn(async () => view), ...overrides });
  render(<App client={session.client} />);
  fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
  await screen.findByRole("button", { name: "Approve" });
  return session;
}

/** The fields of one role's model. */
function modelRow(dialog: HTMLElement, role: string): HTMLElement {
  return within(dialog).getByRole("region", { name: `${role} model` });
}

/** Presses the mouse and lets it go on the dimmed page around `dialog`. */
function clickOutside(dialog: HTMLElement): void {
  const backdrop = dialog.parentElement;
  if (!backdrop) throw new Error("expected a backdrop");
  fireEvent.mouseDown(backdrop);
  fireEvent.click(backdrop);
}

async function openSettings(): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: "Settings…" }));
  return screen.findByRole("dialog", { name: "Settings" });
}

describe("the Settings dialog", () => {
  it("saves a conversation language for the project, and keeps it when something else is saved", async () => {
    const saveSettings = vi.fn(async () => result(sessionView()));
    const view = sessionView(harnessView({ settings: { ...SETTINGS, language: "ja" } }));
    await openApp(view, { "session.saveSettings": saveSettings, "session.getView": vi.fn(async () => view) });
    const dialog = await openSettings();
    const language = within(dialog).getByLabelText("Conversation in this project");
    expect(language).toHaveProperty("value", "ja");

    fireEvent.change(within(dialog).getByLabelText("Pass mark (%)"), { target: { value: "90" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({ settings: expect.objectContaining({ language: "ja" }) }),
    );
  });

  it("changes LarkCode's own language at once, and stays open", async () => {
    const session = await openApp(sessionView());
    const dialog = await openSettings();
    const language = within(dialog).getByLabelText("LarkCode's menus and messages");
    await waitFor(() => expect(language).toHaveProperty("disabled", false));
    expect(language).toHaveProperty("value", "");

    fireEvent.change(language, { target: { value: "ja" } });
    await waitFor(() => expect(language).toHaveProperty("value", "ja"));
    // What the main process sends every window.
    act(() => session.server.notify("app.languageChanged", { setting: "ja", language: "ja" }));

    expect(await screen.findByRole("dialog", { name: "設定" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "承認" })).toBeTruthy();
  });

  it("shows the project's settings", async () => {
    await openApp(sessionView());
    const dialog = await openSettings();

    expect(within(dialog).getByRole("radio", { name: /Teach/ })).toHaveProperty("checked", true);
    expect(within(dialog).getByLabelText("Quiz after each chunk")).toHaveProperty("value", "gated");
    expect(within(dialog).getByLabelText("Pass mark (%)")).toHaveProperty("value", "80");
    expect(within(dialog).getByLabelText("Manual tests after each chunk")).toHaveProperty("value", "off");
    expect(within(dialog).getByLabelText("At most")).toHaveProperty("value", "50");
    expect(within(modelRow(dialog, "planner")).getByLabelText("Provider")).toHaveProperty("value", "anthropic");
    expect(within(modelRow(dialog, "planner")).getByLabelText("Model name")).toHaveProperty(
      "value",
      "claude-sonnet-4-5",
    );
    expect(within(modelRow(dialog, "chunker")).getByLabelText("Provider")).toHaveProperty("value", "");
    expect(within(modelRow(dialog, "chunker")).getByLabelText("Model name")).toHaveProperty("disabled", true);
  });

  it("saves which commands the chat runs without asking, only when it changed", async () => {
    const { handlers } = await openApp(sessionView(), {
      "session.saveSettings": vi.fn(async () => result(sessionView())),
    });
    const dialog = await openSettings();
    const ask = within(dialog).getByRole("radio", { name: /^Ask/ });
    await waitFor(() => expect(ask).toHaveProperty("checked", true));

    fireEvent.click(within(dialog).getByRole("radio", { name: /only read/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    expect(handlers["app.setCommandApproval"]).toHaveBeenCalledExactlyOnceWith({ approval: "read-only" });
  });

  it("shows the tokens each role has used, with the share the prompt cache served", async () => {
    await openApp(sessionView(), {
      "session.tokenUsage": vi.fn(async () => ({
        total: { calls: 3, inputTokens: 40_000, cacheReadTokens: 30_000, outputTokens: 6000 },
        byRole: [
          { role: "chunker" as const, calls: 2, inputTokens: 39_000, cacheReadTokens: 30_000, outputTokens: 5000 },
          { role: "explainer" as const, calls: 1, inputTokens: 1000, cacheReadTokens: 0, outputTokens: 1000 },
        ],
        since: "2026-12-18T09:00:00.000Z",
      })),
    });
    const dialog = await openSettings();

    const table = await within(dialog).findByRole("table");
    const rows = within(table)
      .getAllByRole("row")
      .map((row) => row.textContent);
    expect(rows).toEqual(["RoleCallsInputCachedOutput", "chunker239k77%5k", "explainer11k0%1k", "Total340k75%6k"]);
  });

  it("says when no model calls are logged yet", async () => {
    await openApp(sessionView());
    const dialog = await openSettings();

    expect(await within(dialog).findByText("No model calls yet in this project.")).toBeTruthy();
  });

  it("opens on the settings as they are on disk now", async () => {
    const edited = sessionView(harnessView({ settings: { ...SETTINGS, depth: "brief" } }));
    await openApp(sessionView(), { "session.getView": vi.fn(async () => edited) });
    const dialog = await openSettings();
    expect(within(dialog).getByRole("radio", { name: /Brief/ })).toHaveProperty("checked", true);
  });

  it("saves the changed settings and closes", async () => {
    const save = vi.fn(async () => result(sessionView(), ["Saved the settings."]));
    await openApp(sessionView(), { "session.saveSettings": save });
    const dialog = await openSettings();

    fireEvent.click(within(dialog).getByRole("radio", { name: /Brief/ }));
    fireEvent.change(within(dialog).getByLabelText("Quiz after each chunk"), { target: { value: "off" } });
    fireEvent.change(within(dialog).getByLabelText("Manual tests after each chunk"), { target: { value: "gated" } });
    fireEvent.change(within(dialog).getByLabelText("At most"), { target: { value: "60" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        base: SETTINGS,
        settings: {
          ...SETTINGS,
          depth: "brief",
          quiz: { ...SETTINGS.quiz, mode: "off" },
          manualTests: { mode: "gated" },
          budget: { ...SETTINGS.budget, targetMax: 60 },
        },
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    expect(await screen.findByText("Saved the settings.")).toBeTruthy();
  });

  it("asks for each provider's models once, for the endpoint as typed", async () => {
    const listModels = vi.fn(async () => ({
      models: [{ id: "claude-opus-5-6", name: "Claude Opus 5.6", contextWindow: null }],
      from: "account" as const,
      problem: null,
    }));
    await openApp(sessionView(), { "session.listModels": listModels });
    const dialog = await openSettings();
    const planner = modelRow(dialog, "planner");
    const everyRole = within(dialog).getByRole("region", { name: "every role" });

    fireEvent.click(within(planner).getByLabelText("Model name"));
    fireEvent.click(await within(planner).findByRole("option", { name: /claude-opus-5-6/ }));
    expect(within(planner).getByLabelText("Model name")).toHaveProperty("value", "claude-opus-5-6");
    fireEvent.click(within(everyRole).getByLabelText("Model for every role"));
    await within(everyRole).findByRole("option", { name: /claude-opus-5-6/ });
    expect(listModels.mock.calls).toEqual([[{ provider: "anthropic" }]]);

    fireEvent.change(within(planner).getByLabelText("Base URL"), { target: { value: "https://proxy.test/v1" } });
    fireEvent.click(within(planner).getByLabelText("Model name"));
    await waitFor(() =>
      expect(listModels).toHaveBeenLastCalledWith({ provider: "anthropic", baseUrl: "https://proxy.test/v1" }),
    );
  });

  it("copies one role's model to every role", async () => {
    const save = vi.fn(async () => result(sessionView()));
    await openApp(sessionView(), { "session.saveSettings": save });
    const dialog = await openSettings();

    fireEvent.click(within(modelRow(dialog, "planner")).getByRole("button", { name: "Use this model for every role" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    const model = { provider: "anthropic", model: "claude-sonnet-4-5" };
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        base: SETTINGS,
        settings: {
          ...SETTINGS,
          models: { planner: model, chunker: model, explainer: model, reconciler: model, quizmaster: model },
        },
      }),
    );
  });

  it("fills in a mode's preset when it is chosen, and saves the mode", async () => {
    const save = vi.fn(async () => result(sessionView()));
    await openApp(sessionView(), { "session.saveSettings": save });
    const dialog = await openSettings();

    fireEvent.change(within(dialog).getByLabelText("Preset"), { target: { value: "pro" } });

    expect(within(dialog).getByRole("radio", { name: /Brief/ })).toHaveProperty("checked", true);
    expect(within(dialog).getByLabelText("Quiz after each chunk")).toHaveProperty("value", "off");
    expect(within(dialog).getByLabelText("Aim for at least")).toHaveProperty("value", "150");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        base: SETTINGS,
        settings: {
          ...SETTINGS,
          mode: "pro",
          depth: "brief",
          quiz: { ...SETTINGS.quiz, mode: "off" },
          budget: { targetMin: 150, targetMax: 200, boilerplateMax: 300 },
        },
      }),
    );
  });

  it("edits the check commands", async () => {
    const save = vi.fn(async () => result(sessionView()));
    const view = sessionView(harnessView({ settings: { ...SETTINGS, checks: { test: ["npm", "test"] } } }));
    await openApp(view, { "session.saveSettings": save, "session.getView": vi.fn(async () => view) });
    const dialog = await openSettings();

    expect(within(dialog).getByLabelText("Test command")).toHaveProperty("value", "npm test");
    fireEvent.change(within(dialog).getByLabelText("Build command"), { target: { value: 'npm run "build all"' } });
    fireEvent.change(within(dialog).getByLabelText("Test command"), { target: { value: "" } });
    fireEvent.change(within(dialog).getByLabelText("Time limit per command (seconds)"), { target: { value: "120" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        base: { ...SETTINGS, checks: { test: ["npm", "test"] } },
        settings: { ...SETTINGS, checks: { build: ["npm", "run", "build all"], timeoutMs: 120_000 } },
      }),
    );
  });

  it("turns the built-in skills off", async () => {
    const save = vi.fn(async () => result(sessionView()));
    await openApp(sessionView(), { "session.saveSettings": save });
    const dialog = await openSettings();
    const checkbox = within(dialog).getByRole("checkbox", { name: /Use LarkCode's built-in skills/ });

    expect(checkbox).toHaveProperty("checked", true);
    fireEvent.click(checkbox);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({ base: SETTINGS, settings: { ...SETTINGS, skills: { builtin: false } } }),
    );
  });

  it("sets a role's thinking effort, and turns the loop and the logic review off", async () => {
    const save = vi.fn(async () => result(sessionView()));
    await openApp(sessionView(), { "session.saveSettings": save });
    const dialog = await openSettings();
    const planner = within(dialog).getByRole("region", { name: "planner model" });

    fireEvent.change(within(planner).getByLabelText("Thinking effort"), { target: { value: "high" } });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Let models that can work step by step/ }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Review each chunk's logic/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0]).toMatchObject([
      { settings: { chunks: { loop: false, review: false }, models: { planner: { effort: "high" } } } },
    ]);
  });

  it("turns the design review off, and sets the preview page", async () => {
    const save = vi.fn(async () => result(sessionView()));
    await openApp(sessionView(), { "session.saveSettings": save });
    const dialog = await openSettings();
    const checkbox = within(dialog).getByRole("checkbox", { name: /Screenshot and review UI chunks/ });

    expect(checkbox).toHaveProperty("checked", true);
    fireEvent.click(checkbox);
    fireEvent.change(within(dialog).getByLabelText("Preview page"), { target: { value: "index.html" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        base: SETTINGS,
        settings: { ...SETTINGS, checks: { preview: { url: "index.html" } }, design: { review: false } },
      }),
    );
  });

  it("puts every role on a provider's default model, and fills in a default when a role's provider changes", async () => {
    const save = vi.fn(async () => result(sessionView()));
    await openApp(sessionView(), { "session.saveSettings": save });
    const dialog = await openSettings();

    const everyRole = within(dialog).getByRole("region", { name: "every role" });
    fireEvent.change(within(everyRole).getByLabelText("Provider for every role"), { target: { value: "openai" } });
    expect(within(everyRole).getByLabelText("Model for every role").getAttribute("placeholder")).toBe(
      DEFAULT_SETUP_MODELS.openai,
    );
    fireEvent.click(within(everyRole).getByRole("button", { name: "Use for every role" }));
    expect(within(modelRow(dialog, "quizmaster")).getByLabelText("Model name")).toHaveProperty(
      "value",
      DEFAULT_SETUP_MODELS.openai,
    );

    fireEvent.change(within(modelRow(dialog, "planner")).getByLabelText("Provider"), { target: { value: "google" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    const openai = { provider: "openai", model: DEFAULT_SETUP_MODELS.openai };
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        base: SETTINGS,
        settings: {
          ...SETTINGS,
          models: {
            planner: { provider: "google", model: DEFAULT_SETUP_MODELS.google },
            chunker: openai,
            explainer: openai,
            reconciler: openai,
            quizmaster: openai,
          },
        },
      }),
    );
  });

  it("asks for the region only for providers with a China endpoint, and fills in that endpoint", async () => {
    await openApp(sessionView());
    const dialog = await openSettings();
    const everyRole = within(dialog).getByRole("region", { name: "every role" });
    expect(within(everyRole).queryByLabelText("Region")).toBeNull();

    fireEvent.change(within(everyRole).getByLabelText("Provider for every role"), { target: { value: "deepseek" } });
    expect(within(everyRole).queryByLabelText("Region")).toBeNull();

    fireEvent.change(within(everyRole).getByLabelText("Provider for every role"), { target: { value: "minimax" } });
    fireEvent.change(within(everyRole).getByLabelText("Region"), { target: { value: "china" } });
    fireEvent.click(within(everyRole).getByRole("button", { name: "Use for every role" }));

    const chunker = within(modelRow(dialog, "chunker"));
    expect(chunker.getByLabelText("Model name")).toHaveProperty("value", DEFAULT_SETUP_MODELS.minimax);
    expect(chunker.getByLabelText("Base URL")).toHaveProperty("value", "https://api.minimax.cn/v1");
  });

  it("shows a provider's global endpoint as what an empty base URL means", async () => {
    await openApp(sessionView());
    const dialog = await openSettings();
    const planner = within(modelRow(dialog, "planner"));

    fireEvent.change(planner.getByLabelText("Provider"), { target: { value: "kimi" } });

    expect(planner.getByLabelText("Base URL").getAttribute("placeholder")).toBe(
      "optional (default https://api.moonshot.ai/v1)",
    );
  });

  it("tests the saved models and lists the results, once unsaved model changes are saved", async () => {
    const checkModels = vi.fn(async () => [
      { model: "anthropic:claude-sonnet-4-5", roles: ["planner" as const], passed: true, details: ["Valid output."] },
      { model: "openai:gpt-5.5", roles: ["chunker" as const], passed: false, details: ["OPENAI_API_KEY isn't set."] },
    ]);
    await openApp(sessionView(), { "session.checkModels": checkModels });
    const dialog = await openSettings();
    const button = within(dialog).getByRole("button", { name: "Test saved models" });

    fireEvent.change(within(modelRow(dialog, "planner")).getByLabelText("Model name"), { target: { value: "other" } });
    expect(button).toHaveProperty("disabled", true);
    expect(within(dialog).getByText("Save first to test the models as changed.")).toBeTruthy();
    fireEvent.change(within(modelRow(dialog, "planner")).getByLabelText("Model name"), {
      target: { value: "claude-sonnet-4-5" },
    });
    fireEvent.click(button);

    expect(await within(dialog).findByText("Passed: anthropic:claude-sonnet-4-5")).toBeTruthy();
    expect(within(dialog).getByText("Failed: openai:gpt-5.5")).toBeTruthy();
    expect(within(dialog).getByText("OPENAI_API_KEY isn't set.")).toBeTruthy();
    expect(checkModels).toHaveBeenCalledTimes(1);
  });

  it("shows why the model test couldn't run inside the dialog", async () => {
    const checkModels = vi.fn(async () =>
      userError("No models are set yet. Choose one for each role, save, then test them."),
    );
    await openApp(sessionView(), { "session.checkModels": checkModels });
    const dialog = await openSettings();

    fireEvent.click(within(dialog).getByRole("button", { name: "Test saved models" }));

    expect(await within(dialog).findByText(/No models are set yet/)).toBeTruthy();
  });

  it("marks invalid fields and doesn't save", async () => {
    const save = vi.fn(async () => result(sessionView()));
    await openApp(sessionView(), { "session.saveSettings": save });
    const dialog = await openSettings();

    fireEvent.change(within(modelRow(dialog, "chunker")).getByLabelText("Provider"), {
      target: { value: "openai-compatible" },
    });
    fireEvent.change(within(dialog).getByLabelText("Aim for at least"), { target: { value: "abc" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(await within(dialog).findByRole("alert")).toHaveProperty("textContent", "Fix the 3 marked fields to save.");
    const minimum = within(dialog).getByLabelText("Aim for at least");
    expect(minimum.getAttribute("aria-invalid")).toBe("true");
    expect(within(dialog).getByText("Enter a whole number above 0.")).toBeTruthy();
    expect(within(dialog).getByText("An OpenAI-compatible server needs its base URL.")).toBeTruthy();
    expect(within(dialog).getByText("Enter the model's name, or set the provider to Not set.")).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
  });

  it("stays open with the user's changes when saving fails", async () => {
    const save = vi.fn(async () => userError("The disk is full."));
    await openApp(sessionView(), { "session.saveSettings": save });
    const dialog = await openSettings();

    fireEvent.change(within(dialog).getByLabelText("Pass mark (%)"), { target: { value: "70" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    const alert = await within(dialog).findByText("The disk is full.");
    expect(alert.closest(".dialog-footer")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    expect(within(dialog).getByLabelText("Pass mark (%)")).toHaveProperty("value", "70");
  });

  it("closes on Cancel or Escape without saving", async () => {
    const { handlers } = await openApp(sessionView());
    fireEvent.click(within(await openSettings()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();

    const dialog = await openSettings();
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    expect(handlers["session.saveSettings"]).not.toHaveBeenCalled();
  });

  it("saves a changed model name while another step runs, without disturbing that step", async () => {
    const save = vi.fn(async () => result(sessionView(), ["Saved the settings."]));
    // Approving never finishes, as when a long plan is being written.
    await openApp(sessionView(), {
      "session.approve": vi.fn(() => new Promise<never>(() => {})),
      "session.saveSettings": save,
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    const dialog = await openSettings();
    expect(within(dialog).getByText(/LarkCode is still working \(.+\)\. You can save now/)).toBeTruthy();

    fireEvent.change(within(modelRow(dialog, "planner")).getByLabelText("Model name"), {
      target: { value: "claude-sonnet-5-6" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    const planner = { provider: "anthropic", model: "claude-sonnet-5-6" };
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({ base: SETTINGS, settings: { ...SETTINGS, models: { planner } } }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    // The step is still the action in progress.
    expect(within(await openSettings()).getByText(/LarkCode is still working/)).toBeTruthy();
  });

  it("goes to the field that stops a save, unfolding More options around it", async () => {
    await openApp(sessionView());
    const dialog = await openSettings();
    const planner = within(modelRow(dialog, "planner"));
    const field = planner.getByLabelText("API key variable");
    expect(field.closest("details")?.open).toBe(false);

    fireEvent.change(field, { target: { value: "MY-KEY" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.closest("details")?.open).toBe(true);
    expect(within(dialog).getByRole("alert").textContent).toBe("Not saved. Must be an environment variable name.");
  });

  it("closes on a click outside while nothing was edited", async () => {
    await openApp(sessionView());
    const dialog = await openSettings();

    // Selecting text in the dialog and letting go outside isn't a click outside.
    fireEvent.mouseDown(within(dialog).getByLabelText("Pass mark (%)"));
    fireEvent.click(dialog.parentElement as HTMLElement);
    fireEvent.click(within(dialog).getByRole("heading", { name: "Settings" }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();

    clickOutside(dialog);
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  });

  it("stays open on a click outside once something was edited, until the edit is undone", async () => {
    await openApp(sessionView());
    const dialog = await openSettings();
    const name = within(modelRow(dialog, "planner")).getByLabelText("Model name");
    const everyRole = within(dialog).getByLabelText("Model for every role");

    fireEvent.change(name, { target: { value: "claude-sonnet-5-6" } });
    clickOutside(dialog);
    expect(name).toHaveProperty("value", "claude-sonnet-5-6");

    fireEvent.change(name, { target: { value: "claude-sonnet-4-5" } });
    fireEvent.change(everyRole, { target: { value: "claude-sonnet-5-6" } });
    clickOutside(dialog);
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();

    fireEvent.change(everyRole, { target: { value: "" } });
    clickOutside(dialog);
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  });

  it("closes when the window switches to another project, so it never saves to the wrong one", async () => {
    const other = { ...sessionView(), projectRoot: "/work/other", projectName: "other" };
    const { server, handlers } = await openApp(sessionView());
    await openSettings();
    vi.mocked(handlers["app.chooseProject"]).mockResolvedValue(other);

    server.notify("app.menuCommand", { command: "openProjectHere" });

    await screen.findByRole("heading", { name: "other" });
    expect(handlers["app.chooseProject"]).toHaveBeenCalledWith({ inThisWindow: true });
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  });

  it("stays open on its project when Open Project opens another one in a new window", async () => {
    const { server, handlers } = await openApp(sessionView());
    await openSettings();
    vi.mocked(handlers["app.chooseProject"]).mockResolvedValue(null);

    server.notify("app.menuCommand", { command: "openProject" });

    await waitFor(() => expect(handlers["app.chooseProject"]).toHaveBeenCalled());
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
  });

  it("opens from the menu in a set-up project, and explains why not elsewhere", async () => {
    const { server } = await openApp(sessionView(harnessView()));
    server.notify("app.menuCommand", { command: "settings" });
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeTruthy();
    cleanup();

    const fresh = fakeSession();
    render(<App client={fresh.client} />);
    fresh.server.notify("app.menuCommand", { command: "settings" });
    expect(await screen.findByText("Open a project that has LarkCode set up to change its settings.")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  });
});
