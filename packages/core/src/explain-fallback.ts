import { t } from "@larkcode/i18n";
import { extractJson, StructuredOutputError } from "@larkcode/providers";
import {
  AnnotationSchema,
  FilePurposeSchema,
  FolderPurposeSchema,
  UnitTestSchema,
  WhyNoteSchema,
} from "@larkcode/schema";
import { z } from "zod";
import { narrate } from "./activity.js";
import { LarkCodeError } from "./errors.js";
import { type ExplainedFile, type Explanation, FileSummaryReplySchema, tidyFor } from "./explain.js";

/** A list with the entries that don't fit `item` left out. */
const fitting = <T extends z.ZodType>(item: T) =>
  z
    .array(z.unknown())
    .catch([])
    .transform((entries) =>
      entries.flatMap((entry): z.output<T>[] => {
        const parsed = item.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
      }),
    );

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An explanation of which only the summary has to be right. */
const PartialExplanationSchema = z.object({
  summary: z.string().trim().min(1),
  annotations: fitting(AnnotationSchema),
  whyNotes: fitting(WhyNoteSchema),
  unitTests: fitting(UnitTestSchema),
  filePurposes: fitting(FilePurposeSchema),
  folderPurposes: fitting(FolderPurposeSchema),
  fileSummaries: fitting(FileSummaryReplySchema),
  next: z
    .strictObject({ summary: z.string().min(1), connectsVia: z.string().min(1) })
    .nullable()
    .catch(null),
});

/**
 * What to show with a chunk whose explainer never gave a valid explanation: the parts of its answers that were right,
 * or else only what the chunk was meant to do. The code is written and checked by then, which costs far more than its
 * explanation, and the user can ask for that again.
 * @throws `err` when it is another failure, such as an API that doesn't answer.
 */
export function explanationWithout(
  err: unknown,
  { intent, files }: { intent: string; files: readonly ExplainedFile[] },
): Explanation {
  if (!(err instanceof LarkCodeError && err.cause instanceof StructuredOutputError)) throw err;
  const answers = err.cause.attempts.flatMap(({ text }) => {
    const json = extractJson(text);
    const parsed = json.ok
      ? PartialExplanationSchema.safeParse(isRecord(json.value) ? { summary: intent, ...json.value } : json.value)
      : undefined;
    return parsed?.success ? [tidyFor(files, parsed.data)] : [];
  });
  // Later answers may be only corrections to the first.
  const best = answers.toSorted((a, b) => b.annotations.length - a.annotations.length)[0];
  narrate(
    best === undefined
      ? t`The explainer didn't manage to explain this chunk, so you see its code without notes. Ask me to explain it again if you'd like them.`
      : t`Parts of this chunk's explanation didn't come out right, so I left those out. Ask me to explain it again if you miss something.`,
  );
  return (
    best ?? {
      summary: intent,
      annotations: [],
      whyNotes: [],
      unitTests: [],
      filePurposes: [],
      folderPurposes: [],
      fileSummaries: [],
      next: null,
    }
  );
}
