import { createHash } from "node:crypto";
import {
  estimateMessageTokens,
  estimateSchemaTokens,
  estimateTokens,
  type Message,
  type ModelProvider,
} from "@larkcode/providers";
import type { Role } from "@larkcode/schema";
import { modelName, narrate } from "./activity.js";
import { summarize } from "./compaction.js";
import { promptRoom } from "./context-window.js";
import { fitDesignCode } from "./design-code.js";
import { LarkCodeError } from "./errors.js";
import type { RolePrompt } from "./role-call.js";

/** The input fields that are summarized when a prompt doesn't fit, and what each is called. */
const DESIGN_FIELDS = { spec: "High Level Design", lld: "Low Level Design" } as const;
type DesignField = keyof typeof DESIGN_FIELDS;

/** A design shorter than this is never summarized: it would save too little to be worth the detail lost. */
const MIN_DESIGN_TOKENS = 1_500;

/** The shortest summary asked for, as a share of the design. */
const MIN_SUMMARY_SHARE = 0.2;

/**
 * Designs already summarized, by model, length and text: a step sends the same design with every call (each retry of a
 * chunk, each part of a plan), and writing its summary again each time would be slow and could come out different.
 * Only the latest `MAX_SAVED_SUMMARIES` are kept.
 */
const savedSummaries = new Map<string, string>();
const MAX_SAVED_SUMMARIES = 32;

/** Options for `fitInput`. */
export interface FitInputOptions {
  /** Tokens to leave for what the role looks up with tools (see `ProjectExplorer.expectedTokens`). */
  lookupTokens?: number;
  signal?: AbortSignal;
}

/**
 * `input`, with its designs (the string fields `spec` and `lld`) summarized by the role's own model as far as it takes
 * for the prompt to fit the model's context window, then without the mocks there is still no room for. Unchanged when it fits, and when there is nothing to shorten or the
 * summary fails: the request is then sent as it is.
 */
export async function fitInput<TInput>(
  provider: ModelProvider,
  prompt: RolePrompt<TInput, unknown>,
  input: TInput,
  { lookupTokens = 0, signal }: FitInputOptions = {},
): Promise<TInput> {
  const room = (await promptRoom(provider)) - lookupTokens;
  const excess = (messages: readonly Message[]) =>
    estimateTokens(prompt.system) + estimateSchemaTokens(prompt.schema) + estimateMessageTokens(messages) - room;
  let fitted = input;
  for (const { field, text } of designsOf(input)) {
    const over = excess(prompt.render(fitted));
    if (over <= 0) return fitted;
    const tokens = estimateTokens(text);
    const maxTokens = Math.floor(Math.max(tokens * MIN_SUMMARY_SHARE, tokens - over));
    try {
      const summary = await designSummary({ provider, role: prompt.role, field, text, maxTokens, signal });
      fitted = { ...fitted, [field]: summary };
    } catch (err) {
      if (signal?.aborted || !(err instanceof LarkCodeError)) throw err;
      narrate(`I couldn't summarize the ${DESIGN_FIELDS[field]}, so I'm sending all of it. ${err.message}`);
    }
  }
  return fitDesignCodeInput(fitted, excess(prompt.render(fitted)));
}

/**
 * `input` with whole mocks taken out of its design code (the string field `designCode`) when it is still `over` tokens
 * too long. Design code is never summarized: a model can only carry over exact values it can see.
 */
function fitDesignCodeInput<TInput>(input: TInput, over: number): TInput {
  if (over <= 0 || typeof input !== "object" || input === null) return input;
  const { designCode } = input as { designCode?: unknown };
  if (typeof designCode !== "string" || designCode === "") return input;
  const fitted = fitDesignCode(designCode, estimateTokens(designCode) - over);
  narrate(
    `The model's context window has no room for ${fitted.dropped.length === 1 ? "one mock" : `${fitted.dropped.length} mocks`} ` +
      `(${fitted.dropped.join(", ")}), so this request leaves ${fitted.dropped.length === 1 ? "it" : "them"} out and the ` +
      "design may not be followed exactly. A model with a larger context window avoids this.",
  );
  return { ...input, designCode: fitted.designCode };
}

/** The designs in a role's input worth summarizing, longest first. */
function designsOf(input: unknown): { field: DesignField; text: string }[] {
  if (typeof input !== "object" || input === null) return [];
  const { spec, lld } = input as Partial<Record<DesignField, unknown>>;
  return [
    { field: "spec" as const, text: spec },
    { field: "lld" as const, text: lld },
  ]
    .flatMap(({ field, text }) =>
      typeof text === "string" && estimateTokens(text) >= MIN_DESIGN_TOKENS ? [{ field, text }] : [],
    )
    .sort((a, b) => b.text.length - a.text.length);
}

async function designSummary(request: {
  provider: ModelProvider;
  role: Role;
  field: DesignField;
  text: string;
  maxTokens: number;
  signal: AbortSignal | undefined;
}): Promise<string> {
  const { provider, role, field, text, maxTokens, signal } = request;
  const name = DESIGN_FIELDS[field];
  const key = createHash("sha256")
    .update(JSON.stringify([provider.id, field, text]))
    .digest("hex");
  const saved = savedSummaries.get(key);
  // A shorter one than asked for still fits.
  if (saved !== undefined && estimateTokens(saved) <= maxTokens + SUMMARY_NOTE_TOKENS) return saved;
  narrate(
    `The ${name} is too long for ${modelName(provider.id)}'s context window with everything else in this request, so ` +
      "I'm giving it a summary. The full design stays as it is.",
  );
  const summary = await summarize({
    provider,
    role,
    what: `the ${name} of a software project`,
    text,
    maxTokens,
    signal,
  });
  const noted = `(Summarized from the full ${name} to fit your context window.)\n\n${summary}`;
  savedSummaries.delete(key);
  savedSummaries.set(key, noted);
  const oldest = savedSummaries.keys().next().value;
  if (savedSummaries.size > MAX_SAVED_SUMMARIES && oldest !== undefined) savedSummaries.delete(oldest);
  return noted;
}

/** Slack for the note at the top of a summary and the mark where one was cut. */
const SUMMARY_NOTE_TOKENS = 60;
