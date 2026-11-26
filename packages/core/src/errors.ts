/** An error a user can act on, such as `.harness/` already existing. Clients print the message without a stack. */
export class StepwiseError extends Error {
  override name = "StepwiseError";
}

/** A `.harness/` file failed to parse or validate. */
export class HarnessValidationError extends StepwiseError {
  override name = "HarnessValidationError";
  constructor(
    readonly file: string,
    readonly details: string,
  ) {
    super(`${file} is invalid:\n${details}`);
  }
}
