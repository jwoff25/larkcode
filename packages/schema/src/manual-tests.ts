import { z } from "zod";
import { ChunkIdSchema, GitShaSchema } from "./common.js";

/** The most manual tests suggested for one chunk. */
export const MAX_MANUAL_TESTS = 6;

/** The most prerequisite steps (getting the program running) before one chunk's manual tests. */
export const MAX_MANUAL_TEST_PREREQUISITES = 8;

/** The most test data files LarkCode prepares for one chunk's manual tests. */
export const MAX_MANUAL_TEST_DATA_FILES = 6;

/** The largest test data file, in characters. */
export const MAX_MANUAL_TEST_DATA_CHARS = 20_000;

/** The folder, in the project's state folder, where LarkCode writes the test data for the manual tests being tried. */
export const MANUAL_TEST_DATA_DIR = "test-data";

/**
 * A test data file's path inside the test data folder: relative, `/`-separated, each part letters, digits, `.`, `_`
 * or `-`, and none starting with a dot (so no `..` and no hidden files).
 */
export const ManualTestDataPathSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/, {
    message: "a relative path such as sample.csv or input/users.json: letters, digits, . _ - and /, no leading dots",
  });

/**
 * A file LarkCode writes before the user tries the manual tests and deletes when they are done with them, such as a
 * sample CSV for a command to import, so the user never has to make test data by hand.
 */
export const ManualTestDataSchema = z.strictObject({
  /** Where the file goes inside the test data folder. */
  path: ManualTestDataPathSchema,
  content: z.string().max(MAX_MANUAL_TEST_DATA_CHARS),
});
export type ManualTestData = z.infer<typeof ManualTestDataSchema>;

/** The stand-in for the test data folder in the steps a model writes; the store fills in where the folder really is. */
export const MANUAL_TEST_DATA_STAND_IN = "larkcode-test-data/";

/** The path the model's steps name a test data file by (see `MANUAL_TEST_DATA_STAND_IN`). */
export function manualTestDataPath(path: string): string {
  return `${MANUAL_TEST_DATA_STAND_IN}${path}`;
}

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
    /** Anything else the user should know about the tests, or why there are none; null when there's nothing. */
    note: z.string().min(1).nullable(),
    /**
     * What the user does once, in order, before any test: everything it takes to get the program running, such as
     * installing dependencies, compiling it, starting its server or opening it. Shown before the tests. Absent in
     * files written before there were prerequisites (their note said what to do first).
     */
    prerequisites: z.array(z.string().min(1)).max(MAX_MANUAL_TEST_PREREQUISITES).optional(),
    tests: z.array(ManualTestSchema).max(MAX_MANUAL_TESTS),
    /**
     * The test data LarkCode prepared for these tests in `test-data/`, written before they are tried and
     * deleted once the chunk leaves them. Absent in files written before there was test data.
     */
    testData: z.array(ManualTestDataSchema).max(MAX_MANUAL_TEST_DATA_FILES).optional(),
  })
  .refine((manual) => manual.tests.length > 0 || manual.note !== null, {
    path: ["note"],
    message: "say why there is nothing to test by hand",
  })
  .refine((manual) => new Set(manual.tests.map((test) => test.title)).size === manual.tests.length, {
    path: ["tests"],
    message: "each test needs its own title",
  })
  .refine(
    (manual) => new Set((manual.testData ?? []).map((file) => file.path)).size === (manual.testData ?? []).length,
    {
      path: ["testData"],
      message: "each test data file needs its own path",
    },
  );
export type ManualTests = z.infer<typeof ManualTestsSchema>;
