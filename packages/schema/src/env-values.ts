import { z } from "zod";
import { ProjectPathSchema } from "./common.js";

/**
 * `.harness/env-values.json`: the env-file values LarkCode itself wrote, by file and key. Every other value in an env
 * file is the user's and reads as hidden; these came from a model, so they are no secret and stay visible, and a chunk
 * that sets one doesn't look like a change the user made.
 */
export const ShownEnvValuesSchema = z.strictObject({
  files: z.record(ProjectPathSchema, z.record(z.string(), z.string())),
});
export type ShownEnvValues = z.infer<typeof ShownEnvValuesSchema>;
