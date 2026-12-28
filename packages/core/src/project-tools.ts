import { type Message, withPerCallText } from "@larkcode/providers";
import type { Role } from "@larkcode/schema";
import { z } from "zod";
import { narrate } from "./activity.js";
import { isBinaryContent } from "./binary-content.js";
import { SAY_GUIDE, ToolNarrationSchema } from "./chat-tools.js";
import { hideEnvLine, hideIfEnvFile, isEnvFile } from "./env-files.js";
import { errorMessage } from "./errors.js";
import type { GitHelper, GrepMatch } from "./git.js";
import { type FileReader, isPrivatePath, type ProjectSnapshot, workingTreeReader } from "./snapshot.js";

// The limits below suit an ordinary context window; `ProjectExplorer.limitOutput` raises them for a larger one.

/** Most rounds of tools a role may ask for before it answers. */
export const MAX_EXPLORE_ROUNDS = 3;

/** Most tool calls in one round. */
export const MAX_EXPLORE_CALLS_PER_ROUND = 8;

/** Most tool calls over everything one explorer runs, across all the roles that share it. */
export const MAX_EXPLORE_CALLS = 24;

/** Most characters of one tool's output the model is shown. */
export const MAX_EXPLORE_OUTPUT_CHARS = 16_000;

/** Most characters of all tool output together; tools past it aren't run. */
export const MAX_EXPLORE_TOTAL_CHARS = 120_000;

/** Tool calls, and characters of their output, one more look (`ProjectExplorer.lookAgain`) may use. */
export const MAX_FIX_LOOK_CALLS = 12;
export const MAX_FIX_LOOK_CHARS = 60_000;

/** Characters per token of code and search results, to turn a model's allowance into the limits above. */
const CHARS_PER_TOKEN = 3.6;

/** Most lines one read returns when it names a start line but no end line. */
const DEFAULT_READ_LINES = 200;

/** Most matches one search returns, and per file. */
const MAX_SEARCH_MATCHES = 80;
const MAX_SEARCH_MATCHES_PER_FILE = 5;

/** Most entries one list returns. */
const MAX_LISTED_ENTRIES = 300;

/**
 * A look at the project a model asks for before it answers: `list` the files and folders in folder `path`, `read`
 * file `path` (all of it, or lines `startLine` to `endLine`), or `search` the files under `path` for the regular
 * expression `pattern`. Paths are relative to the project, `""` or `"."` for its top.
 */
export const ProjectToolCallSchema = z.strictObject({
  tool: z.enum(["list", "read", "search"]),
  path: z.string(),
  /** For `search`: an extended regular expression, matched ignoring case. Empty otherwise. */
  pattern: z.string(),
  /** For `read`: the first line to show, from 1; 0 reads from the top. */
  startLine: z.number().int().min(0),
  /** For `read`: the last line to show; 0 reads to the end, or `DEFAULT_READ_LINES` past `startLine`. */
  endLine: z.number().int().min(0),
});
export type ProjectToolCall = z.infer<typeof ProjectToolCallSchema>;

/** What a role answers while it explores: the tools it wants run, empty when it has what it needs. */
export const ExploreOutputSchema = z.strictObject({
  tools: z.array(ProjectToolCallSchema).max(MAX_EXPLORE_CALLS_PER_ROUND),
  /** What the role is looking for and why, shown in the chat as it works. See `SAY_GUIDE`. */
  say: ToolNarrationSchema,
});
export type ExploreOutput = z.infer<typeof ExploreOutputSchema>;

/** One tool that ran, and what the model was shown. */
export interface ProjectToolResult {
  call: ProjectToolCall;
  output: string;
}

/** Where the project's files come from: a commit, or the working tree. */
export interface ProjectSource {
  /** Every project file a tool may see, as POSIX paths relative to the project, with private paths left out. */
  paths: readonly string[];
  read: FileReader;
  search(pattern: string, paths: readonly string[]): Promise<GrepMatch[]>;
}

/** Instructions for a role, added to its own, while it may look at the project before it answers. */
export const EXPLORE_GUIDE =
  "Before you answer, you can look at the project: the request lists every project file, but shows the text of only " +
  "some of them, so code you need may be missing. Don't answer yet. Reply only with tools: what you want to look " +
  'at, as {tool, path, pattern, startLine, endLine}. {"tool": "search", "path": "src", "pattern": "createUser|' +
  'UserService", "startLine": 0, "endLine": 0} finds the lines that match a regular expression (ignoring case) ' +
  'in the files under a folder or in one file ("" for the whole project). {"tool": "read", "path": "src/app.ts", ' +
  '"pattern": "", "startLine": 0, "endLine": 0} returns a file\'s text with line numbers; set startLine and ' +
  'endLine to read just those lines of a long file. {"tool": "list", "path": "src", "pattern": "", "startLine": 0, ' +
  '"endLine": 0} lists a folder. Look for the existing code your answer builds on or must not duplicate: search ' +
  "for names before you assume something doesn't exist, then read what you find. Ask for several tools at once. " +
  `You get up to ${MAX_EXPLORE_ROUNDS} rounds. Reply with tools empty as soon as you have what you need, or ` +
  `straight away if the request already shows enough. ${SAY_GUIDE}`;

/**
 * Lets a model look at project files on demand: list folders, search, and read files or lines of them. Reads only the
 * source's paths, so private files (LarkCode's state, `.git`) and anything outside the project stay out of reach, env
 * files show with their values hidden, and nothing is written. Several roles in one step can share an explorer: each role explores once, and every later
 * call sees everything found so far.
 */
export class ProjectExplorer {
  /** What the tools found so far, in the order they ran. */
  readonly results: ProjectToolResult[] = [];
  private readonly explored = new Set<Role>();
  private readonly fileSet: ReadonlySet<string>;
  private outputChars = 0;
  /** How many tool calls, and characters of their output, may run in all (raised by `lookAgain`). */
  private callLimit = MAX_EXPLORE_CALLS;
  private charLimit = MAX_EXPLORE_TOTAL_CHARS;
  /** How far the limits on calls and output reach past the ordinary ones (see `windowScale`). */
  private scale = 1;
  /** The most characters all looks together may show, on a model with a small context window (see `limitOutput`). */
  private maxChars = Number.POSITIVE_INFINITY;
  /** What the next look is for, added to the explore guide (see `lookAgain`). */
  private focus: string | undefined;

  /**
   * @param source where files come from.
   * @param options.isComplete true when the request already shows every file in full, so there is nothing to look
   *   for and roles answer straight away.
   */
  constructor(
    private readonly source: ProjectSource,
    private readonly options: { isComplete: boolean },
  ) {
    this.fileSet = new Set(source.paths);
  }

  /**
   * Keeps everything the tools show within about `maxTokens`, for the model about to be asked: its context window may
   * have less room than the usual limits allow. `scale` raises those limits for a larger one (see `windowScale`).
   */
  limitOutput(maxTokens: number, scale = 1): void {
    this.maxChars = maxTokens * CHARS_PER_TOKEN;
    this.callLimit = Math.floor((this.callLimit / this.scale) * scale);
    this.charLimit = (this.charLimit / this.scale) * scale;
    this.scale = scale;
  }

  /** About how many tokens the tools' output adds to `role`'s next request: what they found, or may still find. */
  expectedTokens(role: Role): number {
    const chars = this.shouldExplore(role)
      ? Math.max(this.outputChars, Math.min(this.charLimit, this.maxChars))
      : this.outputChars;
    return Math.ceil(chars / CHARS_PER_TOKEN);
  }

  /** Whether `role` should explore before its answer: the request leaves files out, and it hasn't explored yet. */
  shouldExplore(role: Role): boolean {
    return !this.options.isComplete && !this.explored.has(role);
  }

  /**
   * Lets `role` look at the project before it answers: asks it, with its own request's messages and `EXPLORE_GUIDE`,
   * which tools it wants, runs them, and asks again with the results, until it asks for none or `MAX_EXPLORE_ROUNDS`
   * run out. Marks `role` explored, so its later calls in the same step (retries, follow-ups) reuse what it found.
   */
  async explore(
    ask: (messages: Message[]) => Promise<ExploreOutput>,
    request: { role: Role; messages: readonly Message[] },
  ): Promise<void> {
    this.explored.add(request.role);
    for (let round = 1; round <= MAX_EXPLORE_ROUNDS; round++) {
      if (this.isSpent()) return;
      const roundsLeft = MAX_EXPLORE_ROUNDS - round;
      const { tools, say } = await ask(withPerCallText(request.messages, this.exploreNote(roundsLeft)));
      if (tools.length === 0) return;
      if (say.trim()) narrate(say.trim());
      for (const call of tools) {
        if (this.isSpent()) break;
        const output = this.fitOutput(await this.run(call));
        this.outputChars += output.length;
        this.results.push({ call, output });
      }
    }
  }

  /**
   * Lets `role` look at the project once more, with a fresh allowance of tools, for `focus` (one or two sentences on
   * what to look for). A fix round uses it: the first look came before anything failed, so it couldn't follow the
   * error to the file or setting it names. What was found before stays in every later request.
   */
  lookAgain(role: Role, focus: string): void {
    this.explored.delete(role);
    this.focus = focus;
    this.callLimit = this.results.length + Math.floor(MAX_FIX_LOOK_CALLS * this.scale);
    this.charLimit = this.outputChars + MAX_FIX_LOOK_CHARS * this.scale;
  }

  /** `messages` with what the tools found added to the last user message; unchanged when nothing ran. */
  withFindings(messages: readonly Message[]): Message[] {
    const findings = renderFindings(this.results);
    return findings === undefined ? [...messages] : withPerCallText(messages, findings);
  }

  /** Runs one tool. Never throws for a bad path or pattern: the model is told what went wrong instead. */
  async run(call: ProjectToolCall): Promise<string> {
    const path = normalisePath(call.path);
    try {
      switch (call.tool) {
        case "list":
          return this.list(path);
        case "read":
          return await this.read(path, call);
        case "search":
          return await this.search(path, call.pattern);
      }
    } catch (err) {
      return `Failed: ${errorMessage(err)}`;
    }
  }

  /** `output`, cut when it is longer than what is left of `maxChars`. */
  private fitOutput(output: string): string {
    const room = this.maxChars - this.outputChars;
    if (output.length <= room) return output;
    return `${output.slice(0, Math.max(0, room))}\n... (cut: no room for more in this request)`;
  }

  private cut(text: string, hint: string): string {
    const most = Math.floor(MAX_EXPLORE_OUTPUT_CHARS * this.scale);
    if (text.length <= most) return text;
    return `${text.slice(0, most)}\n... (cut: ${text.length - most} more characters; ${hint})`;
  }

  private isSpent(): boolean {
    return this.results.length >= this.callLimit || this.outputChars >= Math.min(this.charLimit, this.maxChars);
  }

  private exploreNote(roundsLeft: number): string {
    const findings = renderFindings(this.results);
    const last =
      roundsLeft === 0 ? "This is the last round of tools." : `${roundsLeft} more round(s) of tools after this one.`;
    const focus = this.focus === undefined ? "" : ` ${this.focus}`;
    return `${findings === undefined ? "" : `${findings}\n\n`}${EXPLORE_GUIDE}${focus} ${last}`;
  }

  private list(folder: string): string {
    if (this.fileSet.has(folder)) return `${folder} is a file, not a folder: read it instead.`;
    const prefix = folder === "" ? "" : `${folder}/`;
    const entries = new Map<string, number>();
    for (const path of this.source.paths) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf("/");
      const entry = slash === -1 ? rest : `${rest.slice(0, slash)}/`;
      entries.set(entry, (entries.get(entry) ?? 0) + 1);
    }
    if (entries.size === 0) return `No folder ${folder} in the project.`;
    const lines = [...entries]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([entry, count]) => (entry.endsWith("/") ? `${entry} (${count} files)` : entry));
    const shown = lines.slice(0, MAX_LISTED_ENTRIES);
    const more = lines.length - shown.length;
    return `${shown.join("\n")}${more > 0 ? `\n... and ${more} more` : ""}`;
  }

  private async read(path: string, call: ProjectToolCall): Promise<string> {
    if (!this.fileSet.has(path)) return `No file ${path} in the project. Search or list to find the right path.`;
    const content = await this.source.read(path);
    if (content === undefined) return `No file ${path} in the project.`;
    if (isBinaryContent(content)) return `${path} is a binary file.`;
    const lines = content.split("\n");
    if (lines.at(-1) === "") lines.pop();
    const [first, last] = call.startLine > 0 ? lineRange(call) : [1, lines.length];
    const end = Math.min(last, lines.length);
    if (first > lines.length) return `${path} has only ${lines.length} lines.`;
    const numbered = lines.slice(first - 1, end).map((line, i) => `${first + i}| ${line}`);
    const text = this.cut(numbered.join("\n"), "set startLine and endLine to read the rest");
    return `${path}, lines ${first}-${end} of ${lines.length}:\n${text}`;
  }

  private async search(path: string, pattern: string): Promise<string> {
    if (pattern.trim() === "") return "pattern is empty: give a regular expression to search for.";
    const scope = path === "" ? [] : [path];
    if (path !== "" && !this.fileSet.has(path) && !this.source.paths.some((p) => p.startsWith(`${path}/`))) {
      return `No file or folder ${path} in the project.`;
    }
    const stillMatches = hiddenLineTest(pattern);
    const matches = (await this.source.search(pattern, scope)).flatMap((match) => {
      if (!this.fileSet.has(match.path)) return [];
      if (!isEnvFile(match.path)) return [match];
      // A line counts only when it matches with its value hidden, or a search would tell what a secret contains.
      const text = hideEnvLine(match.text);
      return text !== undefined && stillMatches(text) ? [{ ...match, text }] : [];
    });
    if (matches.length === 0) return "No matches.";
    const shown = matches.slice(0, MAX_SEARCH_MATCHES).map((m) => `${m.path}:${m.line}: ${m.text.trim()}`);
    const more = matches.length - shown.length;
    return this.cut(
      `${shown.join("\n")}${more > 0 ? `\n... and ${more} more matches: narrow the path or pattern` : ""}`,
      "narrow the path or pattern",
    );
  }
}

/**
 * Whether an env-file line, with its value hidden, still matches the search `pattern` (git's extended regular
 * expression, ignoring case, read as a JavaScript one). A pattern JavaScript can't read matches nothing.
 */
function hiddenLineTest(pattern: string): (line: string) => boolean {
  try {
    const regex = new RegExp(pattern, "i");
    return (line) => regex.test(line);
  } catch {
    return () => false;
  }
}

/** A source for the project as committed in `sha`. */
export function commitSource(git: GitHelper, sha: string, paths: readonly string[]): ProjectSource {
  return {
    paths: paths.filter((path) => !isPrivatePath(path)),
    read: async (path) => hideIfEnvFile(git.cwd, path, await git.tryShowFile(sha, path)),
    search: (pattern, scope) => git.grep({ pattern, sha, paths: scope, maxPerFile: MAX_SEARCH_MATCHES_PER_FILE }),
  };
}

/** A source for the project's working tree at `root`. */
export function workingTreeSource(git: GitHelper, root: string, paths: readonly string[]): ProjectSource {
  return {
    paths: paths.filter((path) => !isPrivatePath(path)),
    read: workingTreeReader(root),
    search: (pattern, scope) => git.grep({ pattern, paths: scope, maxPerFile: MAX_SEARCH_MATCHES_PER_FILE }),
  };
}

/** An explorer for a step whose request shows `snapshot`: it only explores when the snapshot left files out. */
export function snapshotExplorer(
  source: (paths: readonly string[]) => ProjectSource,
  snapshot: ProjectSnapshot,
): ProjectExplorer {
  return new ProjectExplorer(source(snapshot.paths), {
    isComplete: snapshot.omitted.length === 0 && snapshot.listing === undefined,
  });
}

/**
 * An explorer for a step whose request shows only some files of commit `sha` (such as a chunk's own files), so its
 * roles always get the chance to look around.
 */
export async function commitExplorer(git: GitHelper, sha: string): Promise<ProjectExplorer> {
  return new ProjectExplorer(commitSource(git, sha, await git.listFilesAt(sha)), {
    isComplete: false,
  });
}

/** What the tools found, as prompt text, or undefined before any ran. */
export function renderFindings(results: readonly ProjectToolResult[]): string | undefined {
  if (results.length === 0) return undefined;
  const blocks = results.map(({ call, output }, i) => {
    return `--- look ${i + 1}: ${describeCall(call)} ---\n${output}\n--- end of look ${i + 1} ---`;
  });
  return `What you found when you looked at the project:\n${blocks.join("\n\n")}`;
}

/** A tool call in words, such as `search "createUser" in src`. */
export function describeCall(call: ProjectToolCall): string {
  const path = normalisePath(call.path) || "the project";
  switch (call.tool) {
    case "list":
      return `list ${path}`;
    case "read":
      return call.startLine > 0 ? `read ${path} lines ${lineRange(call).join("-")}` : `read ${path}`;
    case "search":
      return `search ${JSON.stringify(call.pattern)} in ${path}`;
  }
}

/** The first and last line a read asks for, from `startLine`. */
function lineRange(call: ProjectToolCall): [number, number] {
  const last = call.endLine >= call.startLine ? call.endLine : call.startLine + DEFAULT_READ_LINES - 1;
  return [call.startLine, last];
}

/** A model's path as a project path: POSIX, no leading `./` or `/`, no trailing `/`; `""` for the top. */
function normalisePath(path: string): string {
  const parts = path
    .trim()
    .split(/[\\/]+/)
    .filter((part) => part !== "" && part !== ".");
  return parts.join("/");
}
