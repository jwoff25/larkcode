import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { hasErrorCode } from "./errors.js";
import { HarnessStore } from "./store.js";

/**
 * Env files (`.env`, `.env.local`, `.env.production`, ...) hold the user's secrets, yet a plan often needs to add a
 * setting to one. LarkCode lets models read and write them with the user's values hidden: everything core keeps
 * (prompts, checkpoints, chunk commits in `refs/larkcode/`, logs) has `KEY=<hidden>` where the user's file has a
 * value, and only the final write into the user's working tree puts the real values back (`fillEnvValues`). So a value
 * never reaches a model or LarkCode's state, and a model that rewrites the whole file can't wipe a key it was never
 * shown. Values a model wrote are no secret: LarkCode remembers them (`env-values.json`) and keeps them visible, so the
 * file as written reads the same as the chunk that wrote it. `.env.example` is an ordinary file: it holds names and
 * placeholders, not secrets.
 */

/** How models write env files, for every prompt that writes or plans files. */
export const ENV_FILES_RULE =
  "Env files (.env, .env.local and the like) show every value as <hidden>, since they hold the user's secrets. To " +
  "keep a setting, leave its line as it is (KEY=<hidden>) and LarkCode puts the user's value back; never remove a " +
  "line you didn't mean to. A new setting gets a safe default or an empty value, never a made-up secret, and its " +
  "name also goes into .env.example so others know to set it.";

/** What every value in an env file reads as outside the user's own working tree. */
export const HIDDEN_ENV_VALUE = "<hidden>";

/** The env file that is not secret: it lists a project's setting names with placeholder values, and is committed. */
export const ENV_EXAMPLE_FILE = ".env.example";

/** Whether `path` is an env file whose values LarkCode hides: `.env` or `.env.*`, except `.env.example`. */
export function isEnvFile(path: string): boolean {
  const name = path.toLowerCase().split("/").at(-1) ?? "";
  return (name === ".env" || name.startsWith(".env.")) && name !== ENV_EXAMPLE_FILE;
}

/** `KEY=value` with optional `export ` and spaces: group 1 is everything up to the value, 2 the key, 3 the value. */
const ASSIGNMENT = /^(\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*)(.*)$/;

/** One line of an env file: an assignment (with its raw value, which may span lines) or any other text. */
export type EnvLine =
  | { kind: "assignment"; prefix: string; key: string; value: string }
  | { kind: "text"; text: string };

/** Whether `value` opens a quote it doesn't close on the same line, so the value goes on to the next lines. */
function opensMultilineQuote(value: string): boolean {
  const quote = value[0];
  if (quote !== '"' && quote !== "'" && quote !== "`") return false;
  return !closesQuote(value.slice(1), quote);
}

/** Whether `text` holds `quote` not escaped with a backslash. */
function closesQuote(text: string, quote: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === quote) return true;
  }
  return false;
}

/** Splits an env file into lines, keeping a quoted value that spans several lines as one assignment. */
export function parseEnv(text: string): EnvLine[] {
  const lines = text.split("\n");
  const parsed: EnvLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const match = ASSIGNMENT.exec(line);
    if (!match) {
      parsed.push({ kind: "text", text: line });
      continue;
    }
    const [, prefix = "", key = "", first = ""] = match;
    let value = first;
    if (opensMultilineQuote(first)) {
      const quote = first[0] ?? "";
      // Take lines up to the one that closes the quote; an unclosed quote runs to the end of the file.
      while (i + 1 < lines.length) {
        const next = lines[++i] ?? "";
        value += `\n${next}`;
        if (closesQuote(next, quote)) break;
      }
    }
    parsed.push({ kind: "assignment", prefix, key, value });
  }
  return parsed;
}

/**
 * The env file as models and LarkCode's state see it: every non-empty value replaced by `HIDDEN_ENV_VALUE`, except a
 * value `shown` has for its key (one LarkCode wrote). Pure.
 */
export function hideEnvValues(text: string, shown: Readonly<Record<string, string>> = {}): string {
  return parseEnv(text)
    .map((line) => {
      if (line.kind === "text") return line.text;
      const isVisible = line.value.trim() === "" || shown[line.key] === line.value;
      return isVisible ? `${line.prefix}${line.value}` : `${line.prefix}${HIDDEN_ENV_VALUE}`;
    })
    .join("\n");
}

/** The values written out (not hidden, not empty) in an env file, by key. Pure. */
export function writtenEnvValues(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of parseEnv(text)) {
    if (line.kind === "assignment" && line.value.trim() !== "" && line.value.trim() !== HIDDEN_ENV_VALUE) {
      values[line.key] = line.value;
    }
  }
  return values;
}

/** The values LarkCode wrote into the env file at `path` of the project at `root`, which stay visible. */
export async function shownEnvValues(root: string, path: string): Promise<Record<string, string>> {
  return (await new HarnessStore(root).readShownEnvValues()).files[path] ?? {};
}

/**
 * `content` of the file at `path` as a model may see it: an env file with any value LarkCode didn't write hidden, as a
 * commit the user made may hold real values; any other file as it is. Hiding is idempotent, so a checkpoint's text,
 * already hidden, reads the same.
 */
export async function hideIfEnvFile(root: string, path: string, content: string): Promise<string>;
export async function hideIfEnvFile(
  root: string,
  path: string,
  content: string | undefined,
): Promise<string | undefined>;
export async function hideIfEnvFile(
  root: string,
  path: string,
  content: string | undefined,
): Promise<string | undefined> {
  if (content === undefined || !isEnvFile(path)) return content;
  return hideEnvValues(content, await shownEnvValues(root, path));
}

/** The env file at `path` (in the project at `root`) read with the user's values hidden, or undefined when missing. */
export async function readHiddenEnvFile(root: string, path: string): Promise<string | undefined> {
  const content = await readUserFile(root, path);
  return content === undefined ? undefined : hideEnvValues(content, await shownEnvValues(root, path));
}

/**
 * Remembers the values `content`, which LarkCode is writing into the env file at `path`, writes out, so they stay
 * visible. A project without LarkCode's state remembers nothing.
 */
export async function rememberEnvValues(root: string, path: string, content: string): Promise<void> {
  const written = writtenEnvValues(content);
  if (Object.keys(written).length === 0) return;
  const store = new HarnessStore(root);
  if (!(await store.exists())) return;
  const values = await store.readShownEnvValues();
  await store.writeShownEnvValues({ files: { ...values.files, [path]: { ...values.files[path], ...written } } });
}

/**
 * The env file to write into the user's working tree: `hidden` (as a model wrote it, or as a checkpoint holds it) with
 * each `KEY=<hidden>` given the value KEY has in `real`, the user's file now. A hidden key the user's file doesn't
 * have is left empty for the user to fill in; every value the model wrote out is kept as written. Pure.
 */
export function fillEnvValues(hidden: string, real: string | undefined): string {
  const values = new Map<string, string>();
  for (const line of parseEnv(real ?? "")) {
    if (line.kind === "assignment") values.set(line.key, line.value);
  }
  return parseEnv(hidden)
    .map((line) => {
      if (line.kind === "text") return line.text;
      const value = line.value.trim() === HIDDEN_ENV_VALUE ? (values.get(line.key) ?? "") : line.value;
      return `${line.prefix}${value}`;
    })
    .join("\n");
}

/**
 * One line of an env file shown on its own, such as a search match: hidden like the whole file, or undefined when the
 * line may be the middle of a multi-line value, which can't be told apart from a secret.
 */
export function hideEnvLine(line: string): string | undefined {
  if (ASSIGNMENT.test(line)) return hideEnvValues(line).split("\n")[0];
  const trimmed = line.trim();
  return trimmed === "" || trimmed.startsWith("#") ? line : undefined;
}

/** The user's own text of the project file at `path`, values and all, or undefined when it doesn't exist. */
export async function readUserFile(root: string, path: string): Promise<string | undefined> {
  try {
    return await readFile(join(root, ...path.split("/")), "utf8");
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return undefined;
    throw err;
  }
}
