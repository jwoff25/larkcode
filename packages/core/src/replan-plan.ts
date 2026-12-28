import { type ChunkId, ChunkIdSchema, type Drift, type PlanChunk, type PlanDiffEntry } from "@larkcode/schema";
import { z } from "zod";
import { chunkIdAt, type PlanIssue } from "./chunk-plan.js";
import { FileContentSchema, refineUniquePaths, WritablePathSchema } from "./file-content.js";

/** How many re-plans the chunker may write before LarkCode gives up: the first try plus two fixes. */
export const MAX_REPLAN_ROUNDS = 3;

/** Whether a chunk is still to do, so a re-plan may regenerate it. Done, presented and skipped chunks stay. */
export function isOpen(chunk: PlanChunk): boolean {
  return chunk.status === "pending" || chunk.status === "partial";
}

/**
 * The chunks after the trigger that a change affects (PLAN.md section 5, step 2), in plan order. A chunk still to do
 * is affected when it changes a file in `changedFiles`, depends on the trigger chunk or on an affected chunk, or is
 * one of `seeds`. An affected chunk's files count as changed for the chunks after it, since their planned contents
 * were built on its old version. Pure.
 */
export function affectedChunkIds(
  remaining: readonly PlanChunk[],
  change: { triggerId: ChunkId; changedFiles: readonly string[]; seeds?: readonly ChunkId[] },
): ChunkId[] {
  const changed = new Set(change.changedFiles);
  const seeds = new Set(change.seeds ?? []);
  const affected = new Set<ChunkId>();
  for (const chunk of remaining) {
    if (!isOpen(chunk)) continue;
    const isAffected =
      seeds.has(chunk.id) ||
      chunk.files.some((file) => changed.has(file)) ||
      chunk.dependsOn.some((dep) => dep === change.triggerId || affected.has(dep));
    if (!isAffected) continue;
    affected.add(chunk.id);
    for (const file of chunk.files) changed.add(file);
  }
  return remaining.filter((c) => affected.has(c.id)).map((c) => c.id);
}

/** An unaffected chunk, kept as it is. */
export const KeepEntrySchema = z.strictObject({ kind: z.literal("keep"), id: ChunkIdSchema });

/** A regenerated chunk: it takes over zero or more affected chunks and gives every one of its files in full. */
export const NewEntrySchema = z.strictObject({
  kind: z.literal("new"),
  /** The id of a chunk it replaces (a modified chunk), or a new one (an added chunk). */
  id: ChunkIdSchema,
  replaces: z.array(ChunkIdSchema),
  title: z.string().min(1).max(100),
  intent: z.string().min(1),
  files: z
    .array(WritablePathSchema)
    .min(1)
    .superRefine((files, ctx) =>
      refineUniquePaths(
        files.map((path) => ({ path })),
        ctx,
      ),
    ),
  dependsOn: z.array(ChunkIdSchema),
  verify: z.string().min(1),
  boilerplate: z.boolean(),
  /** Full contents of each of its files after this chunk. */
  contents: z.array(FileContentSchema).superRefine(refineUniquePaths),
  /** One sentence on why the chunk was added or changed, for the plan diff. */
  reason: z.string().min(1),
});
export type NewEntry = z.infer<typeof NewEntrySchema>;

/** An affected chunk dropped without a replacement. */
export const RemovedEntrySchema = z.strictObject({ id: ChunkIdSchema, reason: z.string().min(1) });

/** The re-planner's output: every chunk after the trigger, in order, and the affected chunks it dropped. */
export interface ReplanOutput {
  chunks: (z.infer<typeof KeepEntrySchema> | NewEntry)[];
  removed: z.infer<typeof RemovedEntrySchema>[];
}

/** The plan around the trigger, as the re-plan's checks see it. */
export interface ReplanShape {
  /** Every chunk up to and including the trigger. */
  done: readonly PlanChunk[];
  /** Every chunk after the trigger, in the old plan's order. */
  remaining: readonly PlanChunk[];
  affected: readonly ChunkId[];
}

/** The lowest chunk id no chunk in the old plan uses, offered to the re-planner for added chunks. */
export function nextFreeChunkId(shape: Pick<ReplanShape, "done" | "remaining">): ChunkId {
  const highest = Math.max(0, ...[...shape.done, ...shape.remaining].map((c) => Number(c.id)));
  return chunkIdAt(highest);
}

/**
 * Problems that make a re-plan impossible to stage: unaffected chunks not kept in their order, affected chunks not
 * replaced or removed exactly once, ids already in use, dependencies on chunks that don't come earlier, contents that
 * don't match a chunk's files, and new chunks that change a file a later kept chunk overwrites. Pure, so it runs
 * inside schema validation and its messages go back to the model.
 */
export function replanStructureIssues(output: ReplanOutput, shape: ReplanShape): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const affected = new Set(shape.affected);
  const oldIds = new Set([...shape.done, ...shape.remaining].map((c) => c.id));
  const byId = new Map(shape.remaining.map((c) => [c.id, c]));

  const expectedKeeps = shape.remaining.filter((c) => !affected.has(c.id)).map((c) => c.id);
  const keeps = output.chunks.flatMap((entry) => (entry.kind === "keep" ? [entry.id] : []));
  if (keeps.join(",") !== expectedKeeps.join(",")) {
    issues.push({
      path: ["chunks"],
      message: `keep every unaffected chunk, in its order, as {"kind":"keep"}: ${expectedKeeps.join(", ") || "(none)"}; you kept ${keeps.join(", ") || "none"}`,
    });
  }

  const uses = new Map<ChunkId, number>();
  const countUse = (id: ChunkId, path: (string | number)[]) => {
    if (!affected.has(id)) {
      issues.push({
        path,
        message: `${id} isn't an affected chunk; only ${[...affected].join(", ")} can be replaced or removed`,
      });
    }
    uses.set(id, (uses.get(id) ?? 0) + 1);
  };
  output.chunks.forEach((entry, i) => {
    if (entry.kind === "new") for (const id of entry.replaces) countUse(id, ["chunks", i, "replaces"]);
  });
  output.removed.forEach((entry, i) => {
    countUse(entry.id, ["removed", i, "id"]);
  });
  for (const id of affected) {
    const count = uses.get(id) ?? 0;
    if (count !== 1) {
      issues.push({
        path: ["chunks"],
        message: `affected chunk ${id} must be replaced by exactly one new chunk or listed in removed, not ${count} times`,
      });
    }
  }

  const laterKeptFiles = output.chunks.map((_, i) => keptFilesAfter(output, i, byId));
  const earlier = new Set(shape.done.map((c) => c.id));
  const freeId = nextFreeChunkId(shape);
  output.chunks.forEach((entry, i) => {
    const at = (...rest: (string | number)[]) => ["chunks", i, ...rest];
    if (entry.kind === "keep") {
      earlier.add(entry.id);
      return;
    }
    if (earlier.has(entry.id) || (oldIds.has(entry.id) && !entry.replaces.includes(entry.id))) {
      issues.push({
        path: at("id"),
        message: `chunk id ${entry.id} is already used; a new chunk takes the id of a chunk it replaces, or a new id from ${freeId} on`,
      });
    }
    for (const dep of entry.dependsOn) {
      if (!earlier.has(dep)) {
        issues.push({
          path: at("dependsOn"),
          message: `chunk ${entry.id} depends on ${dep}, which isn't an earlier chunk in the new plan`,
        });
      }
    }
    const contentPaths = new Set(entry.contents.map((f) => f.path));
    for (const file of entry.files) {
      if (!contentPaths.has(file)) {
        issues.push({ path: at("contents"), message: `chunk ${entry.id} lists ${file} but gives no contents for it` });
      }
      const keeper = laterKeptFiles[i]?.get(file);
      if (keeper !== undefined) {
        issues.push({
          path: at("files"),
          message: `chunk ${entry.id} changes ${file}, which kept chunk ${keeper} rewrites later; leave ${file} alone`,
        });
      }
    }
    for (const path of contentPaths) {
      if (!entry.files.includes(path)) {
        issues.push({
          path: at("contents"),
          message: `chunk ${entry.id} gives contents for ${path}, which isn't in its files`,
        });
      }
    }
    earlier.add(entry.id);
  });
  return issues;
}

/** Each file a kept chunk after position `index` writes, with the first such chunk. Skipped chunks write nothing. */
function keptFilesAfter(
  output: ReplanOutput,
  index: number,
  byId: ReadonlyMap<ChunkId, PlanChunk>,
): Map<string, ChunkId> {
  const files = new Map<string, ChunkId>();
  for (const entry of output.chunks.slice(index + 1)) {
    const kept = entry.kind === "keep" ? byId.get(entry.id) : undefined;
    if (!kept || kept.status === "skipped") continue;
    for (const file of kept.files) if (!files.has(file)) files.set(file, kept.id);
  }
  return files;
}

/** The re-plan output schema for one plan shape: entries plus `replanStructureIssues`. */
export function replanOutputSchema(shape: ReplanShape): z.ZodType<ReplanOutput> {
  return z
    .strictObject({
      chunks: z.array(z.discriminatedUnion("kind", [KeepEntrySchema, NewEntrySchema])),
      removed: z.array(RemovedEntrySchema),
    })
    .superRefine((output, ctx) => {
      for (const issue of replanStructureIssues(output, shape)) {
        ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
      }
    });
}

/**
 * The remaining chunks as the re-plan leaves them. Kept chunks are unchanged apart from their line count; new ones
 * start pending, and a modified chunk keeps the rejected attempts of the chunk whose id it took. `changedLines[i]`
 * belongs to `output.chunks[i]`.
 */
export function replannedChunks(
  output: ReplanOutput,
  remaining: readonly PlanChunk[],
  changedLines: readonly number[],
): PlanChunk[] {
  const byId = new Map(remaining.map((c) => [c.id, c]));
  return output.chunks.map((entry, i) => {
    const old = byId.get(entry.id);
    if (entry.kind === "keep") {
      if (!old) throw new Error(`replannedChunks: no chunk ${entry.id} to keep`);
      return old.status === "skipped" ? old : { ...old, estLines: changedLines[i] ?? old.estLines };
    }
    return {
      id: entry.id,
      title: entry.title,
      intent: entry.intent,
      files: entry.files,
      estLines: changedLines[i] ?? 0,
      dependsOn: entry.dependsOn,
      verify: entry.verify,
      status: "pending",
      attempts: entry.replaces.includes(entry.id) ? (old?.attempts ?? []) : [],
      boilerplate: entry.boilerplate,
    };
  });
}

/**
 * The plan diff (PLAN.md section 5, step 5): each new chunk as modified (or unchanged, when listed in
 * `unchangedIds`) when it took a replaced chunk's id, otherwise added; then each affected chunk whose id no new chunk
 * took, as removed. Kept chunks don't appear.
 */
export function planDiff(
  output: ReplanOutput,
  shape: Pick<ReplanShape, "remaining" | "affected">,
  unchangedIds: ReadonlySet<ChunkId>,
): PlanDiffEntry[] {
  const newEntries = output.chunks.filter((entry): entry is NewEntry => entry.kind === "new");
  const changed = newEntries.map((entry): PlanDiffEntry => {
    const kind = !entry.replaces.includes(entry.id) ? "added" : unchangedIds.has(entry.id) ? "unchanged" : "modified";
    return { kind, chunkId: entry.id, title: entry.title, reason: entry.reason };
  });
  const reused = new Set(newEntries.filter((e) => e.replaces.includes(e.id)).map((e) => e.id));
  const removed = shape.affected
    .filter((id) => !reused.has(id))
    .map((id): PlanDiffEntry => {
      const title = shape.remaining.find((c) => c.id === id)?.title ?? id;
      const dropped = output.removed.find((r) => r.id === id);
      const successor = newEntries.find((e) => e.replaces.includes(id));
      const reason = dropped?.reason ?? (successor ? `Replaced by ${successor.id}: ${successor.reason}` : "Removed.");
      return { kind: "removed", chunkId: id, title, reason };
    });
  return [...changed, ...removed];
}

/** The drift metric for a plan diff and the answer-key lines it moved. */
export function driftOf(diff: readonly PlanDiffEntry[], answerKeyLines: number): Drift {
  const count = (kind: PlanDiffEntry["kind"]) => diff.filter((d) => d.kind === kind).length;
  return {
    chunksAdded: count("added"),
    chunksRemoved: count("removed"),
    chunksModified: count("modified"),
    answerKeyLines,
  };
}
