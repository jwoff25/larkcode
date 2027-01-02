import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { LarkCodeError, saveSettings } from "@larkcode/core";
import { t } from "@larkcode/i18n";
import { type ProjectSettings, ProjectSettingsSchema, projectSettings, RoleSchema } from "@larkcode/schema";
import { openStore } from "./command-utils.js";
import { applySetting, settingLines } from "./config-settings.js";
import type { Io } from "./io.js";

/**
 * `larkcode config`: shows the project's settings, or changes them, the same settings the desktop app's Settings
 * dialog edits. `set` takes one or more key/value pairs, saved together (so an OpenAI-compatible model and its
 * baseUrl can be set in one go), then an optional path; `unset` takes one key and an optional path.
 */
export async function configCommand(args: string[], io: Io): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const [action, ...rest] = positionals;
  switch (action) {
    case "set": {
      if (rest.length < 2)
        throw new LarkCodeError(t`config set takes a key and a value, such as "config set depth brief"`);
      // Pairs, then an optional path: an odd count means the last one is the path.
      const path = rest.length % 2 === 1 ? rest.pop() : undefined;
      const pairs = Array.from({ length: rest.length / 2 }, (_, i): [string, string] => [
        rest[2 * i] ?? "",
        rest[2 * i + 1] ?? "",
      ]);
      return await change(resolve(io.cwd, path ?? "."), pairs, io);
    }
    case "unset": {
      const [key, path, ...extra] = rest;
      if (key === undefined || extra.length > 0)
        throw new LarkCodeError(t`config unset takes one key and at most one path`);
      return await change(resolve(io.cwd, path ?? "."), [[key, undefined]], io);
    }
    default: {
      if (rest.length > 0) throw new LarkCodeError(t`Unknown config action: ${action}. Use set or unset.`);
      return await show(resolve(io.cwd, action ?? "."), io);
    }
  }
}

async function show(root: string, io: Io): Promise<number> {
  const settings = projectSettings(await (await openStore(root, io)).readConfig());
  const lines = settingLines(settings);
  const width = Math.max(...lines.map(([key]) => key.length));
  for (const [key, value] of lines) io.out(`${key.padEnd(width)}  ${value}`);
  io.out(t`Change one with "larkcode config set <key> <value>", such as "larkcode config set depth brief".`);
  return 0;
}

async function change(root: string, pairs: [string, string | undefined][], io: Io): Promise<number> {
  const store = await openStore(root, io);
  let settings = projectSettings(await store.readConfig());
  for (const [key, value] of pairs) settings = applySetting(settings, key, value);
  assertSavable(settings);
  const { changes } = await saveSettings(root, settings);
  if (changes.length === 0) io.out(t`Nothing changed.`);
  for (const line of changes) io.out(line);
  return 0;
}

/** Explains, in `larkcode config`'s keys, why `settings` can't be saved. `saveSettings` checks again. */
function assertSavable(settings: ProjectSettings): void {
  const parsed = ProjectSettingsSchema.safeParse(settings);
  if (parsed.success) return;
  const problems = parsed.error.issues.map((issue) => {
    const key = issue.path.join(".");
    const [section, roleName, field] = issue.path;
    const role = RoleSchema.safeParse(roleName);
    const isMissingBaseUrl =
      section === "models" && field === "baseUrl" && role.success && settings.models[role.data]?.baseUrl === undefined;
    if (isMissingBaseUrl) {
      return t`${key}: an OpenAI-compatible model needs its server's base URL; set both in one command, such as "larkcode config set models.${role.data} openai-compatible:qwen3 models.${role.data}.baseUrl http://localhost:1234/v1"`;
    }
    return `${key || "settings"}: ${issue.message}`;
  });
  throw new LarkCodeError(t`Not saved. ${problems.join("; ")}.`);
}
