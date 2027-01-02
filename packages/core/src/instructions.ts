import { readFile, realpath } from "node:fs/promises";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { t } from "@larkcode/i18n";
import { isInside } from "./command-files.js";
import { hasErrorCode } from "./errors.js";
import { userConfigDir } from "./user-config.js";

/**
 * The instruction files LarkCode reads in each folder of a project, in the order they are given to the models:
 * Claude Code's `CLAUDE.md` (at the folder or in its `.claude/`), the cross-tool `AGENTS.md`, then the personal,
 * usually git-ignored `CLAUDE.local.md`.
 */
export const INSTRUCTION_FILE_NAMES: readonly string[] = [
  "CLAUDE.md",
  ".claude/CLAUDE.md",
  "AGENTS.md",
  "CLAUDE.local.md",
];

/** Longest text of one instruction file the models are shown; the rest is cut. */
export const MAX_INSTRUCTION_FILE_CHARS = 16_000;

/** Most characters of instructions, over every file, the models are shown; files past it are left out. */
export const MAX_INSTRUCTIONS_CHARS = 48_000;

/** How many `@path` imports deep a chain of instruction files may go, as in Claude Code. */
export const MAX_IMPORT_DEPTH = 4;

/** Where a file of instructions came from: the user's own folders, or the project. */
export type InstructionScope = "user" | "project";

/** One instruction file, as the models are shown it. */
export interface InstructionFile {
  scope: InstructionScope;
  /** The file's path as shown: relative to the project (POSIX), or starting with `~` for the user's own files. */
  label: string;
  /** For a project file below the root: the folder (POSIX, relative) whose files it is about. */
  appliesTo?: string;
  /** The file that imported this one with `@path`, by its label. */
  importedBy?: string;
  text: string;
}

/** Instruction files found for a project, and why any were left out. */
export interface LoadedInstructions {
  files: InstructionFile[];
  /** Files that couldn't be read or were left out, one sentence each. */
  problems: string[];
}

/** Where to look for the user's own instruction files. */
export interface InstructionsOptions {
  /** The user's home folder, for `~`. */
  home: string;
  /** For the LarkCode user folder (see `userConfigDir`). */
  env: Readonly<Record<string, string | undefined>>;
}

const LARKCODE_SECTION = /<!-- larkcode:start -->[\s\S]*?<!-- larkcode:end -->\r?\n?/g;

/**
 * The project's and the user's instruction files (AGENTS.md, CLAUDE.md and friends), ready for the models' prompts.
 * The user's own files come first (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and `AGENTS.md` in the LarkCode user
 * folder), then the project's, from the root down to its deepest folders, then the root's `.claude/rules/*.md`.
 * `projectFiles` is the project's file list (POSIX, relative), as `GitHelper.listFiles` gives it.
 *
 * `@path` imports are followed (up to `MAX_IMPORT_DEPTH` deep). A project file may only import files inside the
 * project, and a user file only files in the home folder, so a cloned repository can't send the user's other files
 * to a model. A file reached twice (say a `CLAUDE.md` that imports `AGENTS.md`) is read once. LarkCode's own section
 * of AGENTS.md, which tells other agents how to drive LarkCode, is left out.
 */
export async function loadInstructions(
  projectRoot: string,
  projectFiles: readonly string[],
  options: InstructionsOptions,
): Promise<LoadedInstructions> {
  // Real paths, so an import's real path compares with them (macOS's temporary folders are behind a link).
  const [root, home] = await Promise.all([realFolder(projectRoot), realFolder(options.home)]);
  const loader = new InstructionLoader(root, home);
  for (const path of userInstructionPaths({ ...options, home })) await loader.load(path, { scope: "user", base: home });
  for (const path of projectInstructionPaths(projectFiles)) {
    const folder = posix.dirname(path).replace(/(^|\/)\.claude$/, "");
    const appliesTo = path.startsWith(".claude/rules/") || folder === "." || folder === "" ? undefined : folder;
    await loader.load(join(root, ...path.split("/")), { scope: "project", base: root, appliesTo });
  }
  return { files: loader.files, problems: loader.problems };
}

/** The user's own instruction files, in the order they are read. */
export function userInstructionPaths(options: InstructionsOptions): string[] {
  const home = resolve(options.home);
  return [
    join(home, ".claude", "CLAUDE.md"),
    join(home, ".codex", "AGENTS.md"),
    join(userConfigDir(options.env, process.platform, home), "AGENTS.md"),
  ];
}

/**
 * The instruction files among `projectFiles`, in the order they are read: folder by folder from the root down (each
 * folder's files in `INSTRUCTION_FILE_NAMES` order), then the root's `.claude/rules/**.md`. The root's
 * `CLAUDE.local.md` is always tried, since it is usually git-ignored and so missing from the list.
 */
export function projectInstructionPaths(projectFiles: readonly string[]): string[] {
  const byFolder = new Map<string, Set<string>>([["", new Set(["CLAUDE.local.md"])]]);
  const rules: string[] = [];
  for (const path of projectFiles) {
    if (path.startsWith(".harness/")) continue;
    if (path.startsWith(".claude/rules/") && path.endsWith(".md")) {
      rules.push(path);
      continue;
    }
    const name = NAMES_LONGEST_FIRST.find((n) => path === n || path.endsWith(`/${n}`));
    if (name === undefined) continue;
    const folder = path.slice(0, path.length - name.length).replace(/\/$/, "");
    const names = byFolder.get(folder) ?? new Set<string>();
    names.add(name);
    byFolder.set(folder, names);
  }
  const folders = [...byFolder.keys()].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  const files = folders.flatMap((folder) =>
    INSTRUCTION_FILE_NAMES.filter((name) => byFolder.get(folder)?.has(name)).map((name) =>
      folder === "" ? name : `${folder}/${name}`,
    ),
  );
  return [...files, ...rules.sort()];
}

// `.claude/CLAUDE.md` must be matched before `CLAUDE.md`, which it ends with.
const NAMES_LONGEST_FIRST = [...INSTRUCTION_FILE_NAMES].sort((a, b) => b.length - a.length);

/** The real path of a folder, or its resolved path when it doesn't exist. */
export async function realFolder(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return resolve(path);
    throw err;
  }
}

function depth(folder: string): number {
  return folder === "" ? 0 : folder.split("/").length;
}

/**
 * The `@path` imports in an instruction file's text, in order: an `@` at the start of a line or after a space,
 * followed by a path (a backslash keeps a space in it). Code spans and fenced code blocks are skipped.
 */
export function findImports(text: string): string[] {
  const withoutFences = text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "");
  const withoutSpans = withoutFences.replace(/`[^`\n]*`/g, "");
  return [...withoutSpans.matchAll(/(?:^|\s)@((?:\\ |[^\s])+)/gm)].map((match) =>
    (match[1] ?? "").replace(/\\ /g, " ").replace(/[.,;:)]+$/, ""),
  );
}

/** Reads instruction files and their imports, once each, within the size limits. */
class InstructionLoader {
  readonly files: InstructionFile[] = [];
  readonly problems: string[] = [];
  private readonly seen = new Set<string>();
  private total = 0;

  constructor(
    private readonly root: string,
    private readonly home: string,
  ) {}

  /** Reads `path` and what it imports. `base` is the folder its imports must stay inside. */
  async load(path: string, where: LoadPlace): Promise<void> {
    const label = this.label(path, where.scope);
    const real = await realOrMissing(path);
    const importer = where.importedBy;
    if (real === undefined) {
      // An `@name` that isn't a file is just text, such as a mention of someone.
      if (importer && where.spec && /[./\\]/.test(where.spec)) {
        this.problems.push(t`${importer} imports ${where.spec}, which doesn't exist.`);
      }
      return;
    }
    if (this.seen.has(real)) return;
    if (importer && !isInside(where.base, real)) {
      const folder = where.scope === "project" ? t`the project` : t`the home folder`;
      this.problems.push(
        t`${importer} imports ${where.spec ?? label}, which is outside ${folder}, so it was left out.`,
      );
      return;
    }
    this.seen.add(real);
    const raw = await readFile(real, "utf8");
    const text = withoutLarkCodeSection(raw).trim();
    if (text !== "") this.add({ scope: where.scope, label, appliesTo: where.appliesTo, importedBy: importer, text });
    const depth = (where.depth ?? 0) + 1;
    for (const spec of findImports(raw)) {
      if (depth > MAX_IMPORT_DEPTH) {
        this.problems.push(t`${label} imports ${spec}, more than ${MAX_IMPORT_DEPTH} imports deep; it was left out.`);
        continue;
      }
      const target = spec.startsWith("~/") ? join(this.home, spec.slice(2)) : resolve(dirname(path), spec);
      await this.load(target, { ...where, importedBy: label, spec, depth });
    }
  }

  private add(file: InstructionFile): void {
    const text =
      file.text.length > MAX_INSTRUCTION_FILE_CHARS
        ? t`${file.text.slice(0, MAX_INSTRUCTION_FILE_CHARS)}\n[... the rest of ${file.label} was cut]`
        : file.text;
    if (this.total + text.length > MAX_INSTRUCTIONS_CHARS) {
      this.problems.push(t`${file.label} was left out: the instructions passed ${MAX_INSTRUCTIONS_CHARS} characters.`);
      return;
    }
    if (text !== file.text) this.problems.push(t`${file.label} was cut to ${MAX_INSTRUCTION_FILE_CHARS} characters.`);
    this.total += text.length;
    this.files.push({ ...file, text });
  }

  private label(path: string, scope: InstructionScope): string {
    if (scope === "project" && isInside(this.root, path)) return relative(this.root, path).split(sep).join("/") || ".";
    if (isInside(this.home, path)) return ["~", ...relative(this.home, path).split(sep)].filter(Boolean).join("/");
    return path;
  }
}

/** Where a file is read from: its scope, the folder its imports must stay in, and what led to it. */
interface LoadPlace {
  scope: InstructionScope;
  base: string;
  appliesTo?: string;
  /** The label of the file that imported this one, and the import as written there. */
  importedBy?: string;
  spec?: string;
  depth?: number;
}

/** The real path of `path`, or undefined when it doesn't exist. */
async function realOrMissing(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch (err) {
    if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "ENOTDIR")) return undefined;
    throw err;
  }
}

/** `text` without LarkCode's marked section (see `writeAgentNotes`), which is for agents that drive LarkCode. */
export function withoutLarkCodeSection(text: string): string {
  return text.replace(LARKCODE_SECTION, "");
}
