import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { isSecretEnvName } from "./checks.js";
import { type CommandRun, fileArguments, isEnvPath, isInside, realTarget } from "./command-files.js";
import { HIDDEN_ENV_VALUE, parseEnv, readUserFile, shownEnvValues } from "./env-files.js";
import { hasErrorCode } from "./errors.js";

/** An env file's own text, and the values in it LarkCode wrote, which are no secret. */
export interface EnvText {
  text: string;
  shown: Readonly<Record<string, string>>;
}

/** Shorter values, such as `true` or `3000`, turn up in output for other reasons. */
const MIN_SECRET_CHARS = 8;

/** From this length on, a value with no digit in it is more likely a secret than a word. */
const MIN_WORDLIKE_SECRET_CHARS = 16;

/**
 * The user's env files whose values a command could print: those in the project's top folder and the command's folder,
 * and any the command names. Read them before it runs, as it may move or change them.
 */
export async function envFilesNear(root: string, run: CommandRun): Promise<EnvText[]> {
  const near = await Promise.all([...new Set([root, run.cwd])].map(envFilesIn));
  const named = fileArguments(run.command).flatMap((file) => {
    const target = realTarget(run.cwd, file);
    return target !== undefined && isEnvPath(target) ? [target] : [];
  });
  const files = await Promise.all([...new Set([...near.flat(), ...named])].map((path) => readEnvText(root, path)));
  return files.filter((file) => file !== undefined);
}

async function envFilesIn(folder: string): Promise<string[]> {
  try {
    const entries = await readdir(folder, { withFileTypes: true });
    return entries.filter((e) => !e.isDirectory() && isEnvPath(e.name)).map((e) => join(folder, e.name));
  } catch (err) {
    // A folder that can't be listed: the files the command names in it are still looked at.
    if (hasErrorCode(err, "EACCES") || hasErrorCode(err, "EPERM")) return [];
    throw err;
  }
}

async function readEnvText(root: string, path: string): Promise<EnvText | undefined> {
  const rel = relative(root, path).split(sep).join("/");
  try {
    const text = await readUserFile(path, "");
    return text === undefined
      ? undefined
      : { text, shown: isInside(root, path) ? await shownEnvValues(root, rel) : {} };
  } catch (err) {
    // A link to a folder, or a file the command can't read either: there is nothing to hide.
    if (hasErrorCode(err, "EISDIR") || hasErrorCode(err, "EACCES") || hasErrorCode(err, "EPERM")) return undefined;
    throw err;
  }
}

/**
 * A command's output with the values of the env files `files` hidden, for a model: every `KEY=value` as it stands in
 * the file, and anywhere in the output the values that look like secrets. Pure.
 */
export function hideValuesIn(output: string, files: readonly EnvText[]): string {
  const replacements = new Map<string, string>();
  for (const { text, shown } of files) {
    for (const line of parseEnv(text)) {
      if (line.kind === "text" || shown[line.key] === line.value) continue;
      const value = line.value.trim();
      if (value === "" || value === HIDDEN_ENV_VALUE) continue;
      const prefix = line.prefix.trimStart();
      replacements.set(`${prefix}${value}`, `${prefix}${HIDDEN_ENV_VALUE}`);
      const bare = withoutQuotes(value);
      if (looksSecret(line.key, bare)) {
        for (const part of bare.split("\n")) {
          if (part.length >= MIN_SECRET_CHARS) replacements.set(part, HIDDEN_ENV_VALUE);
        }
      }
    }
  }
  // Longest first, so a value that starts with another one is hidden whole.
  return [...replacements]
    .sort(([a], [b]) => b.length - a.length)
    .reduce((text, [value, hidden]) => text.replaceAll(value, () => hidden), output);
}

/** An env value without its quotes, or without the comment after an unquoted one. */
function withoutQuotes(value: string): string {
  const quoted = /^(["'`])([\s\S]*)\1/.exec(value);
  return quoted?.[2] ?? value.replace(/\s+#.*$/s, "");
}

function looksSecret(key: string, value: string): boolean {
  if (value.length < MIN_SECRET_CHARS) return false;
  // An address is a secret only when it holds a password: the server's own would be in much of its output.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return /:\/\/[^/\s]*:[^/\s]+@/.test(value);
  return isSecretEnvName(key) && (/\d/.test(value) || value.length >= MIN_WORDLIKE_SECRET_CHARS);
}
