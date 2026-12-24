import { type ChatGptAccount, LarkCodeError } from "@larkcode/core";
import type { ChatGptStatusView, MethodHandlers } from "@larkcode/rpc";

/** What the ChatGPT handlers need from the window. */
export interface ChatGptHandlerOptions {
  account: ChatGptAccount;
  /** Opens OpenAI's sign-in page in the user's browser. */
  openExternal: (url: string) => Promise<void>;
  /** Brings LarkCode back to the front once the user has signed in. */
  focusWindow: () => void;
}

type ChatGptHandlers = MethodHandlers<
  "app.chatGptStatus" | "app.signInToChatGpt" | "app.cancelChatGptSignIn" | "app.signOutOfChatGpt" | "app.chatGptModels"
>;

/**
 * The ChatGPT account whose plan runs `chatgpt` models. The page only learns whose account it is and which models it
 * has; the tokens stay in the main process. `dispose` stops a sign-in still waiting when the window closes.
 */
export function createChatGptHandlers(options: ChatGptHandlerOptions): {
  handlers: ChatGptHandlers;
  dispose: () => void;
} {
  const { account } = options;
  let signingIn: AbortController | undefined;
  const status = async (): Promise<ChatGptStatusView> => {
    const { isSignedIn, email } = await account.status();
    return { isSignedIn, email: email ?? null };
  };
  return {
    dispose: () => signingIn?.abort(),
    handlers: {
      "app.chatGptStatus": status,
      "app.signInToChatGpt": async ({ useNewAccount }) => {
        if (signingIn) throw new LarkCodeError("A ChatGPT sign-in is already open in your browser.");
        const controller = new AbortController();
        signingIn = controller;
        try {
          await account.signIn({ useNewAccount, signal: controller.signal, openBrowser: options.openExternal });
        } finally {
          signingIn = undefined;
        }
        options.focusWindow();
        return status();
      },
      "app.cancelChatGptSignIn": async () => {
        signingIn?.abort();
        return null;
      },
      "app.signOutOfChatGpt": () => account.signOut(),
      "app.chatGptModels": () => account.models(),
    },
  };
}
