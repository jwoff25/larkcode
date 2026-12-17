import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { hasErrorCode } from "@larkcode/core";
import { z } from "zod";

const OpenWindowsFileSchema = z.strictObject({ projects: z.array(z.string().min(1)) });

/**
 * The projects open in the app's windows, kept in a JSON file in the app's data folder so the next launch can open a
 * window for each of them again. Saves run one at a time and the last one wins.
 */
export class OpenWindowsStore {
  #writes: Promise<unknown> = Promise.resolve();
  #tempCount = 0;

  constructor(
    readonly file: string,
    /** Told when the file can't be read; the app then starts with one empty window rather than not at all. */
    private readonly onInvalid: (problem: string) => void,
  ) {}

  /** The projects that were open, oldest window first; empty when there is no file or it can't be read. */
  async read(): Promise<string[]> {
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return [];
      this.onInvalid(`${this.file} can't be read (${err instanceof Error ? err.message : String(err)}).`);
      return [];
    }
    const parsed = OpenWindowsFileSchema.safeParse(safeJson(text));
    if (parsed.success) return parsed.data.projects;
    this.onInvalid(`${this.file} is not a valid list of open projects; starting with an empty window.`);
    return [];
  }

  /** Replaces the saved list. Writes atomically, so a crash never leaves half a file; failures are reported, not thrown. */
  save(projects: readonly string[]): Promise<void> {
    const update = this.#writes.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      this.#tempCount += 1;
      const temp = `${this.file}.${process.pid}-${this.#tempCount}.tmp`;
      await writeFile(temp, `${JSON.stringify({ projects }, null, 2)}\n`, "utf8");
      await rename(temp, this.file);
    });
    const reported = update.catch((err: unknown) => {
      this.onInvalid(`Couldn't save the open projects to ${this.file}: ${err instanceof Error ? err.message : err}`);
    });
    this.#writes = reported;
    return reported;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Not JSON at all: the schema check that follows reports it as invalid.
    return undefined;
  }
}
