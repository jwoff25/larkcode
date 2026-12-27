import { estimateTokens, type ModelProvider } from "@larkcode/providers";
import { modelName, reportActivity } from "./activity.js";
import { promptAllowance } from "./context-window.js";
import { type ProjectSnapshot, renderFile } from "./snapshot.js";

/** The most of the project's allowance its list of files may take before folders stand in for the files in them. */
const LISTING_SHARE = 0.35;

/**
 * `snapshot` as it fits the models about to be shown it: the smallest context window among `providers` decides. Large
 * files are left out first; roles look those up when they need them. Says so in the chat when it leaves any out.
 */
export async function snapshotFor(
  snapshot: ProjectSnapshot,
  providers: readonly ModelProvider[],
): Promise<ProjectSnapshot> {
  const allowances = await Promise.all(
    providers.map(async (provider) => ({ provider, tokens: (await promptAllowance(provider)).project })),
  );
  const [smallest] = allowances.sort((a, b) => a.tokens - b.tokens);
  if (!smallest) return snapshot;
  const fitted = fitSnapshot(snapshot, smallest.tokens);
  if (fitted !== snapshot) {
    const shown = fitted.files.length;
    reportActivity({
      key: `project-fit:${smallest.provider.id}`,
      message:
        `The whole project doesn't fit in ${modelName(smallest.provider.id)}'s context window, so I'm sending ` +
        `${shown} of its ${snapshot.files.length + snapshot.omitted.length} files and looking up the others when they're needed.`,
      done: true,
      isNote: true,
    });
  }
  return fitted;
}

/**
 * `snapshot` in at most about `maxTokens` tokens of prompt: leaves out the contents of the largest files first, so as
 * many files as possible stay, and lists folders instead of files when the list alone is too long. Returns `snapshot`
 * itself when it fits.
 */
export function fitSnapshot(snapshot: ProjectSnapshot, maxTokens: number): ProjectSnapshot {
  const contents = snapshot.files.map((file) => ({
    file,
    tokens: estimateTokens(renderFile(file.path, file.content)),
  }));
  const pathTokens = estimateTokens(snapshot.paths.join("\n"));
  let total = pathTokens + contents.reduce((sum, { tokens }) => sum + tokens, 0);
  if (total <= maxTokens) return snapshot;

  const listing =
    pathTokens > maxTokens * LISTING_SHARE ? folderListing(snapshot.paths, maxTokens * LISTING_SHARE) : undefined;
  if (listing) total += estimateTokens(listing.join("\n")) - pathTokens;
  const dropped = new Set<string>();
  for (const { file, tokens } of contents.toSorted((a, b) => b.tokens - a.tokens)) {
    if (total <= maxTokens) break;
    dropped.add(file.path);
    // The prompt names each file left out, unless folders are listed.
    total -= tokens - (listing ? 0 : estimateTokens(file.path));
  }
  return {
    ...snapshot,
    files: snapshot.files.filter((file) => !dropped.has(file.path)),
    omitted: [...snapshot.omitted, ...dropped].sort(),
    ...(listing ? { listing } : {}),
  };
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
