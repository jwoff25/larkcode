/**
 * Which commands only read, judged from their words, for the programs that can also write, such as `sed` and `git`.
 * Everything here is an allow-list: an option or a script it doesn't know makes the command one that may change
 * something. Pure.
 */

/** What a program may be given and still only read. */
interface Reader {
  /** The options it may have, matched whole. */
  options: RegExp;
  /** Options whose value is the next argument, which names no file. */
  withValue?: RegExp;
  /** How many leading arguments that aren't options are a pattern or a script, not a file. */
  leading?: number;
  /** Most files it may be given: `uniq` writes to its second. */
  maxFiles?: number;
}

const NO_OPTIONS = /^$/;

const READERS: Readonly<Record<string, Reader>> = {
  basename: { options: NO_OPTIONS },
  cut: { options: /^-(?:[bcdf].+|s)$/, withValue: /^-[bcdf]$/ },
  dirname: { options: NO_OPTIONS },
  file: { options: /^-[bi]+$/ },
  find: {
    options:
      /^(?:[()!]|-(?:a|and|o|or|not|empty|print|print0|prune|ls|depth|xdev|mount|readable|writable|executable|true|false))$/,
    withValue:
      /^-(?:name|iname|path|ipath|wholename|iwholename|regex|iregex|type|maxdepth|mindepth|size|mtime|mmin|ctime|cmin|atime|amin|perm|user|group)$/,
  },
  jq: { options: /^-[acenrsMS]+$/, leading: 1 },
  md5: { options: /^-[qr]$/ },
  md5sum: { options: NO_OPTIONS },
  nl: { options: /^-(?:ba|[bnw].+)$/ },
  readlink: { options: /^-[fn]+$/ },
  realpath: { options: NO_OPTIONS },
  rg: {
    options:
      /^(?:-[cilnosvwFHINPSU]+|-[ABCm]\d+|-[gtT].+|--(?:files|files-with-matches|count|heading|no-heading|hidden|ignore-case|line-number|no-line-number|multiline|fixed-strings|word-regexp|json|(?:color|glob|type|type-not|max-count|max-depth|context|sort)=.+))$/,
    withValue: /^(?:-[egmtABCT]|--(?:regexp|glob|type|type-not|max-count|max-depth|context|sort))$/,
    leading: 1,
  },
  sha256sum: { options: NO_OPTIONS },
  shasum: { options: /^-a\d+$/, withValue: /^-a$/ },
  sort: { options: /^-(?:[bdfghinruMRV]+|[kt].+)$/, withValue: /^-[kt]$/ },
  tree: { options: /^(?:-[adfhnspCDF]+|--(?:noreport|dirsfirst|gitignore))$/, withValue: /^-[ILP]$/ },
  uniq: { options: /^-[cdiu]+$/, maxFiles: 1 },
  which: { options: /^-a$/ },
};

/** `git` subcommands that only read, whatever revisions and files they are given (see `GIT_UNSAFE_OPTION`). */
const GIT_READERS: ReadonlySet<string> = new Set([
  "blame",
  "describe",
  "diff",
  "log",
  "ls-files",
  "ls-tree",
  "rev-parse",
  "show",
  "status",
]);

/** `git` subcommands that only list with these options, and change something with others. */
const GIT_LISTERS: Readonly<Record<string, RegExp>> = {
  branch: /^(?:-[arv]+|--all|--remotes|--list|--show-current|--verbose)$/,
  stash: /^list$/,
  tag: /^(?:-l|--list)$/,
};

/** Options that write a file, run a program or read any file, by any start of their name git would take. */
const GIT_UNSAFE_OPTION = /^--(?:ou(?!rs)|ext|text|con|no-in|pathspec)/;

/**
 * The files and folders `command` reads (none for the folder it runs in), or undefined when it isn't known to only
 * read. `ls`, `cat` and the others that can't write at all aren't here: see `READ_ONLY_COMMANDS`.
 */
export function filesOnlyRead(command: readonly string[]): string[] | undefined {
  const [program = "", ...args] = command;
  if (program === "git") return gitFiles(args);
  if (program === "sed") return sedFiles(args);
  const reader = Object.hasOwn(READERS, program) ? READERS[program] : undefined;
  if (!reader) return undefined;
  const words = wordsOf(args, reader);
  if (words === undefined) return undefined;
  if (program === "jq" && !isSafeJqFilter(words[0] ?? "")) return undefined;
  const isPatternGiven = program === "rg" && args.some((arg) => ["-e", "--regexp", "--files"].includes(arg));
  const files = words.slice(isPatternGiven ? 0 : (reader.leading ?? 0));
  return files.length > (reader.maxFiles ?? Number.POSITIVE_INFINITY) ? undefined : files;
}

/** The arguments that aren't options, or undefined when there is an option `reader` doesn't know. */
function wordsOf(args: readonly string[], { options, withValue }: Reader): string[] | undefined {
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (withValue?.test(arg)) i += 1;
    else if (options.test(arg)) continue;
    else if (arg.startsWith("-")) return undefined;
    else words.push(arg);
  }
  return words;
}

/** A `jq` filter can load other files and print the environment. */
function isSafeJqFilter(filter: string): boolean {
  return !/\b(?:import|include|env|ENV)\b/.test(filter);
}

/** What `git` is given as files, going by the last part of `HEAD:src/a.ts` and `-L1,5:src/a.ts`. */
function gitFiles([subcommand = "", ...args]: readonly string[]): string[] | undefined {
  const lister = Object.hasOwn(GIT_LISTERS, subcommand) ? GIT_LISTERS[subcommand] : undefined;
  if (lister) {
    const isList = args.every((arg) => lister.test(arg)) && (subcommand !== "stash" || args.length > 0);
    return isList ? [] : undefined;
  }
  if (!GIT_READERS.has(subcommand) || args.some((arg) => GIT_UNSAFE_OPTION.test(arg))) return undefined;
  return args
    .filter((arg) => !arg.startsWith("-") || arg.startsWith("-L"))
    .map((arg) => arg.split(":").at(-1) ?? "")
    .filter((file) => file !== "" && !file.startsWith("-"));
}

function sedFiles(args: readonly string[]): string[] | undefined {
  const scripts: string[] = [];
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (/^(?:-[nErsuz]*e|--expression)$/.test(arg)) {
      scripts.push(args[i + 1] ?? "");
      i += 1;
    } else if (/^(?:-[nErsuz]+|--quiet|--silent|--regexp-extended)$/.test(arg)) continue;
    else if (arg.startsWith("-")) return undefined;
    else words.push(arg);
  }
  if (scripts.length === 0) scripts.push(words.shift() ?? "");
  return scripts.every((script) => SED_SCRIPT.test(script)) ? words : undefined;
}

/**
 * A `sed` script that only prints: line numbers and patterns with the commands that can't write a file or run a
 * program (`w`, `W`, `e`, `r` and `R` can, and so can the `w` and `e` flags of `s`). GNU and BSD sed read a delimiter
 * in `[...]` differently, so a script with one there isn't matched.
 */
const SED_SCRIPT = sedScript();

function sedScript(): RegExp {
  const pattern = (end: string) =>
    `(?:[^${end}\\\\\\n[]|\\\\.|\\[(?!\\^?\\])(?:\\[:\\w+:\\]|[^\\][${end}\\\\\\n])+\\])*`;
  const text = (end: string) => `(?:[^${end}\\\\\\n]|\\\\.)*`;
  const address = `(?:\\d+|\\$|/${pattern("/")}/I?)`;
  const replaces = ["/", "|", "#", ","].map((end) => {
    const mark = end === "|" ? "\\|" : end;
    return `s${mark}${pattern(mark)}${mark}${text(mark)}${mark}[gpiI\\d]*`;
  });
  const command = `(?:${address}(?:,(?:${address}|[+~]\\d+))?\\s*!?\\s*)?(?:[pPdDqQ=nNgGhHxl]|${replaces.join("|")})`;
  return new RegExp(`^\\s*${command}(?:\\s*[;\\n]\\s*${command})*\\s*;?\\s*$`);
}
