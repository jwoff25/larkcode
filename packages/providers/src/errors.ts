import { t } from "@larkcode/i18n";

/** A provider can't be created from its config, for example because its API key variable is unset. */
export class ProviderConfigError extends Error {
  override name = "ProviderConfigError";
}

/** A model API call failed, timed out or was aborted. `cause` holds the underlying error. */
export class ProviderRequestError extends Error {
  override name = "ProviderRequestError";
  constructor(
    readonly providerId: string,
    message: string,
    options?: ErrorOptions & { isRefused?: boolean; hasStalled?: boolean; hasBrokenOff?: boolean },
  ) {
    super(`${providerId}: ${message}`, options);
    this.isRefused = options?.isRefused ?? false;
    this.hasStalled = options?.hasStalled ?? false;
    this.hasBrokenOff = options?.hasBrokenOff ?? false;
  }

  /** True when the API turned this request down as it is (a feature the model lacks, say), so sending it again is no use. */
  readonly isRefused: boolean;

  /** True when the model went silent until the time limit, so the same request may well work a second time. */
  readonly hasStalled: boolean;

  /** True when the server or the connection failed after the reply had begun, which the SDK doesn't try again. */
  readonly hasBrokenOff: boolean;
}

/** Why one attempt at structured output was rejected. */
export interface RejectedAttempt {
  /** The model's raw reply, kept so the failure can be inspected. */
  text: string;
  problem: string;
}

/** The model never produced output that matched the schema, even after feedback and retries. */
export class StructuredOutputError extends Error {
  override name = "StructuredOutputError";
  constructor(
    readonly providerId: string,
    readonly attempts: readonly RejectedAttempt[],
  ) {
    const last = attempts.at(-1)?.problem ?? t`no attempts were made`;
    super(t`${providerId} gave no valid output after ${attempts.length} attempt(s). Last problem: ${last}`);
  }
}

/** The message of any thrown value, for wrapping errors whose type we don't control. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
