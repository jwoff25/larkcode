import { z } from "zod";

/** `project.json`: the project a state folder belongs to. */
export const ProjectRecordSchema = z.strictObject({
  /** The project folder's real path, absolute. */
  root: z.string().min(1),
});
export type ProjectRecord = z.infer<typeof ProjectRecordSchema>;
