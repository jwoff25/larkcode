import { z } from "zod";

/**
 * The shortest rejected reply (in characters) worth correcting in place. Anything shorter costs about as much to
 * correct as to write again.
 */
export const MIN_REPAIR_CHARS = 2_000;

/** More problems than this mean the reply is wrong as a whole, so it is written again. */
export const MAX_REPAIR_ISSUES = 25;

/** The shortest `find` that says by itself which text it was copied from. */
const MIN_TELLING_CHARS = 12;

/** The most of a value quoted next to the problem with it. */
const MAX_QUOTED_CHARS = 400;

/** Corrections to a JSON value: what a model sends instead of the whole value when most of it was right. */
export const RepairSchema = z.strictObject({
  changes: z
    .array(
      z.strictObject({
        /** Where, as a JSON Pointer: `/chunks/2/title`. `-` as the last part adds to the end of an array. */
        path: z.string(),
        action: z.enum(["set", "insert", "remove", "replace"]),
        /** For `replace`: the part of the text at `path` that changes, which must appear in it exactly once. */
        find: z.string().nullish(),
        /**
         * For `set` and `insert`, the new value, written as JSON: a string, so APIs that enforce a schema accept any
         * value. For `replace`, the text that goes in place of `find`.
         */
        value: z.string().nullish(),
      }),
    )
    .min(1),
});
export type Repair = z.infer<typeof RepairSchema>;
type Change = Repair["changes"][number];

const CHANGE_FIELDS: ReadonlySet<string> = new Set(["path", "action", "find", "value"]);

/**
 * The corrections in a reply, or undefined when it holds none. Takes the slips models make in them: a value written as
 * plain JSON rather than as JSON in a string, and a new entry's fields beside `path` rather than in `value`.
 */
export function readRepair(reply: unknown): Repair | undefined {
  if (!isRecord(reply) || !Array.isArray(reply.changes)) return undefined;
  const repair = RepairSchema.safeParse({ changes: reply.changes.map(tidyChange) });
  return repair.success ? repair.data : undefined;
}

function tidyChange(change: unknown): unknown {
  if (!isRecord(change)) return change;
  const known = Object.fromEntries(Object.entries(change).filter(([key]) => CHANGE_FIELDS.has(key)));
  if (change.action !== "set" && change.action !== "insert") return known;
  const beside = Object.fromEntries(Object.entries(change).filter(([key]) => !CHANGE_FIELDS.has(key)));
  if (Object.keys(beside).length > 0) {
    // Without a value, the fields beside it are the value; with an object, they belong in it.
    if (known.value === undefined) return { ...known, value: JSON.stringify(beside) };
    if (isRecord(known.value)) return { ...known, value: JSON.stringify({ ...known.value, ...beside }) };
  }
  if (known.value === undefined || known.value === null || typeof known.value === "string") return known;
  return { ...known, value: JSON.stringify(known.value) };
}

/** Tells the model how to send corrections, once it has been told what is wrong. */
export const REPAIR_INSTRUCTIONS =
  "Everything else in your answer is kept as it is, so don't write it again. Send only the corrections, as a single " +
  'JSON object and nothing else: {"changes": [{"path": ..., "action": ..., "find": ..., "value": ...}]}.\n' +
  '- path is a JSON Pointer to what changes, such as "/items/2/name". List positions count from 0, "/items/-" adds to ' +
  'the end of a list, and "" is the whole answer. Every path refers to your answer as it is now, before these ' +
  "corrections.\n" +
  '- action "set" puts value there, written as JSON inside a string: "\\"some text\\"", "12", "null" or ' +
  '"{\\"a\\": 1}".\n' +
  '- action "replace" changes part of a long text: find is copied exactly from the text at path, with enough around it ' +
  "to appear there only once, and value is the plain text to put in its place.\n" +
  '- action "insert" adds value, written the same way, to a list before the entry at path, which stays.\n' +
  '- action "remove" takes the field or list entry away; leave out find and value.\n' +
  "- Keep each correction as small as it can be: the wrong field, not the object around it.";

/**
 * `value` with a repair's changes made: those that move list entries last, from the end of each list. When some can't
 * be made, `value` has the others and `error` says which and why.
 */
export type RepairResult = { ok: true; value: unknown } | { ok: false; value: unknown; error: string };

/**
 * Applies `repair` to a copy of `value`. `reads` says how to take a `value` that reads as JSON but not as text, such
 * as `12`: as that number, or as the text "12" (models often forget the quotes inside the string). Pure.
 */
export function applyRepair(value: unknown, repair: Repair, reads: "json" | "text" = "json"): RepairResult {
  const root = { value: structuredClone(value) };
  const steps = repair.changes.map((change) => ({ change, parts: pointerParts(change.path) }));
  const movesEntries = ({ change }: (typeof steps)[number]) => change.action === "insert" || change.action === "remove";
  // Backwards, so every path still names the entry it did before the corrections. Reversing first keeps several
  // inserts at one place in the order given; where an entry is replaced by others, it goes before they come.
  const moves = steps
    .filter(movesEntries)
    .reverse()
    .sort(
      (a, b) =>
        comparePaths(b.parts, a.parts) || Number(a.change.action === "insert") - Number(b.change.action === "insert"),
    );
  const problems: string[] = [];
  for (const { change, parts } of [...steps.filter((step) => !movesEntries(step)), ...moves]) {
    const problem = applyChange(root, parts, change, reads);
    if (problem !== undefined) problems.push(`The correction to "${change.path}" can't be made: ${problem}`);
  }
  return problems.length === 0
    ? { ok: true, value: root.value }
    : { ok: false, value: root.value, error: problems.join("\n") };
}

function applyChange(
  root: { value: unknown },
  parts: readonly string[],
  change: Change,
  reads: "json" | "text",
): string | undefined {
  const parent = parts.length === 0 ? root : valueAt(root.value, parts.slice(0, -1));
  const key = parts.at(-1) ?? "value";
  if (change.action === "remove") return removeAt(parent, key);
  if (change.action === "insert") return insertAt(parent, key, readValue(change.value, reads));
  if (change.action === "set") return setAt(parent, key, readValue(change.value, reads));
  const find = change.find ?? "";
  // Models also say "replace" for a value they give whole.
  if (find === "" && change.value != null && valueAt(parent, [key]) !== undefined) {
    return setAt(parent, key, readValue(change.value, reads));
  }
  const elsewhere = holds(parent, key, find) ? undefined : onlyTextWith(root.value, parts, find);
  if (elsewhere !== undefined) return applyChange(root, elsewhere, change, reads);
  const text = valueAt(parent, [key]);
  if (typeof text !== "string") return "there is no text at that path";
  const start = find === "" ? -1 : text.indexOf(find);
  if (start === -1) return "its find text isn't there";
  if (text.includes(find, start + 1)) return "its find text is there more than once";
  return setAt(parent, key, text.slice(0, start) + (change.value ?? "") + text.slice(start + find.length));
}

function holds(parent: unknown, key: string, find: string): boolean {
  const text = valueAt(parent, [key]);
  return typeof text === "string" && text.includes(find);
}

/**
 * Where a `replace` belongs whose `find` isn't at `parts`: models name an entry of a list rather than its text, or
 * count the entries wrong. Only when a single text in that same list holds `find`; undefined otherwise.
 */
function onlyTextWith(root: unknown, parts: readonly string[], find: string): string[] | undefined {
  if (find.trim().length < MIN_TELLING_CHARS) return undefined;
  const entry = parts.findIndex((part) => part === "-" || listIndex(part) !== undefined);
  const near = entry === -1 ? [...parts] : parts.slice(0, entry);
  const found = textsWith(valueAt(root, near), find, near);
  return found.length === 1 ? found[0] : undefined;
}

function textsWith(value: unknown, find: string, path: readonly string[]): string[][] {
  if (typeof value === "string") return value.includes(find) ? [[...path]] : [];
  if (!isContainer(value)) return [];
  return Object.entries(value as object).flatMap(([key, inner]) => textsWith(inner, find, [...path, key]));
}

function setAt(parent: unknown, key: string, next: unknown): string | undefined {
  if (Array.isArray(parent)) {
    const index = key === "-" ? parent.length : listIndex(key);
    if (index === undefined || index > parent.length) return `the list has ${parent.length} entries`;
    parent[index] = next;
    return undefined;
  }
  if (!isRecord(parent)) return "there is nothing at that path";
  // Defined rather than assigned, so a key such as `__proto__` is only ever a plain field.
  Object.defineProperty(parent, key, { value: next, writable: true, enumerable: true, configurable: true });
  return undefined;
}

function insertAt(parent: unknown, key: string, next: unknown): string | undefined {
  if (!Array.isArray(parent)) return "there is no list at that path";
  const index = key === "-" ? parent.length : listIndex(key);
  if (index === undefined || index > parent.length) return `the list has ${parent.length} entries`;
  parent.splice(index, 0, next);
  return undefined;
}

function removeAt(parent: unknown, key: string): string | undefined {
  if (Array.isArray(parent)) {
    const index = listIndex(key);
    if (index === undefined || index >= parent.length) return `the list has ${parent.length} entries`;
    parent.splice(index, 1);
    return undefined;
  }
  if (!isRecord(parent)) return "there is nothing at that path";
  delete parent[key];
  return undefined;
}

function listIndex(key: string): number | undefined {
  return /^\d+$/.test(key) ? Number(key) : undefined;
}

/** What is at `path` in `value`, or undefined. */
export function valueAt(value: unknown, path: readonly PropertyKey[]): unknown {
  let current = value;
  for (const key of path) {
    if (Array.isArray(current)) current = current[Number(key)];
    else if (isRecord(current) && Object.hasOwn(current, key)) current = current[String(key)];
    else return undefined;
  }
  return current;
}

/** The problems with `value`, each with where it is as a JSON Pointer and what is there now. */
export function describeIssues(value: unknown, issues: readonly z.core.$ZodIssue[]): string {
  return issues
    .map((issue) => {
      const pointer = issue.path.map((key) => `/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");
      const current = issue.path.length === 0 ? undefined : JSON.stringify(valueAt(value, issue.path));
      const quoted = current === undefined || current.length > MAX_QUOTED_CHARS ? "" : ` (now ${current})`;
      return `- ${pointer === "" ? "the whole answer" : `"${pointer}"`}${quoted}: ${issue.message}`;
    })
    .join("\n");
}

function readValue(value: string | null | undefined, reads: "json" | "text"): unknown {
  if (value === undefined || value === null) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return reads === "text" && !isContainer(parsed) && typeof parsed !== "string" ? value : parsed;
  } catch {
    // Text without its quotes: models often write "new title" rather than "\"new title\"".
    return value;
  }
}

/** The keys a JSON Pointer names. Models also write it without the leading slash, or as a URI fragment. */
function pointerParts(pointer: string): string[] {
  const path = pointer.replace(/^#?\/?/, "");
  return path === "" ? [] : path.split("/").map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/** Orders paths so that, in reverse, the last entry of a list comes first and children come before their parent. */
function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const [left = "", right = ""] = [a[i], b[i]];
    if (left === right) continue;
    const difference = Number(left) - Number(right);
    return Number.isNaN(difference) ? (left < right ? -1 : 1) : difference;
  }
  return a.length - b.length;
}

function isContainer(value: unknown): boolean {
  return typeof value === "object" && value !== null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return isContainer(value) && !Array.isArray(value);
}
