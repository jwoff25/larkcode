import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { msg, t, textOf } from "@larkcode/i18n";
import { CHATGPT_API_URL, chatGptFetch, chatGptProblem } from "@larkcode/providers";
import { z } from "zod";
import {
  authorizeChatGpt,
  ChatGptSessionEndedError,
  type ChatGptTokens,
  ChatGptTokensSchema,
  type OAuthOptions,
  refreshChatGptTokens,
  revokeChatGptTokens,
} from "./chatgpt-oauth.js";
import { errorMessage, hasErrorCode, LarkCodeError } from "./errors.js";
import { withFileLock } from "./file-lock.js";
import { atomicWrite } from "./store.js";
import { userConfigDir } from "./user-config.js";

type Env = Readonly<Record<string, string | undefined>>;

const SIGN_IN_HOW = msg('Choose API keys… in the desktop app, or run "larkcode chatgpt signin".');

/** Renewed this long before it expires, so a long model call doesn't start on a token about to end. */
const RENEW_BEFORE_MS = 5 * 60_000;
const MODELS_TIMEOUT_MS = 20_000;

const AccountFileSchema = z.strictObject({
  version: z.literal(1),
  /** Identifies this computer to OpenAI. Random, and says nothing about the user. */
  hostId: z.string().min(1),
  account: z
    .strictObject({
      clientId: z.string().min(1),
      subject: z.string().min(1),
      email: z.string().optional(),
      /** Absent when signed out; the rest is kept so signing in again uses the same connection in ChatGPT. */
      tokens: ChatGptTokensSchema.optional(),
    })
    .optional(),
});
type AccountFile = z.infer<typeof AccountFileSchema>;

const ModelsReplySchema = z.object({
  models: z.array(
    z.object({
      slug: z.string().min(1),
      display_name: z.string().optional(),
      visibility: z.string(),
      context_window: z.int().positive().nullish().catch(undefined),
    }),
  ),
});

/** Whether a ChatGPT account is signed in, and whose it is or was. */
export interface ChatGptStatus {
  isSignedIn: boolean;
  /** The account's email; also set after signing out, for the account that would be used again. */
  email?: string;
}

/** A model the user's ChatGPT plan can run. */
export interface ChatGptModel {
  id: string;
  name: string;
  /** The most tokens it reads, when the list says. */
  contextWindow?: number;
}

/** Where the ChatGPT sign-in is kept: `chatgpt.json` in the user's LarkCode folder (see `userConfigDir`). */
export function defaultChatGptFile(env: Env, platform: NodeJS.Platform = process.platform, home?: string): string {
  return join(userConfigDir(env, platform, home), "chatgpt.json");
}

/**
 * Whether a ChatGPT account is signed in for `env`'s user. A broken sign-in file counts as not signed in: signing in
 * says what is wrong with it.
 */
export async function isChatGptSignedIn(env: Env): Promise<boolean> {
  try {
    return (await new ChatGptAccount(defaultChatGptFile(env)).status()).isSignedIn;
  } catch (err) {
    if (err instanceof LarkCodeError) return false;
    throw err;
  }
}

/**
 * The user's ChatGPT sign-in, shared by the desktop app and the CLI. It lives in a file only the user can read,
 * outside every project, like saved API keys. OpenAI replaces the refresh token on every use, so each change is made
 * under a lock: two processes renewing at once would sign the user out.
 */
export class ChatGptAccount {
  constructor(
    readonly path: string,
    private readonly options: OAuthOptions = {},
  ) {}

  async status(): Promise<ChatGptStatus> {
    const { account } = await this.#read();
    return { isSignedIn: account?.tokens !== undefined, ...(account?.email ? { email: account.email } : {}) };
  }

  /**
   * Signs in through the user's browser. The account used before is offered again unless `useNewAccount`.
   * @throws LarkCodeError when the sign-in fails or is cancelled; an earlier sign-in is then left as it was.
   */
  async signIn(options: {
    openBrowser: (url: string) => Promise<void> | void;
    useNewAccount?: boolean;
    signal?: AbortSignal;
  }): Promise<ChatGptStatus> {
    // Saved first, so OpenAI sees the same computer even if this sign-in doesn't finish.
    const { hostId, account: previous } = await this.#update((file) => file);
    const { identity, tokens } = await authorizeChatGpt({
      ...this.options,
      hostId,
      openBrowser: options.openBrowser,
      ...(previous && !options.useNewAccount ? { previous } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    let replaced: AccountFile["account"];
    await this.#update((file) => {
      replaced = file.account;
      return { ...file, account: { ...identity, tokens } };
    });
    if (replaced?.tokens) {
      // Best effort: the old sign-in is already forgotten here, and it ends by itself in a month.
      await revokeChatGptTokens(replaced.clientId, replaced.tokens, this.options).catch(() => undefined);
    }
    return this.status();
  }

  /** Signs out here and at OpenAI. `isConfirmed` is false when OpenAI couldn't be told. */
  async signOut(): Promise<{ isConfirmed: boolean }> {
    let ended: { clientId: string; tokens: ChatGptTokens } | undefined;
    await this.#update((file) => {
      if (!file.account?.tokens) return file;
      const { tokens, ...account } = file.account;
      ended = { clientId: account.clientId, tokens };
      return { ...file, account };
    });
    if (!ended) return { isConfirmed: true };
    try {
      await revokeChatGptTokens(ended.clientId, ended.tokens, this.options);
      return { isConfirmed: true };
    } catch (err) {
      if (err instanceof LarkCodeError) return { isConfirmed: false };
      throw err;
    }
  }

  /**
   * An access token that works now, renewed when it is about to expire or the API has refused it (`rejected`).
   * @throws LarkCodeError when no account is signed in, or its sign-in has ended.
   */
  async accessToken(options: { rejected?: string } = {}): Promise<string> {
    const isUsable = (tokens: ChatGptTokens): boolean =>
      tokens.accessToken !== options.rejected && Date.parse(tokens.expiresAt) - this.#now() > RENEW_BEFORE_MS;
    const saved = (await this.#read()).account?.tokens;
    if (saved && isUsable(saved)) return saved.accessToken;

    let problem: ChatGptSessionEndedError | undefined;
    const { account } = await this.#update(async (file) => {
      const current = file.account;
      // Another process may have renewed it while this one waited.
      if (!current?.tokens || isUsable(current.tokens)) return file;
      try {
        const tokens = await refreshChatGptTokens(current.clientId, current.tokens, this.options);
        return { ...file, account: { ...current, tokens } };
      } catch (err) {
        if (!(err instanceof ChatGptSessionEndedError)) throw err;
        problem = err;
        const { tokens: _ended, ...rest } = current;
        return { ...file, account: rest };
      }
    });
    if (account?.tokens) return account.tokens.accessToken;
    throw new LarkCodeError(`${problem?.message ?? t`You aren't signed in to ChatGPT.`} ${textOf(SIGN_IN_HOW)}`);
  }

  /** The models the plan can run, in OpenAI's order. @throws LarkCodeError when they can't be read. */
  async models(): Promise<ChatGptModel[]> {
    const get = chatGptFetch((options) => this.accessToken(options), this.options.fetch);
    let reply: unknown;
    try {
      const response = await get(`${CHATGPT_API_URL}/models`, { signal: AbortSignal.timeout(MODELS_TIMEOUT_MS) });
      if (!response.ok) {
        const problem = chatGptProblem(new Error(await response.text()));
        throw new Error(problem ?? `HTTP ${response.status}`);
      }
      reply = await response.json();
    } catch (err) {
      if (err instanceof LarkCodeError) throw err;
      throw new LarkCodeError(t`Couldn't list your ChatGPT plan's models: ${errorMessage(err)}`, { cause: err });
    }
    const parsed = ModelsReplySchema.safeParse(reply);
    if (!parsed.success) throw new LarkCodeError(t`ChatGPT's list of models wasn't what LarkCode expected.`);
    return parsed.data.models
      .filter((model) => model.visibility === "list")
      .map((model) => ({
        id: model.slug,
        name: model.display_name ?? model.slug,
        ...(model.context_window ? { contextWindow: model.context_window } : {}),
      }));
  }

  #now(): number {
    return (this.options.now?.() ?? new Date()).getTime();
  }

  async #read(): Promise<AccountFile> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return { version: 1, hostId: `urn:uuid:${randomUUID()}` };
      throw err;
    }
    const parsed = AccountFileSchema.safeParse(safeJson(text));
    // Never echo the contents: they are credentials.
    if (!parsed.success) {
      throw new LarkCodeError(t`${this.path} isn't a valid ChatGPT sign-in file. Delete it and sign in again.`);
    }
    return parsed.data;
  }

  /** Makes one change to the file, with no other process changing it at the same time, and returns the result. */
  #update(change: (file: AccountFile) => Promise<AccountFile> | AccountFile): Promise<AccountFile> {
    return withFileLock(this.path, async () => {
      const next = await change(await this.#read());
      await atomicWrite(this.path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      return next;
    });
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Not JSON: the schema check that follows reports it.
    return undefined;
  }
}
