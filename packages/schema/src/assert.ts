/** Marks a switch as exhaustive: adding a union member without handling it becomes a compile error. */
export function assertNever(value: never): never {
  throw new Error(`Unhandled variant: ${JSON.stringify(value)}`);
}
