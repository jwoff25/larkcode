import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { birdBanner, shouldShowBanner, useColor } from "./banner.js";
import { type Io, run } from "./cli.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function terminalIo(env: Io["env"] = {}): Promise<{ io: Io; out: string[] }> {
  const cwd = await mkdtemp(join(tmpdir(), "larkcode-banner-"));
  dirs.push(cwd);
  const out: string[] = [];
  return { io: { cwd, env, out: (l) => out.push(l), err: () => {}, stdoutIsTTY: true }, out };
}

const ESC = "\u001b";

describe("birdBanner", () => {
  it("draws a small ASCII bird with the product name beside it", () => {
    const lines = birdBanner({ color: false });
    expect(lines.length).toBeLessThanOrEqual(6);
    expect(lines.join("\n")).toContain("LarkCode");
    expect(lines.join("\n")).not.toContain(ESC);
    // Plain ASCII, so it renders in any terminal and code page.
    for (const line of lines) expect(line).toMatch(/^[\x20-\x7e]*$/);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(60);
  });

  it("colours the belly and name only when asked", () => {
    const text = birdBanner({ color: true }).join("\n");
    expect(text).toContain(`${ESC}[33m\\___/${ESC}[0m`);
    expect(text).toContain(`${ESC}[1mLarkCode${ESC}[0m`);
  });
});

describe("shouldShowBanner", () => {
  it("shows only on a terminal", () => {
    expect(shouldShowBanner({ env: {}, stdoutIsTTY: true })).toBe(true);
    expect(shouldShowBanner({ env: {}, stdoutIsTTY: false })).toBe(false);
    expect(shouldShowBanner({ env: {} })).toBe(false);
  });

  it.each([
    [{ LARKCODE_NO_BANNER: "1" }, false],
    [{ LARKCODE_NO_BANNER: "0" }, true],
    [{ LARKCODE_NO_BANNER: "" }, true],
    [{ CI: "true" }, false],
    [{ CI: "false" }, true],
    [{ TERM: "dumb" }, false],
  ])("with %o shows: %s", (env, expected) => {
    expect(shouldShowBanner({ env, stdoutIsTTY: true })).toBe(expected);
  });

  it("follows NO_COLOR for colour", () => {
    expect(useColor({})).toBe(true);
    expect(useColor({ NO_COLOR: "1" })).toBe(false);
    expect(useColor({ NO_COLOR: "" })).toBe(true);
    expect(useColor({ TERM: "dumb" })).toBe(false);
  });
});

describe("banner in commands", () => {
  it("help shows the bird first on a terminal, without colour under NO_COLOR", async () => {
    const { io, out } = await terminalIo({ NO_COLOR: "1" });
    expect(await run(["--help"], io)).toBe(0);
    expect(out[0]).toBe("  \\._/\\._/>");
    expect(out.join("\n")).not.toContain(ESC);
    expect(out.at(-1)).toContain("Usage: larkcode");
  });

  it("help stays plain when piped", async () => {
    const { io, out } = await terminalIo();
    expect(await run(["--help"], { ...io, stdoutIsTTY: false })).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^LarkCode: /);
  });

  it("init shows the bird before its output on a terminal", async () => {
    const { io, out } = await terminalIo({ LARKCODE_NO_BANNER: "0" });
    expect(await run(["init", "--mode", "pro"], io)).toBe(0);
    expect(out[1]).toContain("LarkCode");
    expect(out).toContain(`Set LarkCode up in ${io.cwd} (mode: pro)`);
  });

  it("init that refuses prints no bird", async () => {
    const { io, out } = await terminalIo();
    expect(await run(["init"], { ...io, stdoutIsTTY: false })).toBe(0);
    out.length = 0;
    expect(await run(["init"], io)).toBe(1);
    expect(out).toEqual([]);
  });

  it("status never shows the bird, even on a terminal", async () => {
    const { io, out } = await terminalIo();
    await run(["status"], io);
    expect(out.join("\n")).not.toContain("._/>");
  });
});
