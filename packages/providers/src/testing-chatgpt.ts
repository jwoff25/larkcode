import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { CHATGPT_API_URL } from "./chatgpt.js";
import type { RecordedRequest } from "./testing.js";

const ISSUER = "https://auth.openai.com";

/** What a `fakeChatGpt` does differently from a sign-in that works. */
export interface FakeChatGptOptions {
  scope?: string;
  /** Changes the ID token's claims. */
  claims?: Record<string, unknown>;
  /** Signs the ID token with a key other than the published one. */
  hasWrongSignature?: boolean;
  /** Refuses this many sign-in codes before taking one. */
  refusedCodes?: number;
  /** Answers every renewal with this error code. */
  refreshError?: string;
  /** Answers sign-outs with this HTTP status. */
  revokeStatus?: number;
  /** Answers model requests; the default completes with "ok". */
  respond?: (request: RecordedRequest) => Response;
}

/** The Responses API's stream for a finished reply. */
export function responsesStream(text: string, options: { isCutOff?: boolean } = {}): Response {
  const item = { id: "msg_1", type: "message", role: "assistant", status: "completed" };
  const events = [
    { type: "response.created", response: { id: "resp_1", created_at: 0, model: "gpt-test" } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
    { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item: { ...item, content: [] } },
    { type: "response.completed", response: { id: "resp_1", usage: { input_tokens: 5, output_tokens: 2 } } },
  ];
  return eventStream(options.isCutOff ? events.slice(0, -2) : events);
}

/** Server-sent events, as the Responses API streams them. */
export function eventStream(events: readonly { type: string }[]): Response {
  const text = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(text, { headers: { "content-type": "text/event-stream" } });
}

/**
 * OpenAI's sign-in and API for one ChatGPT account: a `fetch`, and an `openBrowser` that signs in like a user
 * clicking through, by calling back the address the sign-in listens on.
 */
export function fakeChatGpt(options: FakeChatGptOptions = {}): {
  fetch: typeof globalThis.fetch;
  openBrowser: (url: string) => Promise<void>;
  requests: RecordedRequest[];
  /** The sign-in pages opened. */
  pages: URL[];
  /** What the browser tab showed at the end of each sign-in. */
  tabs: string[];
  /** Access tokens the API refuses. */
  refused: Set<string>;
} {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const requests: RecordedRequest[] = [];
  const pages: URL[] = [];
  const tabs: string[] = [];
  const refused = new Set<string>();
  let issued = 0;
  let codesToRefuse = options.refusedCodes ?? 0;

  const idToken = (clientId: string): string => {
    const page = pages.at(-1);
    const claims = {
      iss: ISSUER,
      aud: clientId,
      // Far off, as tests move their clock forward.
      exp: Math.floor(Date.now() / 1000) + 10 * 365 * 86_400,
      sub: "user-1",
      email: "jo@example.com",
      nonce: page?.searchParams.get("nonce"),
      ...options.claims,
    };
    const signed = [{ alg: "RS256", kid: "key-1" }, claims]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
      .join(".");
    const key = options.hasWrongSignature ? other.privateKey : privateKey;
    return `${signed}.${sign("sha256", Buffer.from(signed), key).toString("base64url")}`;
  };

  const token = (form: URLSearchParams): Response => {
    if (form.get("grant_type") === "refresh_token" && options.refreshError) {
      return Response.json({ error: options.refreshError }, { status: 400 });
    }
    if (form.get("grant_type") === "authorization_code") {
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      const isPkceValid = challenge === pages.at(-1)?.searchParams.get("code_challenge");
      const isRefused = codesToRefuse > 0;
      codesToRefuse -= 1;
      if (!isPkceValid || isRefused) return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    issued += 1;
    return Response.json({
      access_token: `access-${issued}`,
      refresh_token: `refresh-${issued}`,
      id_token: idToken(form.get("client_id") ?? ""),
      expires_in: 3600,
      scope: options.scope ?? "openid email offline_access resource.invoke chatgpt.tokens.use.direct",
    });
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const text = typeof init?.body === "string" ? init.body : "";
    const isForm = headers.get("content-type") === "application/x-www-form-urlencoded";
    const form = new URLSearchParams(isForm ? text : "");
    const body = isForm ? Object.fromEntries(form) : text === "" ? undefined : JSON.parse(text);
    const request = { url, headers, body };
    requests.push(request);
    if (url.startsWith(CHATGPT_API_URL) && refused.has(headers.get("authorization")?.replace("Bearer ", "") ?? "")) {
      return Response.json({ detail: "unauthorized" }, { status: 401 });
    }
    switch (url) {
      case `${ISSUER}/.well-known/openid-configuration`:
        return Response.json({ jwks_uri: `${ISSUER}/jwks`, revocation_endpoint: `${ISSUER}/revoke` });
      case `${ISSUER}/jwks`:
        return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "key-1" }] });
      case `${ISSUER}/api/accounts/oauth/token`:
        return token(form);
      case `${ISSUER}/revoke`:
        return new Response(null, { status: options.revokeStatus ?? 200 });
      case `${CHATGPT_API_URL}/models`:
        return Response.json({
          models: [
            { slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" },
            { slug: "gpt-internal", display_name: "Internal", visibility: "hide" },
          ],
        });
      case `${CHATGPT_API_URL}/responses`:
        return options.respond?.(request) ?? responsesStream("ok");
      default:
        return Response.json({ error: `fakeChatGpt: unknown address ${url}` }, { status: 404 });
    }
  };

  /** The user signing in on the page at `url`, then the browser following where the app sends it. */
  const openBrowser = async (url: string): Promise<void> => {
    const page = new URL(url);
    pages.push(page);
    const back = new URL(page.searchParams.get("redirect_uri") ?? "");
    back.searchParams.set("state", page.searchParams.get("state") ?? "");
    back.searchParams.set("code", "code-1");
    if (page.searchParams.get("client_id") === "dynamic_agent_client") {
      back.searchParams.set("client_id", `client-${pages.length}`);
    }
    const answer = await globalThis.fetch(back, { redirect: "manual" });
    const next = answer.headers.get("location");
    if (next !== null) return openBrowser(next);
    tabs.push(await answer.text());
  };
  return { fetch, openBrowser, requests, pages, tabs, refused };
}
