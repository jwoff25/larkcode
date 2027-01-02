import { type Language, textOf, translator } from "@larkcode/i18n";
import type { Chunk, Plan, PlanChunk, ReplanTrigger, Review, ReviewItem } from "@larkcode/schema";
import { DECISIONS_LOG_HEADING, decisionsLogAt } from "./document-language.js";

/** A review item that still needs the user: an open question, or a proposal they haven't accepted or rejected. */
export interface PendingItem {
  /** 1-based, as the CLI numbers items. */
  number: number;
  item: ReviewItem;
}

/** The items the user must answer or decide before the chunk can be approved. */
export function pendingItems(review: Review): PendingItem[] {
  return review.items.flatMap((item, i) => (needsUser(item) ? [{ number: i + 1, item }] : []));
}

function needsUser(item: ReviewItem): boolean {
  switch (item.category) {
    case "ambiguous":
      return true;
    case "bug":
    case "partial":
      return item.decision === "pending";
    case "style":
    case "early-work":
    case "direction-change":
      return false;
    default: {
      const unhandled: never = item;
      throw new Error(`Unhandled review item: ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * `conventions.md` with each new convention added as a bullet. A convention already listed word for word isn't
 * added again.
 */
export function withConventions(text: string, conventions: readonly string[]): string {
  const existing = new Set(text.split("\n").map((line) => line.trim()));
  const added = [...new Set(conventions.map((c) => `- ${c.trim()}`))].filter((line) => !existing.has(line));
  if (added.length === 0) return text;
  return `${text.trimEnd()}\n\n${added.join("\n")}\n`;
}

/** How many of the user's earlier corrections a chunk's prompt lists (the latest), and how much of each. */
const MAX_CORRECTIONS = 12;
const MAX_CORRECTION_CHARS = 500;

/**
 * The project's conventions with what the user sent `earlier` chunks back for. A correction taught nothing beyond its
 * own chunk before, so three chunks later the same letters were squeezed again on another screen.
 */
export function withCorrections(conventions: string, earlier: readonly PlanChunk[]): string {
  const corrections = earlier.flatMap(({ title, attempts }) =>
    attempts.flatMap(({ kind, reason }) => {
      if (!reason) return [];
      const said = reason.trim().replace(/\s+/g, " ");
      const cut = said.length > MAX_CORRECTION_CHARS ? `${said.slice(0, MAX_CORRECTION_CHARS)}…` : said;
      return [`- ${kind === "fix" ? "Had fixed" : "Turned down"} in "${title}": ${cut}`];
    }),
  );
  if (corrections.length === 0) return conventions;
  return (
    `${conventions.trimEnd()}\n\nWhat the user sent earlier chunks back for. Those are settled; where the same mistake ` +
    `could be made in this chunk, don't make it:\n${corrections.slice(-MAX_CORRECTIONS).join("\n")}\n`
  );
}

/**
 * `spec.md` with each spec change added to the end of its "Decisions log" section (which is the last section that
 * LarkCode writes), or to a new one when the user removed it.
 */
export function withDecisions(
  spec: string,
  chunkTitle: string,
  changes: readonly string[],
  language: Language = "en",
): string {
  const say = translator(language);
  // Approving the same chunk again (after "larkcode back") must not log the same decision twice.
  const fresh = [
    ...new Set(changes.map((change) => `- ${say`**Changed during "${chunkTitle}"**:`} ${change.trim()}`)),
  ].filter((entry) => !`${spec}\n`.includes(`${entry}\n`));
  if (fresh.length === 0) return spec;
  const entries = fresh.join("\n");
  const heading = decisionsLogAt(spec) !== undefined ? "" : `\n\n${textOf(DECISIONS_LOG_HEADING, language)}`;
  return `${spec.trimEnd()}${heading}\n${entries}\n`;
}

/**
 * The plan with later chunks the user has already worked on marked: `skipped` when they did all of it (it won't be
 * presented), `partial` when they did some (it is rewritten to fit). A chunk that is already done keeps its status.
 */
export function withEarlyWork(plan: Plan, items: readonly ReviewItem[]): Plan {
  const marks = new Map<string, "skipped" | "partial">();
  for (const item of items) {
    if (item.category !== "early-work") continue;
    const mark = item.completeness === "full" ? "skipped" : "partial";
    if (marks.get(item.chunkId) !== "skipped") marks.set(item.chunkId, mark);
  }
  return {
    chunks: plan.chunks.map((c) => {
      const mark = marks.get(c.id);
      return mark && (c.status === "pending" || c.status === "partial") ? { ...c, status: mark } : c;
    }),
  };
}

/**
 * What changed direction when a chunk was approved, one line each, for the spec's decisions log and the re-plan: the
 * review's direction changes, and for an alternative the approach the user rejected (the latest attempt) and the one
 * that replaced it. Empty when nothing changed direction.
 */
export function replanReasons(
  planChunk: PlanChunk,
  chunk: Chunk,
  review: Review | undefined,
): { trigger: ReplanTrigger; reason: string }[] {
  const directionChanges = (review?.items ?? []).flatMap((item) =>
    item.category === "direction-change"
      ? [{ trigger: "direction-change" as const, reason: item.specChange.trim() }]
      : [],
  );
  const rejected = planChunk.attempts.at(-1);
  if (chunk.source !== "alternative" || !rejected) return directionChanges;
  const why = rejected.reason ? ` (${rejected.reason})` : "";
  const reason =
    rejected.kind === "fix"
      ? `Fixed "${rejected.summary.trim()}"${why}: ${planChunk.title}. ${planChunk.intent}`
      : `Rejected "${rejected.summary.trim()}"${why}; went with: ${planChunk.title}. ${planChunk.intent}`;
  return [{ trigger: "alternative", reason }, ...directionChanges];
}
