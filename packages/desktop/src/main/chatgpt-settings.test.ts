import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatGptAccount } from "@larkcode/core";
import { fakeChatGpt } from "@larkcode/providers/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatGptHandlers } from "./chatgpt-settings.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })));
});

async function setup(openBrowser?: (url: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-chatgpt-"));
  dirs.push(dir);
  const server = fakeChatGpt();
  const focusWindow = vi.fn();
  const { handlers, dispose } = createChatGptHandlers({
    account: new ChatGptAccount(join(dir, "chatgpt.json"), { fetch: server.fetch }),
    openExternal: openBrowser ?? server.openBrowser,
    focusWindow,
  });
  return { handlers, dispose, focusWindow };
}

describe("ChatGPT handlers", () => {
  it("signs in, comes back to the front, and tells the page nothing secret", async () => {
    const { handlers, focusWindow } = await setup();
    expect(await handlers["app.chatGptStatus"]({})).toEqual({ isSignedIn: false, email: null });

    const status = await handlers["app.signInToChatGpt"]({ useNewAccount: false });

    expect(status).toEqual({ isSignedIn: true, email: "jo@example.com" });
    expect(focusWindow).toHaveBeenCalledOnce();
    expect(await handlers["app.chatGptModels"]({})).toEqual([{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol" }]);
    expect(await handlers["app.signOutOfChatGpt"]({})).toEqual({ isConfirmed: true });
    expect(await handlers["app.chatGptStatus"]({})).toEqual({ isSignedIn: false, email: "jo@example.com" });
  });

  it("opens one sign-in at a time, and stops waiting when cancelled or the window closes", async () => {
    const opened = vi.fn(async () => {});
    const { handlers, dispose } = await setup(opened);

    const first = handlers["app.signInToChatGpt"]({ useNewAccount: false });
    await expect(handlers["app.signInToChatGpt"]({ useNewAccount: false })).rejects.toThrow(/already open/);
    await handlers["app.cancelChatGptSignIn"]({});
    await expect(first).rejects.toThrow(/cancelled/);

    const second = handlers["app.signInToChatGpt"]({ useNewAccount: false });
    dispose();
    await expect(second).rejects.toThrow(/cancelled/);
  });
});
