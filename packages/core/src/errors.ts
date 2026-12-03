/** An error a user can act on, such as `.harness/` already existing. Clients print the message without a stack. */
export class LarkCodeError extends Error {
  override name = "LarkCodeError";
}

/** A `.harness/` file failed to parse or validate. */
export class HarnessValidationError extends LarkCodeError {
  override name = "HarnessValidationError";
  constructor(
    readonly file: string,
    readonly details: string,
    options?: ErrorOptions,
  ) {
    super(`${file} is invalid:\n${details}`, options);
  }
}

/** The message of any thrown value, for wrapping errors whose type we don't control. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** True when `err` is a Node system error with the given `code`, such as `ENOENT`. */
export function hasErrorCode(err: unknown, code: string): boolean {
  return err instanceof Error && "code" in err && err.code === code;
}
