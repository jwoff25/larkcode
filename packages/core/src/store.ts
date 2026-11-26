import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type Config,
  ConfigSchema,
  type Cursor,
  CursorSchema,
  type LogEvent,
  LogEventSchema,
  type Plan,
  PlanSchema,
} from "@stepwise/schema";
import type { z } from "zod";
import { HarnessValidationError } from "./errors.js";

export const HARNESS_DIR = ".harness";

export const HARNESS_FILES = {
  config: "config.json",
  spec: "spec.md",
  plan: "plan.json",
  cursor: "cursor.json",
  conventions: "conventions.md",
  log: "log.jsonl",
} as const;

/**
 * Reads and writes the `.harness/` folder of one project. Every JSON read and write goes through the
 * schema package, so a file on disk is never in a shape the rest of core doesn't expect.
 */
export class HarnessStore {
  readonly dir: string;

  constructor(readonly projectRoot: string) {
    this.dir = join(projectRoot, HARNESS_DIR);
  }

  path(file: string): string {
    return join(this.dir, file);
  }

  async exists(): Promise<boolean> {
    try {
      return (await stat(this.dir)).isDirectory();
    } catch {
      return false;
    }
  }

  readConfig(): Promise<Config> {
    return this.readJson(HARNESS_FILES.config, ConfigSchema);
  }
  writeConfig(config: Config): Promise<void> {
    return this.writeJson(HARNESS_FILES.config, ConfigSchema, config);
  }

  readPlan(): Promise<Plan> {
    return this.readJson(HARNESS_FILES.plan, PlanSchema);
  }
  writePlan(plan: Plan): Promise<void> {
    return this.writeJson(HARNESS_FILES.plan, PlanSchema, plan);
  }

  readCursor(): Promise<Cursor> {
    return this.readJson(HARNESS_FILES.cursor, CursorSchema);
  }
  writeCursor(cursor: Cursor): Promise<void> {
    return this.writeJson(HARNESS_FILES.cursor, CursorSchema, cursor);
  }

  readText(file: string): Promise<string> {
    return readFile(this.path(file), "utf8");
  }
  writeText(file: string, text: string): Promise<void> {
    return atomicWrite(this.path(file), text);
  }

  async appendLog(event: LogEvent): Promise<void> {
    const parsed = LogEventSchema.safeParse(event);
    if (!parsed.success) throw new HarnessValidationError(HARNESS_FILES.log, formatIssues(parsed.error));
    await mkdir(this.dir, { recursive: true });
    await appendFile(this.path(HARNESS_FILES.log), `${JSON.stringify(parsed.data)}\n`, "utf8");
  }

  async readLog(): Promise<LogEvent[]> {
    let text: string;
    try {
      text = await this.readText(HARNESS_FILES.log);
    } catch (err) {
      if (isNotFound(err)) return [];
      throw err;
    }
    return text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line, i) => {
        const where = `${HARNESS_FILES.log} line ${i + 1}`;
        let raw: unknown;
        try {
          raw = JSON.parse(line);
        } catch (err) {
          throw new HarnessValidationError(where, (err as Error).message);
        }
        const parsed = LogEventSchema.safeParse(raw);
        if (!parsed.success) throw new HarnessValidationError(where, formatIssues(parsed.error));
        return parsed.data;
      });
  }

  private async readJson<S extends z.ZodType>(file: string, schema: S): Promise<z.output<S>> {
    let raw: unknown;
    try {
      raw = JSON.parse(await this.readText(file));
    } catch (err) {
      if (isNotFound(err)) throw new HarnessValidationError(file, "file is missing");
      throw new HarnessValidationError(file, (err as Error).message);
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new HarnessValidationError(file, formatIssues(parsed.error));
    return parsed.data;
  }

  private async writeJson<S extends z.ZodType>(file: string, schema: S, value: z.input<S>): Promise<void> {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new HarnessValidationError(file, formatIssues(parsed.error));
    await atomicWrite(this.path(file), `${JSON.stringify(parsed.data, null, 2)}\n`);
  }
}

/** Write to a sibling temp file, then rename, so a crash never leaves a half-written state file. */
async function atomicWrite(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, contents, "utf8");
  await rename(tmp, path);
}

function formatIssues(error: z.ZodError): string {
  return error.issues.map((i) => `  - ${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`).join("\n");
}

function isNotFound(err: unknown): boolean {
  return (err as NodeJS.ErrnoException)?.code === "ENOENT";
}
