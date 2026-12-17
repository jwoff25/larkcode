import {
  type CreateProviderOptions,
  createProvider,
  generateObject,
  type Message,
  type ModelProvider,
  type ObjectResponse,
  ProviderConfigError,
  ProviderRequestError,
  StructuredOutputError,
} from "@larkcode/providers";
import type { Config, ModelRef, Role } from "@larkcode/schema";
import type { z } from "zod";
import { type EndpointTrust, gateProvider, keyedEndpoint } from "./endpoint-trust.js";
import { LarkCodeError } from "./errors.js";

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

/** Per-call options for `runRole`. */
export interface RunRoleOptions {
  signal?: AbortSignal;
  /** Total attempts at valid output; see `generateObject`. */
  maxAttempts?: number;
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
  try {
    return await generateObject(provider, {
      name: prompt.name,
      schema: prompt.schema,
      system: `${prompt.system}\n\n${DECISIVE_THINKING_RULE}`,
      messages: prompt.render(input),
      maxAttempts: options.maxAttempts,
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof ProviderRequestError || err instanceof StructuredOutputError) {
      throw new LarkCodeError(`The ${prompt.role} model failed. ${err.message}`, { cause: err });
    }
    throw err;
  }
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
  return createProviderOrExplain(ref, options);
}

/**
 * `createProvider`, with configuration problems turned into user-facing `LarkCodeError`s. A provider that would send
 * a key to a custom endpoint first checks `options.trust`, on its first request.
 */
export function createProviderOrExplain(ref: ModelRef, options: RoleProviderOptions): ModelProvider {
  try {
    const provider = createProvider(ref, options);
    const endpoint = keyedEndpoint(ref, options.env);
    return endpoint ? gateProvider(provider, endpoint, options.trust) : provider;
  } catch (err) {
    if (err instanceof ProviderConfigError) throw new LarkCodeError(err.message, { cause: err });
    throw err;
  }
}
