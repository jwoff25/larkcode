import { execFile } from "node:child_process";
import { parseArgs } from "node:util";
import { ChatGptAccount, defaultChatGptFile, LarkCodeError } from "@larkcode/core";
import { CHATGPT_USAGE_URL } from "@larkcode/providers";
import type { Io } from "./io.js";

/**
 * `larkcode chatgpt [signin|signout|models]`: the ChatGPT account whose Plus or Pro plan runs the `chatgpt`
 * provider's models. The sign-in is shared with the desktop app.
 */
export async function chatGptCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { "new-account": { type: "boolean", default: false } },
  });
  const [action = "status", extra] = positionals;
  if (extra !== undefined) throw new LarkCodeError(`chatgpt ${action} takes nothing after it`);
  if (values["new-account"] && action !== "signin") throw new LarkCodeError("--new-account goes with chatgpt signin");
  switch (action) {
    case "status":
      return showStatus(io);
    case "signin":
      await signInToChatGpt(io, { useNewAccount: values["new-account"] });
      return 0;
    case "signout":
      return signOut(io);
    case "models":
      return listModels(io);
    default:
      throw new LarkCodeError(`Unknown chatgpt action: ${action}. Use signin, signout or models.`);
  }
}

/** Signs in to ChatGPT in the user's browser and says whose plan LarkCode now uses. */
export async function signInToChatGpt(io: Io, options: { useNewAccount?: boolean }): Promise<void> {
  const status = await account(io).signIn({
    ...options,
    signal: io.signal,
    openBrowser: async (url) => {
      io.out("Finish signing in to ChatGPT in your browser. If it didn't open, go to:");
      io.out(url);
      // The address is on screen, so a browser that can't be opened from here doesn't stop the sign-in.
      await io.openBrowser?.(url).catch(() => undefined);
    },
  });
  io.out(`Signed in to ChatGPT${status.email ? ` as ${status.email}` : ""}.`);
  io.out(`Models you run on it count toward your ChatGPT plan's limits. Manage usage: ${CHATGPT_USAGE_URL}`);
  io.out('Put a project on it with "larkcode models chatgpt".');
}

async function showStatus(io: Io): Promise<number> {
  const { isSignedIn, email } = await account(io).status();
  if (isSignedIn) {
    io.out(`ChatGPT: signed in${email ? ` as ${email}` : ""}. Manage usage: ${CHATGPT_USAGE_URL}`);
  } else {
    io.out('ChatGPT: not signed in. Run "larkcode chatgpt signin" to use your Plus or Pro plan.');
  }
  return 0;
}

async function signOut(io: Io): Promise<number> {
  const { isConfirmed } = await account(io).signOut();
  io.out("Signed out of ChatGPT.");
  if (!isConfirmed) {
    io.out("ChatGPT couldn't be told. To be sure, disconnect LarkCode in ChatGPT under Settings > Security and login.");
  }
  return 0;
}

async function listModels(io: Io): Promise<number> {
  const models = await account(io).models();
  const width = Math.max(0, ...models.map((model) => model.id.length));
  for (const model of models) io.out(`${model.id.padEnd(width)}  ${model.name}`);
  io.out('Use one with "larkcode models chatgpt --model <id>".');
  return 0;
}

function account(io: Io): ChatGptAccount {
  return new ChatGptAccount(defaultChatGptFile(io.env), { fetch: io.fetch });
}

/** Opens `url` in the user's default browser. Rejects when there is no way to. */
export function openBrowser(url: string, platform: NodeJS.Platform): Promise<void> {
  const [program, args]: [string, string[]] =
    platform === "darwin"
      ? ["open", [url]]
      : platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  return new Promise((resolve, reject) => {
    execFile(program, args, { windowsHide: true }, (err) => (err ? reject(err) : resolve()));
  });
}
