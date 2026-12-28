import { ProjectPathSchema } from "@larkcode/schema";
import { z } from "zod";
import { isPrivatePath } from "./snapshot.js";

/**
 * A path a model may write: inside the project and outside LarkCode's state and git's folders. Env files are fine: the
 * model sees and writes their values hidden (see env-files.ts).
 */
export const WritablePathSchema = ProjectPathSchema.refine(
  (path) => !isPrivatePath(path),
  "must not be inside a .harness or .git folder",
);

/** One whole file, as a model writes it. */
export const FileContentSchema = z.strictObject({ path: WritablePathSchema, content: z.string() });

/** A zod refinement that reports any path listed twice in an array of `{ path }`. */
export function refineUniquePaths(files: readonly { path: string }[], ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  files.forEach((file, i) => {
    if (seen.has(file.path))
      ctx.addIssue({ code: "custom", path: [i, "path"], message: `${file.path} is listed twice` });
    seen.add(file.path);
  });
}
