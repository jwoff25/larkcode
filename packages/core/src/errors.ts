import { t } from "@larkcode/i18n";

/** An error a user can act on, such as LarkCode's state already existing. Clients print the message without a stack. */
export class LarkCodeError extends Error {
  override name = "LarkCodeError";
}

/** A state file failed to parse or validate. */
export class HarnessValidationError extends LarkCodeError {
  override name = "HarnessValidationError";
  constructor(
    readonly file: string,
    readonly details: string,
    options?: ErrorOptions,
  ) {
    super(t`${file} is invalid:\n${details}`, options);
  }
}

/** A command couldn't be started at all: its program isn't installed or isn't on PATH. */
export class CommandNotStartedError extends LarkCodeError {
  override name = "CommandNotStartedError";
}

/** The message of any thrown value, for wrapping errors whose type we don't control. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** True when `err` is a Node system error with the given `code`, such as `ENOENT`. */
export function hasErrorCode(err: unknown, code: string): boolean {
  return err instanceof Error && "code" in err && err.code === code;
}
