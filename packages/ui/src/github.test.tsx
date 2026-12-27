import type { MethodHandlers, SessionView } from "@larkcode/rpc";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { shortPath } from "./chat/chat-context.js";
import { fakeSession, GITHUB_STATUS, harnessView, sessionView, userError } from "./test-fixtures.js";

afterEach(() => cleanup());

const idle = () =>
  sessionView(harnessView({ phase: "SPEC", presented: null, chunkId: null, request: null, quiz: null }));

async function openApp(view: SessionView, overrides: Partial<MethodHandlers> = {}) {
  const session = fakeSession({ "app.chooseProject": vi.fn(async () => view), ...overrides });
  render(<App client={session.client} />);
  fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
  await screen.findByRole("region", { name: "Chat" });
  return session;
}

async function openGitHub(session: Awaited<ReturnType<typeof openApp>>): Promise<HTMLElement> {
  session.server.notify("app.menuCommand", { command: "github" });
  return screen.findByRole("dialog", { name: "GitHub" });
}

describe("the GitHub dialog", () => {
  it("explains how to make a token when none is connected, and saves one", async () => {
    const session = await openApp(idle());
    const dialog = await openGitHub(session);

    expect(await within(dialog).findByText(/No token yet/)).toBeTruthy();
    const howTo = within(dialog).getByText("How to make a token").closest("details");
    expect(howTo?.open).toBe(true);
    expect(
      within(dialog)
        .getByRole("link", { name: /Fine-grained tokens/ })
        .getAttribute("href"),
    ).toBe("https://github.com/settings/personal-access-tokens/new");

    fireEvent.change(within(dialog).getByLabelText("Personal access token"), {
      target: { value: "github_pat_123" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(await within(dialog).findByText("Connected as octo.")).toBeTruthy();
    expect(session.handlers["app.saveGitHubToken"]).toHaveBeenCalledWith({ value: "github_pat_123" });
    expect((within(dialog).getByLabelText("Personal access token") as HTMLInputElement).value).toBe("");
  });

  it("closes on a click outside, unless a token was typed and not saved", async () => {
    const session = await openApp(idle());
    const dialog = await openGitHub(session);
    const token = await within(dialog).findByLabelText("Personal access token");
    const clickOutside = () => {
      fireEvent.mouseDown(dialog.parentElement as HTMLElement);
      fireEvent.click(dialog.parentElement as HTMLElement);
    };

    fireEvent.change(token, { target: { value: "github_pat_123" } });
    clickOutside();
    expect(screen.getByRole("dialog", { name: "GitHub" })).toBeTruthy();

    fireEvent.change(token, { target: { value: "" } });
    clickOutside();
    expect(screen.queryByRole("dialog", { name: "GitHub" })).toBeNull();
  });

  it("sets whether the chat may write to GitHub, off by default", async () => {
    const session = await openApp(idle());
    const dialog = await openGitHub(session);

    const off = await within(dialog).findByRole("radio", { name: /^Off/ });
    expect((off as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(dialog).getByRole("radio", { name: /Ask each time/ }));

    await waitFor(() =>
      expect((within(dialog).getByRole("radio", { name: /Ask each time/ }) as HTMLInputElement).checked).toBe(true),
    );
    expect(session.handlers["app.setGitHubWriteAccess"]).toHaveBeenCalledWith({ access: "ask" });
  });

  it("shows a refused token's problem", async () => {
    const session = await openApp(idle(), {
      "app.githubStatus": vi.fn(async () => ({
        ...GITHUB_STATUS,
        tokenSource: "environment" as const,
        error: "GitHub refused the token (401 Bad credentials)",
      })),
    });
    const dialog = await openGitHub(session);
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/401 Bad credentials/);
    expect(within(dialog).getByText(/From the GITHUB_TOKEN/)).toBeTruthy();
  });
});

describe("attaching context to the chat", () => {
  it("attaches a folder from the host's picker and shows it as a chip that detaches", async () => {
    const session = await openApp(idle());

    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Folder…/ }));

    const list = await screen.findByRole("list", { name: "Attached for context" });
    expect(within(list).getByText("notes")).toBeTruthy();
    fireEvent.click(within(list).getByRole("button", { name: "Detach the folder ~/notes" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Attached for context" })).toBeNull());
    expect(session.handlers["app.detachContext"]).toHaveBeenCalledWith({ entry: "/Users/jw/notes" });
  });

  it("attaches a GitHub repository typed in, and shows why one can't be", async () => {
    const attachRepository = vi
      .fn()
      .mockImplementationOnce(async () => userError("Not found on GitHub (404)."))
      .mockResolvedValueOnce({ folders: [], repositories: ["acme/lib"] });
    const session = await openApp(idle(), { "app.attachRepository": attachRepository });

    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /GitHub repository…/ }));
    const field = screen.getByLabelText("GitHub repository");
    fireEvent.change(field, { target: { value: "acme/typo" } });
    const form = screen.getByRole("group", { name: "Attach a GitHub repository" });
    fireEvent.click(within(form).getByRole("button", { name: "Attach" }));
    expect(await screen.findByText(/Not found on GitHub/)).toBeTruthy();

    fireEvent.change(field, { target: { value: "acme/lib" } });
    fireEvent.keyDown(field, { key: "Enter" });

    const list = await screen.findByRole("list", { name: "Attached for context" });
    expect(within(list).getByText("acme/lib")).toBeTruthy();
    expect(screen.queryByLabelText("GitHub repository")).toBeNull();
    expect(session.handlers["app.attachRepository"]).toHaveBeenLastCalledWith({ repository: "acme/lib" });
  });

  it("shows what was attached before when the project opens", async () => {
    await openApp(idle(), {
      "app.chatContext": vi.fn(async () => ({ folders: ["/home/sam/specs"], repositories: ["acme/api@dev"] })),
    });
    const list = await screen.findByRole("list", { name: "Attached for context" });
    expect(within(list).getByText("specs")).toBeTruthy();
    expect(within(list).getByText("acme/api@dev")).toBeTruthy();
  });
});

describe("shortPath", () => {
  it("writes the home folder as ~", () => {
    expect(shortPath("/Users/jw/notes")).toBe("~/notes");
    expect(shortPath("/home/sam")).toBe("~");
    expect(shortPath("/srv/shared")).toBe("/srv/shared");
  });
});
