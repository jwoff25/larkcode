import { writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sourceFormatter } from "./source-format.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
afterEach(() => vi.unstubAllEnvs());

/** A project of `manifests`, and a rustfmt on PATH that only prints the arguments it got. */
async function formatterFor(manifests: Record<string, string>) {
  const bin = await tempDir();
  const script = `#!${process.execPath}\nprocess.stdin.resume().on("end", () => console.log(process.argv.slice(2).join(" ")));\n`;
  await writeFile(join(bin, "rustfmt"), script, { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
  return sourceFormatter({ cwd: bin, tryShowFile: async (_sha, path) => manifests[path] }, "sha");
}

describe.runIf(process.platform !== "win32")("sourceFormatter", () => {
  it("gives rustfmt the edition of the package, or of its workspace", async () => {
    const format = await formatterFor({
      "Cargo.toml": '[workspace.package]\nedition = "2024"\n',
      "engine/Cargo.toml": "[package]\nedition.workspace = true\n",
      "demo/Cargo.toml": '[package]\nedition = "2021"\n',
    });
    expect(await format("engine/src/map/tiles.rs", "")).toBe("--edition 2024\n");
    expect(await format("demo/src/main.rs", "")).toBe("--edition 2021\n");
  });

  it("leaves other languages alone, and files of a language whose formatter isn't installed", async () => {
    const format = await formatterFor({});
    expect(await format("a.ts", "let  a")).toBeUndefined();
    vi.stubEnv("PATH", await tempDir());
    expect(await format("a.go", "package  a")).toBeUndefined();
  });
});
