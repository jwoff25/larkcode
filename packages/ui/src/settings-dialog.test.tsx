import type { SessionView } from "@stepwise/rpc";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { fakeSession, harnessView, result, SETTINGS, sessionView, userError } from "./test-fixtures.js";

afterEach(() => cleanup());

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

async function openSettings(): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: "Settings…" }));
  return screen.findByRole("dialog", { name: "Settings" });
}

describe("the Settings dialog", () => {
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

  it("copies one role's model to every role", async () => {
    const save = vi.fn(async () => result(sessionView()));
    await openApp(sessionView(), { "session.saveSettings": save });
    const dialog = await openSettings();

    fireEvent.click(within(modelRow(dialog, "planner")).getByRole("button", { name: "Use this model for every role" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    const model = { provider: "anthropic", model: "claude-sonnet-4-5" };
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        settings: {
          ...SETTINGS,
          models: { planner: model, chunker: model, explainer: model, reconciler: model, quizmaster: model },
        },
      }),
    );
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

    expect(await within(dialog).findByRole("alert")).toHaveProperty("textContent", "Fix the 3 fields marked to save.");
    const minimum = within(dialog).getByLabelText("Aim for at least");
    expect(minimum.getAttribute("aria-invalid")).toBe("true");
    expect(within(dialog).getByText("Enter a whole number above 0.")).toBeTruthy();
    expect(within(dialog).getByText("An OpenAI-compatible server needs its base URL.")).toBeTruthy();
    expect(within(dialog).getByText("Enter the model's name, or set the provider to Not set.")).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
  });

  it("stays open with the user's changes when saving fails", async () => {
    const save = vi.fn(async () => userError("LarkCode is still working on the last step."));
    await openApp(sessionView(), { "session.saveSettings": save });
    const dialog = await openSettings();

    fireEvent.change(within(dialog).getByLabelText("Pass mark (%)"), { target: { value: "70" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(await screen.findByText("LarkCode is still working on the last step.")).toBeTruthy();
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

  it("closes when another project is opened in the window, so it never saves to the wrong one", async () => {
    const other = { ...sessionView(), projectRoot: "/work/other", projectName: "other" };
    const { server, handlers } = await openApp(sessionView());
    await openSettings();
    vi.mocked(handlers["app.chooseProject"]).mockResolvedValue(other);

    server.notify("app.menuCommand", { command: "openProject" });

    await screen.findByRole("heading", { name: "other" });
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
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
