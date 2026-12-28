import { estimateTokens, type ModelProvider } from "@larkcode/providers";
import { promptAllowance, windowScale } from "./context-window.js";
import { type RequestFocus, relevantFiles } from "./relevant-files.js";
import { type ProjectSnapshot, renderFile } from "./snapshot.js";

/**
 * A project up to this many tokens is sent whole: looking files up would cost more than sending them. More on a model
 * with a large context window (see `windowScale`), as is the limit below.
 */
export const WHOLE_PROJECT_TOKENS = 12_000;

/** The most tokens of a larger project a prompt starts with. */
export const MAX_PROJECT_TOKENS = 30_000;

/** The most of a project a chunk with a lean start gets besides its own files: enough to know its way around. */
export const LEAN_PROJECT_TOKENS = 8_000;

/** The most of the project's allowance its list of files may take before folders stand in for the files in them. */
const LISTING_SHARE = 0.35;

/** Options for `snapshotFor`. */
export interface SnapshotForOptions {
  /** How many tokens the prompt's designs take (see `promptAllowance`). */
  reserved?: number;
  /**
   * True for a prompt that is sent again with every step of a loop, such as a chunk's. A large context window has room
   * for more of the project, but every step would pay for it, and the model can read what it turns out to need.
   */
  isRepeated?: boolean;
  /** The most tokens of the project to send, when that should be fewer than `MAX_PROJECT_TOKENS`. */
  maxTokens?: number;
}

/**
 * `snapshot` as the models about to be asked something get it: a small project whole, and of a larger one only the
 * files that matter to `focus`, within what the smallest context window among `providers` allows. The other files stay
 * in the list, and roles look them up when they need them.
 */
export async function snapshotFor(
  snapshot: ProjectSnapshot,
  providers: readonly ModelProvider[],
  focus: RequestFocus,
  { reserved = 0, isRepeated = false, maxTokens = Number.POSITIVE_INFINITY }: SnapshotForOptions = {},
): Promise<ProjectSnapshot> {
  const allowances = await Promise.all(providers.map((provider) => promptAllowance(provider, reserved)));
  const scale = isRepeated ? 1 : Math.min(...providers.map(windowScale));
  const allowed = Math.min(maxTokens, MAX_PROJECT_TOKENS * scale, ...allowances.map(({ project }) => project));
  if (snapshotTokens(snapshot) <= Math.min(allowed, WHOLE_PROJECT_TOKENS * scale)) return snapshot;
  return focusSnapshot(snapshot, focus, allowed);
}

/**
 * `snapshot` with the contents of only the files relevant to `focus` (see `relevantFiles`), the most relevant first
 * to get a place, in at most about `maxTokens` tokens of prompt. Lists folders instead of files when the list alone is
 * too long.
 */
export function focusSnapshot(snapshot: ProjectSnapshot, focus: RequestFocus, maxTokens: number): ProjectSnapshot {
  const pathTokens = estimateTokens(snapshot.paths.join("\n"));
  const listing =
    pathTokens > maxTokens * LISTING_SHARE ? folderListing(snapshot.paths, maxTokens * LISTING_SHARE) : undefined;
  let room = maxTokens - (listing ? estimateTokens(listing.join("\n")) : pathTokens);
  const contents = new Map(snapshot.files.map((file) => [file.path, file.content]));
  const shown = new Set<string>();
  for (const path of relevantFiles(snapshot.files, focus)) {
    const tokens = estimateTokens(renderFile(path, contents.get(path) ?? ""));
    // One that is too long leaves its place to the next: the model can look up the part it needs.
    if (tokens > room) continue;
    shown.add(path);
    room -= tokens;
  }
  const left = snapshot.files.filter((file) => !shown.has(file.path)).map((file) => file.path);
  return {
    ...snapshot,
    // In the project's order, not by relevance, so similar requests start alike and reuse the provider's prompt cache.
    files: snapshot.files.filter((file) => shown.has(file.path)),
    omitted: [...snapshot.omitted, ...left].sort(),
    ...(listing ? { listing } : {}),
  };
}

/** About how many tokens `snapshot` takes in a prompt. */
function snapshotTokens(snapshot: ProjectSnapshot): number {
  return snapshot.files.reduce(
    (sum, file) => sum + estimateTokens(renderFile(file.path, file.content)),
    estimateTokens(snapshot.paths.join("\n")),
  );
}

/**
 * The project's top files and folders in at most about `maxTokens`, as deep as fits: `src/chat/ (12 files)` stands in
 * for everything in that folder.
 */
export function folderListing(paths: readonly string[], maxTokens: number): string[] {
  const deepest = Math.max(1, ...paths.map((path) => path.split("/").length - 1));
  for (let depth = deepest; depth >= 1; depth--) {
    const lines = listToDepth(paths, depth);
    if (estimateTokens(lines.join("\n")) <= maxTokens) return lines;
  }
  const top = listToDepth(paths, 1);
  const shown: string[] = [];
  let total = 0;
  for (const line of top) {
    total += estimateTokens(`${line}\n`);
    if (total > maxTokens) break;
    shown.push(line);
  }
  return [...shown, `... and ${top.length - shown.length} more`];
}

/** Every path with at most `depth` folders, and one line for each folder at that depth that holds more below it. */
function listToDepth(paths: readonly string[], depth: number): string[] {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const parts = path.split("/");
    const entry = parts.length <= depth ? path : `${parts.slice(0, depth).join("/")}/`;
    counts.set(entry, (counts.get(entry) ?? 0) + 1);
  }
  return [...counts].map(([entry, count]) =>
    entry.endsWith("/") ? `${entry} (${count} file${count === 1 ? "" : "s"})` : entry,
  );
}
