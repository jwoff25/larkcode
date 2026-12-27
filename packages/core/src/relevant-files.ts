import { posix } from "node:path";
import { fileKind } from "@larkcode/schema";
import { findEntryPoints } from "./entry-points.js";
import { fileLinks } from "./file-links.js";

/** What a request is about, to choose the project files that go with it. */
export interface RequestFocus {
  /** What is being asked: the chat message, the request, or the chunk to write. */
  text: string;
  /** Text that may say what `text` means ("now make it blue"), which counts for less: the latest messages. */
  background?: string;
  /** Files known to matter, such as the ones a chunk changes. */
  files?: readonly string[];
}

/** How much a file named outright matters; everything below is on the same scale. */
const NAMED_SCORE = 100;
/** The most that sharing the request's words can count for. The best match gets it, the others their part of it. */
const WORDS_SCORE = 40;
/** How much of its score a file passes to the files it loads, and to the files that load it. */
const LOADED_SHARE = 0.3;
const LOADED_BY_SHARE = 0.15;
/** Files that say what the project is and how it runs, worth a look whatever is asked. */
const MANIFEST_SCORE = 20;
const ENTRY_POINT_SCORE = 14;
const README_SCORE = 12;
/** A file below this isn't worth sending. */
const MIN_SCORE = 12;

/** What `RequestFocus.background` counts for, next to its `text`. */
const BACKGROUND_WEIGHT = 0.4;
/** How much more a word counts in a file's path than in its text. */
const PATH_WEIGHT = 3;
/** What a test's words count for: it repeats those of the code it tests, which is what most requests are about. */
const TEST_WEIGHT = 0.6;
/** A file name more files than this share (`index.ts`) names none of them. */
const MAX_SAME_NAME = 3;

/** Files at the project's top that list its packages and commands. */
const MANIFESTS: ReadonlySet<string> = new Set([
  "package.json",
  "pyproject.toml",
  "requirements.txt",
  "cargo.toml",
  "go.mod",
  "gemfile",
  "composer.json",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "pubspec.yaml",
  "mix.exs",
  "package.swift",
  "cmakelists.txt",
  "makefile",
]);

/** Words too common in requests to say what one is about. */
const COMMON_WORDS =
  "the and for with that this from into onto when then than have has had are was were will would should could can " +
  "not but you your our its all any some more most add adds make makes use uses using get set new one two please " +
  "want need like also just now how what why where which who does did done doing being been them they there here " +
  "file files code project change changes fix work works working import export const return function string number";

/**
 * The paths of the `files` that matter to a request, most relevant first: the ones it names, the ones sharing its
 * less common words, what those load and are loaded by, and the few that say what the project is. The rest are left
 * out, so a request about one corner of the project brings only that corner. Uses no model.
 */
export function relevantFiles(files: readonly { path: string; content: string }[], focus: RequestFocus): string[] {
  const named = namedFiles(files, focus);
  const words = wordScores(files, focus);
  const own = new Map(files.map(({ path }) => [path, Math.max(named.get(path) ?? 0, words.get(path) ?? 0)] as const));

  const scores = new Map(own);
  const raise = (path: string, score: number) => scores.set(path, Math.max(scores.get(path) ?? 0, score));
  for (const [path, targets] of fileLinks(files)) {
    for (const target of targets) {
      raise(target, (own.get(path) ?? 0) * LOADED_SHARE);
      raise(path, (own.get(target) ?? 0) * LOADED_BY_SHARE);
    }
  }
  for (const [path, score] of overviewScores(files)) raise(path, score);

  return [...scores]
    .filter(([, score]) => score >= MIN_SCORE)
    .sort(([a, scoreA], [b, scoreB]) => scoreB - scoreA || (a < b ? -1 : 1))
    .map(([path]) => path);
}

/** The files the focus names: listed, or written in its text as a path or as a file name few files share. */
function namedFiles(files: readonly { path: string }[], focus: RequestFocus): Map<string, number> {
  const pathsByName = new Map<string, string[]>();
  for (const { path } of files) {
    const name = posix.basename(path);
    pathsByName.set(name, [...(pathsByName.get(name) ?? []), path]);
  }
  const listed = new Set(focus.files);
  const mentions = (text: string, path: string) => {
    if (path.includes("/") && namesFile(text, path)) return true;
    const name = posix.basename(path);
    return name.includes(".") && (pathsByName.get(name)?.length ?? 0) <= MAX_SAME_NAME && namesFile(text, name);
  };
  const scores = new Map<string, number>();
  for (const { path } of files) {
    if (listed.has(path) || mentions(focus.text, path)) scores.set(path, NAMED_SCORE);
    else if (mentions(focus.background ?? "", path)) scores.set(path, NAMED_SCORE * BACKGROUND_WEIGHT);
  }
  return scores;
}

/** Whether `text` has `name` on its own, not as part of a longer file name. */
function namesFile(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
    if (!/[\w-]/.test(text.charAt(at - 1)) && !/[\w-]/.test(text.charAt(at + name.length))) return true;
  }
  return false;
}

/** How much each file shares the focus's words, counting a word for more the fewer files have it. */
function wordScores(files: readonly { path: string; content: string }[], focus: RequestFocus): Map<string, number> {
  const weights = new Map<string, number>();
  for (const word of wordsOf(focus.background ?? "")) weights.set(word, BACKGROUND_WEIGHT);
  for (const word of wordsOf(focus.text)) weights.set(word, 1);
  for (const word of wordsOf(COMMON_WORDS)) weights.delete(word);

  const averageLength = files.reduce((sum, { content }) => sum + content.length, 0) / Math.max(1, files.length);
  const seen = files.map(({ path, content }) => ({
    path,
    inPath: wordsOf(path),
    inContent: wordsOf(content),
    // A long file has most words somewhere, so sharing one says less.
    weight:
      (fileKind(path) === "test" ? TEST_WEIGHT : 1) /
      (1 + Math.log(Math.max(1, content.length / Math.max(1, averageLength)))),
  }));
  const raw = new Map<string, number>();
  for (const [word, weight] of weights) {
    const matches = seen.filter(({ inPath, inContent }) => inPath.has(word) || inContent.has(word));
    // Close to 0 for a word every file has.
    const rarity = Math.log((files.length + 1) / (matches.length + 0.5));
    for (const { path, inPath, inContent, weight: fileWeight } of matches) {
      const hits = (inPath.has(word) ? PATH_WEIGHT : 0) + (inContent.has(word) ? 1 : 0);
      raw.set(path, (raw.get(path) ?? 0) + weight * Math.max(0, rarity) * hits * fileWeight);
    }
  }
  let best = 0;
  for (const score of raw.values()) best = Math.max(best, score);
  if (best === 0) return new Map();
  return new Map([...raw].map(([path, score]) => [path, (score / best) * WORDS_SCORE]));
}

/** The words in `text`, lower-cased and without a plural "s", with `cartTotal` and `cart_total` also as their parts. */
function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  for (const [identifier] of text.matchAll(/[\p{L}\p{N}_]+/gu)) {
    const parts = identifier.replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1_$2").split("_");
    for (const part of parts.length > 1 ? [...parts, parts.join("")] : parts) {
      const word = part.toLowerCase();
      if (word.length < 3 || /^\d+$/.test(word)) continue;
      words.add(word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);
    }
  }
  return words;
}

/** The files that say what the project is: its top manifests and README, and what its scripts run. */
function overviewScores(files: readonly { path: string; content: string }[]): Map<string, number> {
  const scores = new Map<string, number>();
  for (const { path } of findEntryPoints(new Map(files.map((f) => [f.path, f.content])))) {
    scores.set(path, ENTRY_POINT_SCORE);
  }
  for (const { path } of files) {
    const name = path.toLowerCase();
    if (MANIFESTS.has(name)) scores.set(path, MANIFEST_SCORE);
    else if (/^readme(\.\w+)?$/.test(name)) scores.set(path, README_SCORE);
  }
  return scores;
}
