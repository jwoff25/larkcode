import type { z } from "zod";

/**
 * `schema.safeParse(value)`, but keys the schema doesn't know are dropped rather than refused when they are all that is
 * wrong. Models like to add a remark of their own, and asking for the whole answer again to lose it helps nobody. When
 * something else is wrong too the result is the first one, unknown keys and all: one may be a misspelled field.
 */
export function parseLeniently<T>(schema: z.ZodType<T>, value: unknown): z.ZodSafeParseResult<T> {
  const result = schema.safeParse(value);
  if (result.success) return result;
  const unknown = result.error.issues.flatMap((issue) =>
    issue.code === "unrecognized_keys" ? [{ path: issue.path, keys: issue.keys }] : [],
  );
  if (unknown.length === 0) return result;
  const trimmed: unknown = structuredClone(value);
  for (const { path, keys } of unknown) {
    const holder = path.reduce<unknown>((at, key) => (isRecord(at) ? at[key as string] : undefined), trimmed);
    if (isRecord(holder)) for (const key of keys) delete holder[key];
  }
  const again = schema.safeParse(trimmed);
  return again.success ? again : result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
