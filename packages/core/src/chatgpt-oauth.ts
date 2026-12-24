import { createHash, createPublicKey, type JsonWebKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { createServer, type Server } from "node:http";
import { CHATGPT_API_URL } from "@larkcode/providers";
import { z } from "zod";
import { errorMessage, LarkCodeError } from "./errors.js";

/**
 * OpenAI's "Sign in with ChatGPT" for open-source apps: an OAuth sign-in in the user's browser that lets LarkCode use
 * their ChatGPT plan. See https://developers.openai.com/siwc/token-sharing-open-source.
 */
const ISSUER = "https://auth.openai.com";
const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`;

/** The client a first sign-in uses; OpenAI registers one for this user and returns its id. */
const NEW_CLIENT_ID = "dynamic_agent_client";
const APP_NAME = "LarkCode";
const CALLBACK_PATH = "/auth/callback";
/** The permission to run models on the user's plan, which they may decline while still signing in. */
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = ["openid", "profile", "email", "offline_access", "resource.invoke", PLAN_SCOPE].join(" ");

const REQUEST_TIMEOUT_MS = 20_000;
/** How long the user has to finish signing in. */
export const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const CLOCK_SKEW_MS = 60_000;

/** The error codes that mean a refresh token will never work again, so the user has to sign in. */
const ENDED_CODES = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);

/** The ChatGPT sign-in is over (signed out in ChatGPT, or unused for a month): only signing in again helps. */
export class ChatGptSessionEndedError extends LarkCodeError {
  override name = "ChatGptSessionEndedError";
}

/** The tokens of one sign-in. Never logged, and never part of an error message. */
export const ChatGptTokensSchema = z.strictObject({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  /** When the access token stops working. */
  expiresAt: z.iso.datetime(),
});
export type ChatGptTokens = z.infer<typeof ChatGptTokensSchema>;

/** The registration a sign-in belongs to: OpenAI's client id for this user, and who they are. */
export interface ChatGptIdentity {
  clientId: string;
  /** OpenAI's stable id for the account; the email can change. */
  subject: string;
  email?: string;
}

/** Test seams for the calls to OpenAI. */
export interface OAuthOptions {
  fetch?: typeof fetch;
  now?: () => Date;
}

/** What `authorizeChatGpt` needs. */
export interface AuthorizeOptions extends OAuthOptions {
  /** Identifies this computer to OpenAI; the same on every sign-in. */
  hostId: string;
  /** The registration to sign in to again. Unset: OpenAI makes a new one. */
  previous?: ChatGptIdentity;
  /** Opens OpenAI's sign-in page in the user's browser. */
  openBrowser: (url: string) => Promise<void> | void;
  /** Cancels the sign-in. */
  signal?: AbortSignal;
}

const TokenReplySchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  id_token: z.string().min(1).optional(),
  expires_in: z.number().positive(),
  scope: z.string().optional(),
});

const DiscoverySchema = z.object({ jwks_uri: z.url(), revocation_endpoint: z.url() });
const JwksSchema = z.object({ keys: z.array(z.looseObject({ kid: z.string().optional() })) });
const JwtHeaderSchema = z.object({ alg: z.enum(["RS256", "ES256"]), kid: z.string().optional() });
const IdTokenSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  sub: z.string().min(1),
  nonce: z.string().optional(),
  email: z.string().optional(),
});

/**
 * Signs the user in to ChatGPT in their browser and returns who they are and their tokens. The browser comes back to
 * a server on this computer that only listens during the sign-in.
 * @throws LarkCodeError when the user declines, runs out of time or cancels, or OpenAI's answer doesn't check out.
 */
export async function authorizeChatGpt(
  options: AuthorizeOptions,
): Promise<{ identity: ChatGptIdentity; tokens: ChatGptTokens }> {
  const { previous } = options;
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken();
  const callback = await listenForCallback(state);
  try {
    const authorizeUrl = new URL(AUTHORIZE_URL);
    authorizeUrl.search = new URLSearchParams({
      response_type: "code",
      client_id: previous?.clientId ?? NEW_CLIENT_ID,
      redirect_uri: callback.redirectUri,
      scope: SCOPES,
      resource: CHATGPT_API_URL,
      state,
      nonce,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      ext_agent_host_id: options.hostId,
      ...(previous ? {} : { agent_name_hint: APP_NAME }),
      ...(previous?.email ? { login_hint: previous.email } : {}),
    }).toString();
    await options.openBrowser(authorizeUrl.href);

    const answer = await callback.wait(options.signal);
    const clientId = checkedClientId(answer, previous);
    const reply = await requestTokens(
      {
        grant_type: "authorization_code",
        client_id: clientId,
        code: answer.get("code") ?? "",
        code_verifier: verifier,
        redirect_uri: callback.redirectUri,
        resource: CHATGPT_API_URL,
      },
      options,
    );
    if (!reply.id_token) throw new LarkCodeError("ChatGPT didn't say who signed in. Try again.");
    const claims = await verifyIdToken(reply.id_token, { clientId, nonce }, options);
    if (previous && claims.sub !== previous.subject) {
      throw new LarkCodeError(
        "That is a different ChatGPT account from the saved one. Choose to use a different account.",
      );
    }
    if (!(reply.scope ?? "").split(" ").includes(PLAN_SCOPE)) {
      throw new LarkCodeError(
        "You signed in, but LarkCode wasn't allowed to use your ChatGPT plan. Sign in again and allow plan usage " +
          "(it needs ChatGPT Plus or Pro).",
      );
    }
    return {
      identity: { clientId, subject: claims.sub, ...(claims.email ? { email: claims.email } : {}) },
      tokens: toTokens(reply, undefined, options),
    };
  } finally {
    callback.close();
  }
}

/**
 * Trades the refresh token for new tokens. OpenAI replaces the refresh token too, so the result must be saved.
 * @throws ChatGptSessionEndedError when only signing in again can help.
 */
export async function refreshChatGptTokens(
  clientId: string,
  tokens: ChatGptTokens,
  options: OAuthOptions,
): Promise<ChatGptTokens> {
  const form = {
    grant_type: "refresh_token",
    client_id: clientId,
    refresh_token: tokens.refreshToken,
    resource: CHATGPT_API_URL,
  };
  return toTokens(await requestTokens(form, options), tokens.refreshToken, options);
}

/** Ends the sign-in at OpenAI. @throws LarkCodeError when OpenAI couldn't be reached or didn't confirm it. */
export async function revokeChatGptTokens(
  clientId: string,
  tokens: ChatGptTokens,
  options: OAuthOptions,
): Promise<void> {
  const { revocation_endpoint } = await discover(options);
  const form = { token: tokens.refreshToken, token_type_hint: "refresh_token", client_id: clientId };
  const response = await callOpenAi(revocation_endpoint, options, new URLSearchParams(form));
  if (!response.ok) throw new LarkCodeError(`ChatGPT didn't confirm the sign-out (HTTP ${response.status}).`);
}

function toTokens(
  reply: z.infer<typeof TokenReplySchema>,
  oldRefreshToken: string | undefined,
  { now = () => new Date() }: OAuthOptions,
): ChatGptTokens {
  const refreshToken = reply.refresh_token ?? oldRefreshToken;
  if (refreshToken === undefined)
    throw new LarkCodeError("ChatGPT didn't allow LarkCode to stay signed in. Try again.");
  const expiresAt = new Date(now().getTime() + reply.expires_in * 1000).toISOString();
  return { accessToken: reply.access_token, refreshToken, expiresAt };
}

/** The issued client id from the browser's answer. @throws LarkCodeError when the sign-in was refused. */
function checkedClientId(answer: URLSearchParams, previous: ChatGptIdentity | undefined): string {
  const error = answer.get("error");
  if (error === "access_denied") throw new LarkCodeError("The ChatGPT sign-in was declined.");
  if (error !== null || !answer.get("code")) {
    const hint = previous ? " If it keeps failing, choose to use a different account to connect afresh." : "";
    throw new LarkCodeError(`ChatGPT didn't complete the sign-in (${error ?? "no code"}). Try again.${hint}`);
  }
  const issued = answer.get("client_id");
  if (previous) {
    if (issued !== null && issued !== previous.clientId) {
      throw new LarkCodeError("ChatGPT answered for a different connection. Try again.");
    }
    return previous.clientId;
  }
  if (!issued || issued === NEW_CLIENT_ID) throw new LarkCodeError("ChatGPT didn't register LarkCode. Try again.");
  return issued;
}

async function requestTokens(
  form: Record<string, string>,
  options: OAuthOptions,
): Promise<z.infer<typeof TokenReplySchema>> {
  const response = await callOpenAi(TOKEN_URL, options, new URLSearchParams(form));
  const json: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const code = oauthErrorCode(json);
    if (form.grant_type === "refresh_token" && code !== undefined && ENDED_CODES.has(code)) {
      throw new ChatGptSessionEndedError("Your ChatGPT sign-in has ended.");
    }
    throw new LarkCodeError(`ChatGPT refused the sign-in (${code ?? `HTTP ${response.status}`}). Try again.`);
  }
  const parsed = TokenReplySchema.safeParse(json);
  // The reply holds tokens, so say nothing of what was in it.
  if (!parsed.success) throw new LarkCodeError("ChatGPT's sign-in reply wasn't what LarkCode expected. Try again.");
  return parsed.data;
}

/** The code in OpenAI's error reply: `{ error: "code" }` or `{ error: { code } }`. */
function oauthErrorCode(json: unknown): string | undefined {
  const parsed = z.object({ error: z.union([z.string(), z.object({ code: z.string() })]) }).safeParse(json);
  if (!parsed.success) return undefined;
  const code = typeof parsed.data.error === "string" ? parsed.data.error : parsed.data.error.code;
  return /^[\w.-]{1,80}$/.test(code) ? code : undefined;
}

/** Checks the ID token's signature and claims, as OpenID Connect asks, and returns who it is for. */
async function verifyIdToken(
  idToken: string,
  expected: { clientId: string; nonce: string },
  options: OAuthOptions,
): Promise<z.infer<typeof IdTokenSchema>> {
  const invalid = () => new LarkCodeError("ChatGPT's proof of who signed in didn't check out. Try again.");
  const [header = "", payload = "", signature = "", ...extra] = idToken.split(".");
  const parsedHeader = JwtHeaderSchema.safeParse(decodePart(header));
  const claims = IdTokenSchema.safeParse(decodePart(payload));
  if (extra.length > 0 || !parsedHeader.success || !claims.success) throw invalid();

  const { alg, kid } = parsedHeader.data;
  const { jwks_uri } = await discover(options);
  const response = await callOpenAi(jwks_uri, options);
  const jwks = JwksSchema.safeParse(await response.json().catch(() => undefined));
  if (!response.ok || !jwks.success) throw new LarkCodeError("ChatGPT's sign-in keys couldn't be read. Try again.");
  const kty = alg === "RS256" ? "RSA" : "EC";
  const jwk = jwks.data.keys.find((key) => key.kid === kid && key.kty === kty);
  if (!jwk || !hasValidSignature(`${header}.${payload}`, signature, jwk as JsonWebKey)) throw invalid();

  const { iss, aud, exp, nonce } = claims.data;
  const audiences = typeof aud === "string" ? [aud] : aud;
  const nowMs = (options.now?.() ?? new Date()).getTime();
  const isCurrent = exp * 1000 + CLOCK_SKEW_MS > nowMs;
  if (iss !== ISSUER || !audiences.includes(expected.clientId) || nonce !== expected.nonce || !isCurrent) {
    throw invalid();
  }
  return claims.data;
}

function hasValidSignature(signed: string, signature: string, jwk: JsonWebKey): boolean {
  try {
    const key = createPublicKey({ key: jwk, format: "jwk" });
    // JWTs carry an ES256 signature as its two raw numbers; RSA ignores the setting.
    return verify(
      "sha256",
      Buffer.from(signed),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    );
  } catch {
    // A key Node can't read can't have made a signature we accept.
    return false;
  }
}

function decodePart(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    // Not JSON: the schema check that follows reports it.
    return undefined;
  }
}

/** OpenAI's signing-key and sign-out addresses, which must be on its own sign-in server. */
async function discover(options: OAuthOptions): Promise<z.infer<typeof DiscoverySchema>> {
  const response = await callOpenAi(DISCOVERY_URL, options);
  const parsed = DiscoverySchema.safeParse(await response.json().catch(() => undefined));
  if (!response.ok || !parsed.success || !Object.values(parsed.data).every((url) => new URL(url).origin === ISSUER)) {
    throw new LarkCodeError("ChatGPT's sign-in service isn't answering properly. Try again shortly.");
  }
  return parsed.data;
}

async function callOpenAi(url: string, options: OAuthOptions, form?: URLSearchParams): Promise<Response> {
  try {
    return await (options.fetch ?? fetch)(url, {
      ...(form ? { method: "POST", body: form.toString() } : {}),
      headers: {
        accept: "application/json",
        ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new LarkCodeError(`Couldn't reach ChatGPT's sign-in service: ${errorMessage(err)}`, { cause: err });
  }
}

/** A server on this computer that waits for the browser to come back from OpenAI's sign-in page. */
interface CallbackListener {
  redirectUri: string;
  /** Resolves with the query OpenAI sent back. */
  wait(signal?: AbortSignal): Promise<URLSearchParams>;
  close(): void;
}

async function listenForCallback(state: string): Promise<CallbackListener> {
  let resolve: (answer: URLSearchParams) => void = () => {};
  const answer = new Promise<URLSearchParams>((done) => {
    resolve = done;
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const isAnswer = request.method === "GET" && url.pathname === CALLBACK_PATH && hasState(url.searchParams, state);
    const isDone = isAnswer && !url.searchParams.has("error");
    response.writeHead(isAnswer ? 200 : 404, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      connection: "close",
    });
    // Anything without this sign-in's state (another page, an old tab) is ignored, and the wait goes on.
    const text = !isAnswer
      ? "Not found."
      : isDone
        ? "You can close this tab and go back to LarkCode."
        : "The sign-in didn't finish. Go back to LarkCode to try again.";
    response.end(`<!doctype html><meta charset="utf-8"><title>LarkCode</title><p>${text}</p>`);
    if (isAnswer) resolve(url.searchParams);
  });
  const port = await listen(server);
  return {
    redirectUri: `http://127.0.0.1:${port}${CALLBACK_PATH}`,
    wait: (signal) => {
      const timeout = AbortSignal.timeout(SIGN_IN_TIMEOUT_MS);
      const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
      return new Promise((done, fail) => {
        const onStop = () =>
          fail(
            new LarkCodeError(
              signal?.aborted ? "The ChatGPT sign-in was cancelled." : "The ChatGPT sign-in took too long. Try again.",
            ),
          );
        if (stop.aborted) return onStop();
        stop.addEventListener("abort", onStop, { once: true });
        void answer.then(done);
      });
    },
    close: () => {
      server.close();
      // Browsers hold spare connections open, which would keep a finished CLI command from exiting.
      setTimeout(() => server.closeAllConnections(), 500).unref();
    },
  };
}

function hasState(query: URLSearchParams, state: string): boolean {
  const given = Buffer.from(query.get("state") ?? "");
  const wanted = Buffer.from(state);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/** Listens on any free port, for this computer only, and returns the port. */
function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", (err) =>
      reject(new LarkCodeError(`Couldn't start the sign-in: ${errorMessage(err)}`, { cause: err })),
    );
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") reject(new Error("the sign-in server has no port"));
      else resolve(address.port);
    });
  });
}

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}
