import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setLanguage } from "@larkcode/i18n";
import { ProviderKindSchema } from "@larkcode/schema";
import { afterEach, describe, expect, it } from "vitest";
import { type Io, run } from "./cli.js";

const dirs: string[] = [];
afterEach(async () => {
  setLanguage("en");
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

/** Runs commands that share one LarkCode folder, on a terminal with this `LANG`; resolves to what each printed. */
async function terminal(LANG: string) {
  const folder = await mkdtemp(join(tmpdir(), "larkcode-language-"));
  dirs.push(folder);
  return async (...args: string[]) => {
    const lines: string[] = [];
    const io: Io = {
      cwd: folder,
      env: { LANG, LARKCODE_CONFIG_DIR: folder },
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
    };
    return { code: await run(args, io), text: lines.join("\n") };
  };
}

describe("larkcode language", () => {
  it("speaks the terminal's language until one is chosen", async () => {
    const larkcode = await terminal("ja_JP.UTF-8");
    expect((await larkcode("language")).text).toContain("言語：日本語（このコンピューターの言語）");

    expect(await larkcode("language", "en")).toEqual({ code: 0, text: "LarkCode now speaks English." });
    expect((await larkcode("language")).text).toMatch(/^Language: English\n/);

    expect((await larkcode("language", "auto")).text).toBe("LarkCode の言語を日本語に変更しました。");
  });

  it("keeps the choice for every later command", async () => {
    const larkcode = await terminal("en_US.UTF-8");
    await larkcode("language", "ja");
    expect((await larkcode("nonsense")).text).toMatch(/^不明なコマンド：nonsense/);
  });

  it("refuses a language LarkCode doesn't speak", async () => {
    const larkcode = await terminal("C");
    expect(await larkcode("language", "fr")).toEqual({
      code: 1,
      text: 'larkcode: language takes one of en, ja, auto, not "fr"',
    });
  });

  it.each(["en_US.UTF-8", "ja_JP.UTF-8"])("names the providers in the help in %s", async (locale) => {
    const larkcode = await terminal(locale);
    const { text } = await larkcode("--help");
    expect(text).toContain(`--provider <${ProviderKindSchema.options.join("|")}>`);
    expect(text).not.toContain("{providers}");
  });
});
