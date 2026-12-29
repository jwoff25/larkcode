import type { z } from "zod";

/** Text limits in this range are for remarks and summaries: a longer one can lose its end. */
const CLIPPED_LIMITS = { min: 100, max: 4_000 };

type Issue = z.core.$ZodIssue;

/**
 * `schema.safeParse(value)`, but two faults that asking for the whole answer again wouldn't make better are put right
 * when they are all that is wrong: keys the schema doesn't know are dropped (models like to add a remark of their own),
 * and prose over its length limit is cut short. When something else is wrong too the result is the first one, with
 * every fault in it: an unknown key may be a misspelled field.
 */
export function parseLeniently<T>(schema: z.ZodType<T>, value: unknown): z.ZodSafeParseResult<T> {
  const result = schema.safeParse(value);
  if (result.success || !result.error.issues.some(isMendable)) return result;
  const mended: unknown = structuredClone(value);
  for (const issue of result.error.issues) mend(mended, issue);
  const again = schema.safeParse(mended);
  return again.success ? again : result;
}

function isMendable(issue: Issue): boolean {
  return issue.code === "unrecognized_keys" || issue.code === "too_big";
}

function mend(value: unknown, issue: Issue): void {
  if (issue.code === "unrecognized_keys") {
    const holder = at(value, issue.path);
    if (isRecord(holder)) for (const key of issue.keys) delete holder[key];
  } else if (issue.code === "too_big" && issue.origin === "string") {
    const holder = at(value, issue.path.slice(0, -1));
    const key = issue.path.at(-1) as string;
    const limit = Number(issue.maximum);
    const text = isRecord(holder) ? holder[key] : undefined;
    if (isRecord(holder) && typeof text === "string" && isProse(text, limit)) holder[key] = clipped(text, limit);
  }
}

/** Whether `text` reads as sentences rather than a path, an id or a file's contents. */
function isProse(text: string, limit: number): boolean {
  return limit >= CLIPPED_LIMITS.min && limit <= CLIPPED_LIMITS.max && /\s/.test(text.trim());
}

/** `text` within `limit` characters, ending at a word. */
function clipped(text: string, limit: number): string {
  const start = text.trim().slice(0, limit - 1);
  const end = start.search(/\s\S*$/);
  return `${(end > limit / 2 ? start.slice(0, end) : start).trimEnd()}…`;
}

function at(value: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce<unknown>((holder, key) => (isRecord(holder) ? holder[key as string] : undefined), value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
