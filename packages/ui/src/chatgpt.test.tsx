import type { MethodHandlers, SessionView } from "@larkcode/rpc";
import { modelsForProvider } from "@larkcode/schema";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { fakeSession, harnessView, sessionView, userError } from "./test-fixtures.js";

afterEach(() => cleanup());

const SIGNED_IN = { isSignedIn: true, email: "jo@example.com" };

async function openApp(view: SessionView, overrides: Partial<MethodHandlers> = {}) {
  const session = fakeSession({ "app.chooseProject": vi.fn(async () => view), ...overrides });
  render(<App client={session.client} />);
  fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
  return session;
}

async function openConnection(session: Awaited<ReturnType<typeof openApp>>): Promise<HTMLElement> {
  await screen.findByRole("region", { name: "Chat" });
  session.server.notify("app.menuCommand", { command: "apiKeys" });
  return screen.findByRole("region", { name: "ChatGPT plan" });
}

function onChatGpt(): SessionView {
  const harness = harnessView({});
  return sessionView({ ...harness, settings: { ...harness.settings, models: modelsForProvider("chatgpt") } });
}

describe("the ChatGPT connection", () => {
  it("signs in and says what that uses", async () => {
    const session = await openApp(sessionView(harnessView({})));
    const connection = await openConnection(session);

    const button = await within(connection).findByRole("button", { name: "Continue with ChatGPT" });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);

    expect(await within(connection).findByText("Signed in as jo@example.com.")).toBeTruthy();
    expect(within(connection).getByText(/You're using your ChatGPT plan/)).toBeTruthy();
    expect(session.handlers["app.signInToChatGpt"]).toHaveBeenCalledWith({ useNewAccount: false });
    expect(within(connection).getByRole("link", { name: "Manage usage" }).getAttribute("href")).toBe(
      "https://chatgpt.com/settings/usage",
    );
  });

  it("can be cancelled while the browser is open, and shows why a sign-in failed", async () => {
    let end: () => void = () => {};
    const session = await openApp(sessionView(harnessView({})), {
      "app.chatGptStatus": vi.fn(async () => ({ isSignedIn: false, email: "jo@example.com" })),
      "app.signInToChatGpt": vi.fn(async () => {
        await new Promise<void>((resolve) => {
          end = resolve;
        });
        return userError("The ChatGPT sign-in was cancelled.");
      }),
    });
    const connection = await openConnection(session);
    fireEvent.click(await within(connection).findByRole("button", { name: "Use a different account" }));
    // Closing the dialog would cancel the sign-in, so coming back from the browser with a click outside doesn't.
    const backdrop = screen.getByRole("dialog", { name: "API keys" }).parentElement as HTMLElement;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    fireEvent.click(await within(connection).findByRole("button", { name: "Cancel sign-in" }));
    await waitFor(() => expect(session.handlers["app.cancelChatGptSignIn"]).toHaveBeenCalled());
    expect(session.handlers["app.signInToChatGpt"]).toHaveBeenCalledWith({ useNewAccount: true });
    end();
    expect((await within(connection).findByRole("alert")).textContent).toBe("The ChatGPT sign-in was cancelled.");
  });

  it("says how to finish a sign-out ChatGPT didn't confirm", async () => {
    const status = vi
      .fn()
      .mockResolvedValueOnce(SIGNED_IN)
      .mockResolvedValue({ isSignedIn: false, email: "jo@example.com" });
    const session = await openApp(sessionView(harnessView({})), {
      "app.chatGptStatus": status,
      "app.signOutOfChatGpt": vi.fn(async () => ({ isConfirmed: false })),
    });
    const connection = await openConnection(session);
    fireEvent.click(await within(connection).findByRole("button", { name: "Sign out" }));
    expect(await within(connection).findByText(/disconnect LarkCode in ChatGPT/)).toBeTruthy();
    expect(within(connection).getByRole("button", { name: "Continue with ChatGPT as jo@example.com" })).toBeTruthy();
  });

  it("shows by the chat box when the project runs on the plan", async () => {
    await openApp(onChatGpt());
    const chat = await screen.findByRole("region", { name: "Chat" });
    expect(within(chat).getByText(/Using ChatGPT plan/)).toBeTruthy();
    cleanup();
    await openApp(sessionView(harnessView({})));
    expect(within(await screen.findByRole("region", { name: "Chat" })).queryByText(/Using ChatGPT plan/)).toBeNull();
  });
});

describe("choosing the ChatGPT plan", () => {
  it("is offered first in setup when signed in, and asks for a sign-in when not", async () => {
    await openApp(sessionView(null), { "app.chatGptStatus": vi.fn(async () => SIGNED_IN) });
    const signedIn = await screen.findByRole("radio", { name: /ChatGPT plan.*signed in\)/ });
    expect(signedIn).toBeTruthy();
    cleanup();

    await openApp(sessionView(null));
    fireEvent.click(await screen.findByRole("radio", { name: /ChatGPT plan/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in…" }));
    expect(await screen.findByRole("region", { name: "ChatGPT plan" })).toBeTruthy();
  });

  it("suggests the plan's models in Settings and hides what they can't have", async () => {
    const listModels = vi.fn(async () => ({
      models: [{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol", contextWindow: null }],
      from: "account" as const,
      problem: null,
    }));
    const session = await openApp(onChatGpt(), {
      "session.getView": vi.fn(async () => onChatGpt()),
      "app.chatGptStatus": vi.fn(async () => SIGNED_IN),
      "session.listModels": listModels,
    });
    await screen.findByRole("region", { name: "Chat" });
    session.server.notify("app.menuCommand", { command: "settings" });
    const planner = await screen.findByRole("region", { name: "planner model" });
    fireEvent.click(within(planner).getByLabelText("Model name"));
    expect(await within(planner).findByRole("option", { name: /gpt-6.2-sol/ })).toBeTruthy();
    expect(listModels).toHaveBeenCalledWith({ provider: "chatgpt" });
    expect(within(planner).queryByLabelText("Base URL")).toBeNull();
    expect(within(planner).queryByLabelText("API key variable")).toBeNull();
  });
});
