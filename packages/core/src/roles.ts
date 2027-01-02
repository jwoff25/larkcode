import { t, textOf } from "@larkcode/i18n";
import {
  type CreateProviderOptions,
  createProvider,
  isSelfPaced,
  type ModelProvider,
  type ObjectResponse,
  ProviderConfigError,
  StructuredOutputError,
  withPerCallText,
} from "@larkcode/providers";
import { type Config, type ModelRef, ROLE_LABELS, type Role } from "@larkcode/schema";
import { ChatGptAccount, defaultChatGptFile } from "./chatgpt-account.js";
import { promptAllowance, windowScale } from "./context-window.js";
import { type EndpointTrust, gateProvider, keyedEndpoint } from "./endpoint-trust.js";
import { LarkCodeError } from "./errors.js";
import { type ExploreOutput, ExploreOutputSchema, type ProjectExplorer } from "./project-tools.js";
import { fitInput } from "./prompt-fit.js";
import { type CallRoleOptions, callRole, type RolePrompt } from "./role-call.js";

export { DECISIVE_THINKING_RULE, type RolePrompt, withImages } from "./role-call.js";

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
export interface RunRoleOptions extends CallRoleOptions {
  /**
   * Lets the model look at project files before it answers (see `ProjectExplorer`), and shows it what it found. The
   * answer itself is still one validated call.
   */
  explorer?: ProjectExplorer;
}

/**
 * Runs a role prompt on a provider and returns its schema-validated output. Every role goes through this, so every
 * provider gets the same validate-and-retry behaviour, and an input too long for the model's context window is made
 * to fit (see `fitInput`).
 * @throws LarkCodeError when the call fails or the model never produces valid output.
 */
export async function runRole<TInput, TOutput>(
  provider: ModelProvider,
  prompt: RolePrompt<TInput, TOutput>,
  input: TInput,
  options: RunRoleOptions = {},
): Promise<ObjectResponse<TOutput>> {
  const { explorer } = options;
  explorer?.limitOutput((await promptAllowance(provider)).lookups, windowScale(provider));
  let messages = prompt.render(
    await fitInput(provider, prompt, input, {
      lookupTokens: explorer?.expectedTokens(prompt.role),
      signal: options.signal,
    }),
  );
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
  return callRole(provider, prompt, messages, { ...options, draft: prompt.draftOf?.(input) });
}

/** How providers are built from the config: where keys come from, and who allows custom endpoints. */
export interface RoleProviderOptions extends CreateProviderOptions {
  /** Consulted before a key is sent to a `baseUrl` other than the provider's own (see `endpointTrust`). */
  trust: EndpointTrust;
}

/**
 * The provider `config.json` assigns to `role`.
 * @throws LarkCodeError when no model is set for the role or its API key is missing.
 */
export function providerForRole(config: Config, role: Role, options: RoleProviderOptions): ModelProvider {
  const ref = config.models[role];
  if (!ref) {
    throw new LarkCodeError(
      t`No model is set for the ${textOf(ROLE_LABELS[role])} role. Run "larkcode models anthropic" (or another provider, such as openai, deepseek or ollama) to use one provider for every role, choose models in the desktop app's Settings, or add one under "models" in the project's config.json.`,
    );
  }
  return createProviderOrExplain(withRoleThinking(ref, role), options);
}

/** Roles whose output is prose or questions about code already written, so thinking first buys little. */
const ROLES_WITHOUT_THINKING: ReadonlySet<Role> = new Set(["explainer", "quizmaster"]);

/**
 * `ref` with thinking off, or as low as it goes, for the explainer and quizmaster, unless its model paces itself or the
 * config asks for thinking (`thinking`, `effort`, or a Qwen `thinkingBudget`). Their thinking was most of their output
 * tokens, and output costs several times what input does.
 */
export function withRoleThinking(ref: ModelRef, role: Role): ModelRef {
  if (!ROLES_WITHOUT_THINKING.has(role) || isSelfPaced(ref) || ref.effort !== undefined) return ref;
  switch (ref.provider) {
    case "anthropic":
    case "openai":
    case "chatgpt":
    case "google":
      return ref;
    case "qwen":
    case "alibaba-token-plan":
      return ref.thinking === undefined && ref.thinkingBudget === undefined ? { ...ref, thinking: false } : ref;
    default:
      return ref.thinking === undefined ? { ...ref, thinking: false } : ref;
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
