import { z } from "zod";
import { ChunkIdSchema, GitShaSchema } from "./common.js";

/** The most manual tests suggested for one chunk. */
export const MAX_MANUAL_TESTS = 6;

/** One check the user does by hand, such as running the app and trying the new feature. */
export const ManualTestSchema = z.strictObject({
  /** What the test checks, in a few words, such as "Empty name is refused". */
  title: z.string().min(1),
  /** What to do, one action per step, such as running a command or clicking a button. */
  steps: z.array(z.string().min(1)).min(1).max(8),
  /** What the user should see if the chunk works. */
  expected: z.string().min(1),
  /** True once the user has checked it off. */
  checked: z.boolean(),
});
export type ManualTest = z.infer<typeof ManualTestSchema>;

/**
 * `chunks/NNN/manual-tests.json`: the manual tests suggested for one presentation of a chunk, and which the user has
 * checked off. A chunk with nothing to try by hand yet (a helper nothing calls, say) has no tests and a note saying
 * why.
 */
export const ManualTestsSchema = z
  .strictObject({
    chunkId: ChunkIdSchema,
    /** The chunk as it was presented (its `appliedSha`). A chunk presented again gets new tests. */
    appliedSha: GitShaSchema,
    /** Anything the user needs before or between the tests, or why there are none; null when there's nothing. */
    note: z.string().min(1).nullable(),
    tests: z.array(ManualTestSchema).max(MAX_MANUAL_TESTS),
  })
  .refine((manual) => manual.tests.length > 0 || manual.note !== null, {
    path: ["note"],
    message: "say why there is nothing to test by hand",
  })
  .refine((manual) => new Set(manual.tests.map((test) => test.title)).size === manual.tests.length, {
    path: ["tests"],
    message: "each test needs its own title",
  });
export type ManualTests = z.infer<typeof ManualTestsSchema>;
