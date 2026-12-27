import type { MethodHandlers, SessionView } from "@larkcode/rpc";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createDockview } from "dockview-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keySource } from "./api-keys-dialog.js";
import { App } from "./app.js";
import { layoutStorageKey } from "./dock-layout.js";
import { applyPreset, currentDock } from "./layout-presets.js";
import { API_KEYS, fakeSession, harnessView, result, sessionView, userError } from "./test-fixtures.js";

afterEach(() => localStorage.clear());

/** The Minimal preset's arrangement, as the dock serialises it. */
function proArrangement(): Record<string, unknown> {
  const element = document.createElement("div");
  const api = createDockview(element, {
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
  });
  applyPreset(api, "pro");
  const dock = currentDock(api);
  api.dispose();
  return dock;
}

async function openApp(view: SessionView, overrides: Partial<MethodHandlers> = {}) {
  const session = fakeSession({ "app.chooseProject": vi.fn(async () => view), ...overrides });
  render(<App client={session.client} />);
  fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
  await screen.findByRole("button", { name: "Approve" });
  return session;
}

describe("the API keys dialog", () => {
  it("lists where each key comes from, without showing any key", async () => {
    const { client } = fakeSession();
    render(<App client={client} />);
    fireEvent.click(screen.getByRole("button", { name: "API keys…" }));

    const dialog = await screen.findByRole("dialog", { name: "API keys" });
    expect(await within(dialog).findByText("ANTHROPIC_API_KEY")).toBeTruthy();
    expect(within(dialog).getByText("From the environment")).toBeTruthy();
    expect(within(dialog).getByText("Saved in LarkCode")).toBeTruthy();
    expect(within(dialog).getByText("Not set")).toBeTruthy();
    expect(within(dialog).getAllByRole("button", { name: "Remove" })).toHaveLength(1);
  });

  it("saves a pasted key, clears the field and can remove a saved one", async () => {
    const save = vi.fn(async () => API_KEYS);
    const remove = vi.fn(async () => API_KEYS);
    const { client } = fakeSession({ "app.saveApiKey": save, "app.removeApiKey": remove });
    render(<App client={client} />);
    fireEvent.click(screen.getByRole("button", { name: "API keys…" }));

    const field = await screen.findByLabelText(/^ANTHROPIC_API_KEY/);
    fireEvent.change(field, { target: { value: "sk-ant-pasted" } });
    fireEvent.click(within(field.closest("form") as HTMLElement).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ name: "ANTHROPIC_API_KEY", value: "sk-ant-pasted" }));
    await waitFor(() => expect((field as HTMLInputElement).value).toBe(""));
    expect(field.getAttribute("type")).toBe("password");

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith({ name: "OPENAI_API_KEY" }));
  });

  it("closes on a click outside, unless a key was typed and not saved", async () => {
    const { client } = fakeSession();
    render(<App client={client} />);
    fireEvent.click(screen.getByRole("button", { name: "API keys…" }));
    const dialog = await screen.findByRole("dialog", { name: "API keys" });
    const clickOutside = () => {
      fireEvent.mouseDown(dialog.parentElement as HTMLElement);
      fireEvent.click(dialog.parentElement as HTMLElement);
    };

    for (const label of [/^ANTHROPIC_API_KEY/, "Variable name", "Key"]) {
      const field = await within(dialog).findByLabelText(label);
      fireEvent.change(field, { target: { value: "typed" } });
      clickOutside();
      expect(screen.getByRole("dialog", { name: "API keys" })).toBeTruthy();
      fireEvent.change(field, { target: { value: "" } });
    }
    clickOutside();
    expect(screen.queryByRole("dialog", { name: "API keys" })).toBeNull();
  });

  it("saves a key under another variable name and shows a refusal", async () => {
    const save = vi.fn(async () => {
      throw userError("PATH doesn't look like an API key variable.");
    });
    const { client } = fakeSession({ "app.saveApiKey": save });
    render(<App client={client} />);
    fireEvent.click(screen.getByRole("button", { name: "API keys…" }));

    fireEvent.change(await screen.findByLabelText("Variable name"), { target: { value: "PATH" } });
    fireEvent.change(screen.getByLabelText("Key"), { target: { value: "x" } });
    fireEvent.click(
      within(screen.getByRole("heading", { name: "Another variable" }).parentElement as HTMLElement).getByRole(
        "button",
        { name: "Save" },
      ),
    );

    expect(await screen.findByText("PATH doesn't look like an API key variable.")).toBeTruthy();
    expect(save).toHaveBeenCalledWith({ name: "PATH", value: "x" });
  });

  it("says when keys can't be saved, and opens from the menu", async () => {
    const session = await openApp(sessionView(), {
      "app.listApiKeys": vi.fn(async () => ({ ...API_KEYS, canSave: false })),
    });
    session.server.notify("app.menuCommand", { command: "apiKeys" });

    expect(await screen.findByText(/no keychain LarkCode can use/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.click(within(screen.getByRole("dialog", { name: "API keys" })).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog", { name: "API keys" })).toBeNull();
  });

  it("describes a saved key that also is in the environment", () => {
    expect(keySource({ name: "A_KEY", saved: true, inEnvironment: true, inKeysFile: false })).toContain(
      "used instead of the environment's",
    );
  });

  it("describes a key saved from the command line", () => {
    expect(keySource({ name: "A_KEY", saved: false, inEnvironment: false, inKeysFile: true })).toBe(
      "Saved with larkcode keys",
    );
    expect(keySource({ name: "A_KEY", saved: true, inEnvironment: false, inKeysFile: true })).toMatch(
      /used instead of the one saved with larkcode keys/,
    );
  });
});

describe("the Layout menu", () => {
  it("shows the project's preset and saves another one to the project", async () => {
    const saveLayout = vi.fn(async () => result(sessionView(harnessView({ layout: { preset: "pro" } })), ["Saved."]));
    await openApp(sessionView(), { "session.saveLayout": saveLayout });

    fireEvent.click(screen.getByRole("button", { name: "Layout" }));
    const select = screen.getByLabelText("Panel layout") as HTMLSelectElement;
    await waitFor(() => expect(select.disabled).toBe(false));
    expect(select.value).toBe("learner");
    fireEvent.change(select, { target: { value: "pro" } });

    await waitFor(() => expect(saveLayout).toHaveBeenCalledWith({ layout: { preset: "pro" } }));
    await waitFor(() => expect(select.value).toBe("pro"));
    // The new arrangement still shows the panel the phase needs (Changes, at AWAIT_DECISION).
    expect(screen.getByText("Changes").closest(".dv-tab")?.className).toContain("dv-active-tab");
  });

  it("keeps the panel the phase needs in front after laying the panels out again", async () => {
    const spec = { phase: "SPEC", presented: null, quiz: null, chunkId: null } as const;
    const atSpec = sessionView(harnessView(spec));
    const saved = sessionView(harnessView({ ...spec, layout: { preset: "minimal" } }));
    const session = fakeSession({
      "app.chooseProject": vi.fn(async () => atSpec),
      "session.saveLayout": vi.fn(async () => result(saved)),
    });
    render(<App client={session.client} />);
    fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Layout" }));
    const select = screen.getByLabelText("Panel layout") as HTMLSelectElement;
    await waitFor(() => expect(select.disabled).toBe(false));

    fireEvent.change(select, { target: { value: "minimal" } });

    await waitFor(() => expect(select.value).toBe("minimal"));
    expect(document.querySelectorAll(".dv-groupview")).toHaveLength(1);
    const activeTab = document.querySelector(".dv-tab.dv-active-tab");
    expect(activeTab?.textContent).toContain("Plan");
  });

  it("saves the current arrangement to the project", async () => {
    const saveLayout = vi.fn(async () => result(sessionView(), []));
    await openApp(sessionView(), { "session.saveLayout": saveLayout });
    fireEvent.click(screen.getByRole("button", { name: "Layout" }));
    const button = screen.getByRole("button", { name: "Save to project" }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));

    fireEvent.click(button);

    await waitFor(() =>
      expect(saveLayout).toHaveBeenCalledWith({
        layout: { preset: "custom", dock: expect.objectContaining({ grid: expect.anything() }) },
      }),
    );
  });

  it("exports the arrangement under the project's name and imports one", async () => {
    let exported: Record<string, unknown> = {};
    const exportLayout = vi.fn(async (params: { name: string; dock: Record<string, unknown> }) => {
      exported = params.dock;
      return { path: "/tmp/demo.json" };
    });
    const importLayout = vi.fn(async () => ({ larkcodeLayout: 1 as const, name: "shared", dock: exported }));
    const saveLayout = vi.fn(async () => result(sessionView(), []));
    await openApp(sessionView(), {
      "app.exportLayout": exportLayout,
      "app.importLayout": importLayout,
      "session.saveLayout": saveLayout,
    });
    fireEvent.click(screen.getByRole("button", { name: "Layout" }));
    const exportButton = screen.getByRole("button", { name: "Export…" }) as HTMLButtonElement;
    await waitFor(() => expect(exportButton.disabled).toBe(false));

    fireEvent.click(exportButton);
    expect(await screen.findByText("Exported the layout to /tmp/demo.json.")).toBeTruthy();
    expect(exportLayout).toHaveBeenCalledWith({
      name: "demo layout",
      dock: expect.objectContaining({ grid: expect.anything() }),
    });

    fireEvent.click(screen.getByRole("button", { name: "Import…" }));
    await waitFor(() => expect(saveLayout).toHaveBeenCalledWith({ layout: { preset: "custom", dock: exported } }));
  });

  it("restores the arrangement remembered for the project's layout, and lays out afresh when the layout differs", async () => {
    const split = proArrangement();
    localStorage.setItem(layoutStorageKey("/work/demo"), JSON.stringify({ basis: "learner", dock: split }));
    const first = await openApp(sessionView());
    await waitFor(() => expect(document.querySelectorAll(".dv-groupview")).toHaveLength(2));
    first.server.close();
    cleanup();

    localStorage.setItem(layoutStorageKey("/work/demo"), JSON.stringify({ basis: "pro", dock: split }));
    await openApp(sessionView());
    await waitFor(() => expect(document.querySelectorAll(".dv-groupview")).toHaveLength(1));
  });
});
