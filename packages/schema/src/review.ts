import { z } from "zod";
import { FileChangeSchema } from "./chunk.js";
import { ChunkIdSchema, GitShaSchema, ProjectPathSchema } from "./common.js";

/** What a user's edit is, as the reconciler sees it (PLAN.md section 5). */
export const EditCategorySchema = z.enum(["partial", "bug", "style", "early-work", "direction-change"]);
export type EditCategory = z.infer<typeof EditCategorySchema>;

/** Hunk ids are `h1`, `h2`, ... in diff order. */
export const HunkIdSchema = z.string().regex(/^h[1-9]\d*$/, "hunk id must look like h1");

/** One hunk of the user's edits: a unified diff of one changed region of one file. */
export const HunkSchema = z.strictObject({
  id: HunkIdSchema,
  file: ProjectPathSchema,
  /** The file's diff header followed by this one hunk, so it reads as a diff on its own. */
  patch: z.string().min(1),
});
export type Hunk = z.infer<typeof HunkSchema>;

/** A change LarkCode offers to make for the user, who accepts or rejects it. Never applied without their say. */
export const ProposalSchema = z.strictObject({
  /** The review's `editsSha` with the proposed files written over it (objects only). It passed setup and build. */
  sha: GitShaSchema,
  /** Per-file diffs from `editsSha`. */
  changes: z.array(FileChangeSchema).min(1),
});
export type Proposal = z.infer<typeof ProposalSchema>;

/** The user's answer to a proposal. */
export const DecisionSchema = z.enum(["pending", "accepted", "rejected"]);
export type Decision = z.infer<typeof DecisionSchema>;

const itemBase = {
  hunks: z.array(HunkIdSchema).min(1),
  /** One sentence on what the edit does. */
  summary: z.string().min(1),
  /** The reconciler's confidence in the category, from 0 to 1. */
  confidence: z.number().min(0).max(1),
};

/** A style difference that doesn't change behaviour; recorded in `conventions.md`. */
export const StyleItemSchema = z.strictObject({
  ...itemBase,
  category: z.literal("style"),
  /** The convention, as one line for `conventions.md`. */
  convention: z.string().min(1),
});

/** A bug the user introduced. Flagged with a proposed fix; never fixed silently. */
export const BugItemSchema = z.strictObject({
  ...itemBase,
  category: z.literal("bug"),
  problem: z.string().min(1),
  /** Null when there is no fix to offer; `fixProblem` then says why. */
  fix: ProposalSchema.nullable(),
  fixProblem: z.string().min(1).optional(),
  decision: DecisionSchema,
});

/** The user started changing the chunk's code and left it unfinished. LarkCode offers to complete it in their style. */
export const PartialItemSchema = z.strictObject({
  ...itemBase,
  category: z.literal("partial"),
  missing: z.string().min(1),
  /** Null when no completion could be written; `completionProblem` then says why. */
  completion: ProposalSchema.nullable(),
  completionProblem: z.string().min(1).optional(),
  decision: DecisionSchema,
});

/** Work from a later chunk, done early. That chunk is marked `skipped` (done in full) or `partial`. */
export const EarlyWorkItemSchema = z.strictObject({
  ...itemBase,
  category: z.literal("early-work"),
  chunkId: ChunkIdSchema,
  completeness: z.enum(["full", "partial"]),
});

/** A change of direction; recorded in the spec's decisions log. */
export const DirectionChangeItemSchema = z.strictObject({
  ...itemBase,
  category: z.literal("direction-change"),
  /** The spec change, as one decisions-log entry. */
  specChange: z.string().min(1),
});

/** An edit with a category: everything but an open question. */
export const ClassifiedItemSchema = z.discriminatedUnion("category", [
  StyleItemSchema,
  BugItemSchema,
  PartialItemSchema,
  EarlyWorkItemSchema,
  DirectionChangeItemSchema,
]);
export type ClassifiedItem = z.infer<typeof ClassifiedItemSchema>;

/** An edit LarkCode couldn't classify with confidence, so it asks the user what it is. */
export const AmbiguousItemSchema = z.strictObject({
  ...itemBase,
  category: z.literal("ambiguous"),
  question: z.string().min(1),
  /** The reconciler's best guess, ready to use if the user confirms it; null when it had none. */
  guess: ClassifiedItemSchema.nullable(),
});

/** One classified group of hunks in `review.json`. */
export const ReviewItemSchema = z.discriminatedUnion("category", [
  StyleItemSchema,
  BugItemSchema,
  PartialItemSchema,
  EarlyWorkItemSchema,
  DirectionChangeItemSchema,
  AmbiguousItemSchema,
]);
export type ReviewItem = z.infer<typeof ReviewItemSchema>;

/**
 * `chunks/NNN/review.json`: the user's edits to a presented chunk, split into hunks and classified, with what
 * LarkCode proposes for each. Every hunk belongs to exactly one item.
 */
export const ReviewSchema = z
  .strictObject({
    chunkId: ChunkIdSchema,
    /** The chunk as it was presented (its `appliedSha`). */
    appliedSha: GitShaSchema,
    /** A snapshot of the project with the user's edits, taken when they asked to approve. Hunks are diffs to it. */
    editsSha: GitShaSchema,
    hunks: z.array(HunkSchema).min(1),
    items: z.array(ReviewItemSchema).min(1),
  })
  .superRefine((review, ctx) => {
    const owners = new Map(review.hunks.map((h) => [h.id, 0]));
    review.items.forEach((item, i) => {
      for (const id of item.hunks) {
        const count = owners.get(id);
        if (count === undefined) {
          ctx.addIssue({ code: "custom", path: ["items", i, "hunks"], message: `there is no hunk ${id}` });
        } else {
          owners.set(id, count + 1);
        }
      }
    });
    for (const [id, count] of owners) {
      if (count !== 1) {
        ctx.addIssue({ code: "custom", path: ["items"], message: `hunk ${id} belongs to ${count} items, not 1` });
      }
    }
  });
export type Review = z.infer<typeof ReviewSchema>;
