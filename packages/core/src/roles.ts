import {
  type CreateProviderOptions,
  createProvider,
  generateObject,
  type Message,
  type MessageImage,
  type ModelProvider,
  type ObjectResponse,
  ProviderConfigError,
  ProviderRequestError,
  StructuredOutputError,
  withPerCallText,
} from "@larkcode/providers";
import type { Config, ModelRef, Role } from "@larkcode/schema";
import type { z } from "zod";
import { reportingCalls } from "./activity.js";
import { ChatGptAccount, defaultChatGptFile } from "./chatgpt-account.js";
import { type EndpointTrust, gateProvider, keyedEndpoint } from "./endpoint-trust.js";
import { LarkCodeError } from "./errors.js";
import { type ExploreOutput, ExploreOutputSchema, type ProjectExplorer } from "./project-tools.js";

/** One model role's prompt: its instructions, how its input becomes messages, and the schema its output must match. */
export interface RolePrompt<TInput, TOutput> {
  role: Role;
  /** Short identifier for the output, such as `plan`. Some APIs show it to the model. */
  name: string;
  system: string;
  schema: z.ZodType<TOutput>;
  render(input: TInput): Message[];
}

/**
 * Added to every role's instructions. Thinking models (Qwen, DeepSeek) otherwise reason in circles ("wait, but...",
 * "actually...") for minutes before they answer, which made planning and chunking slow.
 */
export const DECISIVE_THINKING_RULE =
  "Think efficiently. Everything you need is in this request: work from it, and don't speculate about files or " +
  "output you can't see. Decide each question once, from the facts given, and move on; don't reopen a decision " +
  "you have made unless a fact here contradicts it. Once you know what to answer, stop thinking and answer.";

/**
 * Added after a role's request while it looks at the project, so it doesn't try to answer early. It goes in the
 * request rather than the system prompt, which stays the same as the answer's so the prompt cache covers both.
 */
const EXPLORE_NOTE =
  "Right now you are only looking at the project before you answer: reply with the tools you want, and you answer " +
  "in the next request.";

/** Attempts at a valid tools list: exploring is optional, so a model that keeps failing it answers without. */
const EXPLORE_ATTEMPTS = 2;

/** Per-call options for `runRole`. */
export interface RunRoleOptions {
  signal?: AbortSignal;
  /** Total attempts at valid output; see `generateObject`. */
  maxAttempts?: number;
  /** Images the user attached, sent with the prompt's last user message. */
  images?: readonly MessageImage[];
  /**
   * Lets the model look at project files before it answers (see `ProjectExplorer`), and shows it what it found. The
   * answer itself is still one validated call.
   */
  explorer?: ProjectExplorer;
}

/**
 * Runs a role prompt on a provider and returns its schema-validated output. Every role goes through this, so every
 * provider gets the same validate-and-retry behaviour.
 * @throws LarkCodeError when the call fails or the model never produces valid output.
 */
export async function runRole<TInput, TOutput>(
  provider: ModelProvider,
  prompt: RolePrompt<TInput, TOutput>,
  input: TInput,
  options: RunRoleOptions = {},
): Promise<ObjectResponse<TOutput>> {
  const { explorer } = options;
  let messages = prompt.render(input);
  if (explorer) {
    if (explorer.shouldExplore(prompt.role)) {
      try {
        await explorer.explore(
          async (exploreMessages) => {
            const explorePrompt: RolePrompt<null, ExploreOutput> = {
              role: prompt.role,
              name: "explore",
              system: prompt.system,
              schema: ExploreOutputSchema,
              render: () => withPerCallText(exploreMessages, EXPLORE_NOTE),
            };
            return (
              await runRole(provider, explorePrompt, null, { signal: options.signal, maxAttempts: EXPLORE_ATTEMPTS })
            ).value;
          },
          { role: prompt.role, messages },
        );
      } catch (err) {
        // A model that can't produce the tools list can still answer from the request alone, as before tools.
        if (!(err instanceof LarkCodeError && err.cause instanceof StructuredOutputError)) throw err;
      }
    }
    messages = explorer.withFindings(messages);
  }
  try {
    return await generateObject(reportingCalls(provider, prompt.role), {
      name: prompt.name,
      schema: prompt.schema,
      system: `${prompt.system}\n\n${DECISIVE_THINKING_RULE}`,
      messages: withImages(messages, options.images ?? []),
      maxAttempts: options.maxAttempts,
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof ProviderRequestError || err instanceof StructuredOutputError) {
      const imageHint =
        err instanceof ProviderRequestError && (options.images?.length ?? 0) > 0
          ? " The message had images attached: if this model can't read images, choose one that can for the " +
            `${prompt.role} role in Settings, or send the message without them.`
          : "";
      throw new LarkCodeError(`The ${prompt.role} model failed. ${err.message}${imageHint}`, { cause: err });
    }
    throw err;
  }
}

/** `messages` with `images` added to the last user message, which is the one that carries the user's request. */
export function withImages(messages: readonly Message[], images: readonly MessageImage[]): Message[] {
  if (images.length === 0) return [...messages];
  const last = messages.findLastIndex((m) => m.role === "user");
  if (last === -1) throw new Error("withImages: the prompt has no user message to attach the images to");
  return messages.map((m, i) => (i === last ? { ...m, images: [...(m.images ?? []), ...images] } : m));
}

/** How providers are built from the config: where keys come from, and who allows custom endpoints. */
export interface RoleProviderOptions extends CreateProviderOptions {
  /** Consulted before a key is sent to a `baseUrl` other than the provider's own (see `endpointTrust`). */
  trust: EndpointTrust;
}

/**
 * The provider `.harness/config.json` assigns to `role`.
 * @throws LarkCodeError when no model is set for the role or its API key is missing.
 */
export function providerForRole(config: Config, role: Role, options: RoleProviderOptions): ModelProvider {
  const ref = config.models[role];
  if (!ref) {
    throw new LarkCodeError(
      `No model is set for the ${role} role. Run "larkcode models anthropic" (or another provider, such as openai, deepseek or ollama) to use ` +
        `one provider for every role, choose models in the desktop app's Settings, or add one under "models" in ` +
        `.harness/config.json.`,
    );
  }
  return createProviderOrExplain(withRoleThinking(ref, role), options);
}

/** Roles whose output is prose or questions about code already written, so thinking first buys little. */
const ROLES_WITHOUT_THINKING: ReadonlySet<Role> = new Set(["explainer", "quizmaster"]);

/**
 * `ref` with thinking off for the explainer and quizmaster, on models where it can be switched off and the config
 * doesn't ask for it (`thinking`, or a Qwen `thinkingBudget`). Their thinking was most of their output tokens, and output costs several times what input does.
 */
export function withRoleThinking(ref: ModelRef, role: Role): ModelRef {
  if (!ROLES_WITHOUT_THINKING.has(role)) return ref;
  switch (ref.provider) {
    case "deepseek":
      return ref.thinking === undefined ? { ...ref, thinking: false } : ref;
    case "qwen":
    case "alibaba-token-plan":
      // A thinking budget set for the role asks for thinking.
      return ref.thinking === undefined && ref.thinkingBudget === undefined ? { ...ref, thinking: false } : ref;
    default:
      return ref;
  }
}

/**
 * `createProvider`, with configuration problems turned into user-facing `LarkCodeError`s. A `chatgpt` model uses the
 * sign-in in the user's LarkCode folder unless the options bring their own. A provider that would send
 * a key to a custom endpoint first checks `options.trust`, on its first request.
 */
export function createProviderOrExplain(ref: ModelRef, options: RoleProviderOptions): ModelProvider {
  try {
    const provider = createProvider(ref, {
      chatGptToken: (request) =>
        new ChatGptAccount(defaultChatGptFile(options.env), { fetch: options.fetch }).accessToken(request),
      ...options,
    });
    const endpoint = keyedEndpoint(ref, options.env);
    return endpoint ? gateProvider(provider, endpoint, options.trust) : provider;
  } catch (err) {
    if (err instanceof ProviderConfigError) throw new LarkCodeError(err.message, { cause: err });
    throw err;
  }
}
