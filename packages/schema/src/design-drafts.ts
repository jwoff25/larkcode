import { z } from "zod";

/**
 * `design-drafts.json`: the HLD and the LLD as the models returned them, before they were rendered as Markdown, so
 * feedback on one can be answered with corrections instead of a whole new document. Core checks each against the
 * schema of the reply it holds, and ignores one that no longer matches its document.
 */
export const DesignDraftsSchema = z.strictObject({
  hld: z.unknown().optional(),
  lld: z.unknown().optional(),
});
export type DesignDrafts = z.infer<typeof DesignDraftsSchema>;
