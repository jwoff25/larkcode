import { z } from "zod";
import { AnswerKeySchema } from "./answer-key.js";
import { ChatSchema } from "./chat.js";
import { ChunkSchema } from "./chunk.js";
import { ConfigSchema } from "./config.js";
import { CursorSchema } from "./cursor.js";
import { FileSummariesSchema } from "./file-summaries.js";
import { LogEventSchema } from "./log.js";
import { ManualTestsSchema } from "./manual-tests.js";
import { MarginNotesSchema } from "./margin-notes.js";
import { PlanSchema } from "./plan.js";
import { ProjectRecordSchema } from "./project-record.js";
import { QuizSchema } from "./quiz.js";
import { ReplanSchema } from "./replan.js";
import { ResumeJournalSchema } from "./resume.js";
import { ReviewSchema } from "./review.js";
import { ActiveSkillsSchema } from "./skills.js";

/** The JSON-backed files of a project's state folder, keyed by their path in it. */
export const harnessFileSchemas = {
  "config.json": ConfigSchema,
  "plan.json": PlanSchema,
  "cursor.json": CursorSchema,
  "chunks/NNN/chunk.json": ChunkSchema,
  "chunks/NNN/review.json": ReviewSchema,
  "chunks/NNN/quiz.json": QuizSchema,
  "chunks/NNN/manual-tests.json": ManualTestsSchema,
  "log.jsonl": LogEventSchema,
  "answer-key.json": AnswerKeySchema,
  "replan.json": ReplanSchema,
  "chat.json": ChatSchema,
  "margin-notes.json": MarginNotesSchema,
  "file-summaries.json": FileSummariesSchema,
  "resume.json": ResumeJournalSchema,
  "skills.json": ActiveSkillsSchema,
  "project.json": ProjectRecordSchema,
} as const;

/** A key of `harnessFileSchemas`. */
export type HarnessFile = keyof typeof harnessFileSchemas;

/** JSON Schema (draft 2020-12) for one state file, for editors and non-TypeScript tools. */
export function toJsonSchema(file: HarnessFile): z.core.JSONSchema.BaseSchema {
  return z.toJSONSchema(harnessFileSchemas[file], { io: "input" });
}
