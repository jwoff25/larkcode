import { formatLocale, type Message, msg, t, textOf } from "@larkcode/i18n";
import type { LanguageModelMiddleware } from "ai";
import { errorMessage } from "./errors.js";

/** The only server a ChatGPT sign-in's token is sent to for models. */
export const CHATGPT_API_URL = "https://api.openai.com/v1";

/** Where the user sees and limits what apps use of their ChatGPT plan. */
export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";

/**
 * Resolves with an access token for the user's ChatGPT plan. `rejected` is a token the API just refused, so a saved
 * copy of it must be replaced rather than returned again.
 */
export type GetChatGptToken = (options?: { rejected?: string }) => Promise<string>;

/** A ChatGPT plan request that can't succeed by sending it again, with what the user can do about it. */
export class ChatGptPlanError extends Error {
  override name = "ChatGptPlanError";
}

/** Responses API fields OpenAI refuses on ChatGPT plan requests, which the AI SDK may set. */
const UNSUPPORTED_FIELDS = [
  "max_output_tokens",
  "metadata",
  "previous_response_id",
  "prompt_cache_retention",
  "safety_identifier",
  "temperature",
  "top_logprobs",
  "top_p",
  "truncation",
  "user",
] as const;

const USAGE_LIMIT = "subscription_sharing_usage_limit_exceeded";

/** OpenAI's error codes for ChatGPT plan requests, in plain language. */
const PROBLEMS: Readonly<Record<string, Message>> = {
  subscription_sharing_user_not_eligible: msg(
    "your ChatGPT account can't use its plan in other apps. It needs a Plus or Pro plan, and a workspace may turn this off. Choose another provider in Settings",
  ),
  subscription_sharing_unsupported_capability: msg(
    'your ChatGPT plan doesn\'t support this model or something the request uses. Choose another model in Settings ("larkcode chatgpt models" lists yours)',
  ),
  subscription_sharing_usage_unavailable: msg("ChatGPT couldn't check your plan's usage. Try again in a few minutes"),
  subscription_sharing_user_unavailable: msg("ChatGPT couldn't look up your account. Try again in a few minutes"),
  subscription_sharing_invalid_user: msg(
    "ChatGPT didn't accept this account. Try again, and sign in again if it keeps happening",
  ),
  subscription_sharing_route_not_supported: msg("ChatGPT plans don't allow this kind of request"),
  chatpass_v2_scope_not_authorized: msg(
    "LarkCode isn't allowed to use your ChatGPT plan. Sign in again and allow plan usage",
  ),
  chatpass_v2_invalid_authorization_context: msg(
    "LarkCode isn't allowed to use your ChatGPT plan. Sign in again and allow plan usage",
  ),
};

/** The message for the ChatGPT plan error code in `err` (an API error, its cause, or a stream's error event), if any. */
export function chatGptProblem(err: unknown): string | undefined {
  if (err instanceof ChatGptPlanError) return err.message;
  const text = errorText(err);
  if (text.includes(USAGE_LIMIT)) {
    return (
      t`you have reached a usage limit of your ChatGPT plan, or the limit you set for LarkCode. See ${CHATGPT_USAGE_URL}, or choose another model in Settings` +
      limitDetails(text)
    );
  }
  const problem = Object.entries(PROBLEMS).find(([code]) => text.includes(code))?.[1];
  if (problem !== undefined) return textOf(problem);
  if (statusOf(err) === 401) {
    return t`ChatGPT refused the sign-in. Sign in again under API keys… or with "larkcode chatgpt signin"`;
  }
  // The API streams its errors as plain objects, whose own message String() would hide.
  if (err instanceof Error) return undefined;
  return streamedMessage(err) ?? errorMessage(err);
}

/**
 * When the limit in an error's `text` ends, as far as OpenAI says, and its own words, which can tell which limit it is.
 * The fields aren't documented for plans in other apps, so every one of them may be missing.
 */
function limitDetails(text: string): string {
  const field = (name: string) => new RegExp(`"${name}"\\s*:\\s*"?(\\d+)`).exec(text)?.[1];
  const [at, inSeconds] = [field("resets_at"), field("resets_in_seconds") ?? field("retry-after")];
  const end =
    at !== undefined ? Number(at) * 1000 : inSeconds !== undefined ? Date.now() + Number(inSeconds) * 1000 : 0;
  const ends =
    end > Date.now()
      ? t`. It resets on ${new Date(end).toLocaleString(formatLocale(), { dateStyle: "medium", timeStyle: "short" })}`
      : "";
  const said = /"message"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(text)?.[1];
  const says =
    said === undefined || !said.includes(" ")
      ? ""
      : t`. OpenAI says: "${said.replace(/\\(.)/g, "$1").replace(/\.$/, "")}"`;
  return `${ends}${says}`;
}

/** The HTTP status the AI SDK put on an API error, if any. */
function statusOf(err: unknown): unknown {
  return err instanceof Error && "statusCode" in err ? err.statusCode : undefined;
}

/** Everything `err` says, including the reply body the AI SDK attaches and the errors it wraps. */
function errorText(err: unknown, depth = 0): string {
  if (typeof err !== "object" || err === null || depth > 3) return String(err);
  if (!(err instanceof Error)) return JSON.stringify(err);
  const { responseBody, responseHeaders, data, lastError } = err as Error & Partial<Record<string, unknown>>;
  const own = [
    err.message,
    typeof responseBody === "string" ? responseBody : "",
    data ? JSON.stringify(data) : "",
    responseHeaders ? JSON.stringify(responseHeaders) : "",
  ];
  const wrapped = [err.cause, lastError].filter((inner) => inner !== undefined);
  return [...own, ...wrapped.map((inner) => errorText(inner, depth + 1))].join("\n");
}

/** The first `message` in an API error object, such as `{ response: { error: { message } } }`. */
function streamedMessage(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  if ("message" in value && typeof value.message === "string") return value.message;
  for (const inner of Object.values(value)) {
    const found = streamedMessage(inner);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * A `fetch` that sends the AI SDK's Responses API requests as the user's ChatGPT plan takes them: with the sign-in's
 * token, `store: false`, and without the fields OpenAI refuses there. A refused token is replaced and the request
 * sent once more. The cache key only saves tokens and isn't documented for plans, so a plan that refuses it gets the
 * request without it.
 */
export function chatGptFetch(getToken: GetChatGptToken, fetch?: typeof globalThis.fetch): typeof globalThis.fetch {
  let takesCacheKey = true;
  return async (input, init) => {
    const send = async (token: string): Promise<Response> => {
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${token}`);
      const conversation = conversationOf(init?.body);
      if (conversation !== undefined) for (const name of SESSION_HEADERS) headers.set(name, conversation);
      // The token is for OpenAI alone, so a redirect is an error rather than somewhere to follow with it.
      const post = (body: RequestInit["body"]) =>
        (fetch ?? globalThis.fetch)(input, { ...init, headers, body, redirect: "error" });
      const body = planBody(init?.body);
      if (!takesCacheKey) return post(withoutFields(body, [CACHE_KEY_FIELD]));
      const response = await post(body);
      if (response.status !== 400 || !(await response.clone().text()).includes(CACHE_KEY_FIELD)) return response;
      takesCacheKey = false;
      return post(withoutFields(body, [CACHE_KEY_FIELD]));
    };
    const token = await getToken();
    const response = await send(token);
    return response.status === 401 ? send(await getToken({ rejected: token })) : response;
  };
}

/**
 * Turns the plan errors that trying again can't fix (a usage limit, a refused sign-in) into `ChatGptPlanError`s, which
 * the AI SDK doesn't retry. The API may answer with one, or start a stream with it.
 */
export const chatGptPlanErrors: LanguageModelMiddleware = {
  specificationVersion: "v4",
  wrapStream: async ({ doStream }) => {
    try {
      return await doStream();
    } catch (err) {
      const isPassing = /_unavailable/.test(errorText(err));
      const problem = isPassing ? undefined : chatGptProblem(err);
      throw problem === undefined ? err : new ChatGptPlanError(problem, { cause: err });
    }
  },
};

/** Names the conversation a request belongs to, so OpenAI finds its cached start. */
const CACHE_KEY_FIELD = "prompt_cache_key";

/**
 * The headers by which a plan's requests find their cached start: there OpenAI goes by these, not by the cache key, and
 * without them every step of a chunk was paid for in full. It isn't documented; other apps' measurements name both.
 */
const SESSION_HEADERS = ["session_id", "session-id"];

/** The cache key in a JSON `body`, which is a hash that says nothing about the user or project. */
function conversationOf(body: RequestInit["body"]): string | undefined {
  if (typeof body !== "string") return undefined;
  const key = (JSON.parse(body) as Record<string, unknown>)[CACHE_KEY_FIELD];
  return typeof key === "string" ? key : undefined;
}

function planBody(body: RequestInit["body"]): RequestInit["body"] {
  return withoutFields(body, UNSUPPORTED_FIELDS, { store: false, stream: true });
}

/** A JSON `body` without the fields in `names`, and with `added`. */
function withoutFields(
  body: RequestInit["body"],
  names: readonly string[],
  added: Record<string, unknown> = {},
): RequestInit["body"] {
  if (typeof body !== "string") return body;
  const fields = Object.entries(JSON.parse(body) as Record<string, unknown>).filter(([name]) => !names.includes(name));
  return JSON.stringify({ ...Object.fromEntries(fields), ...added });
}
