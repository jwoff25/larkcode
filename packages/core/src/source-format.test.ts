import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sourceFormatter } from "./source-format.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
afterEach(() => vi.unstubAllEnvs());

/** A project of `manifests`, and a rustfmt (or other program) on PATH that only prints the arguments it got. */
async function formatterFor(manifests: Record<string, string>, program = "rustfmt") {
  const bin = await tempDir();
  const script = `#!${process.execPath}\nprocess.stdin.resume().on("end", () => console.log(process.argv.slice(2).join(" ")));\n`;
  await writeFile(join(bin, program), script, { mode: 0o755 });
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

  it("uses the formatter a Python or JavaScript project has set up, and none otherwise", async () => {
    const black = await formatterFor({ "pyproject.toml": "[tool.black]\nline-length = 100\n" }, "black");
    expect(await black("src/a.py", "x")).toBe("--quiet --stdin-filename src/a.py -\n");
    const linted = await formatterFor({ "pyproject.toml": "[tool.ruff]\nselect = []\n" }, "ruff");
    expect(await linted("src/a.py", "x")).toBeUndefined();

    const bin = await tempDir();
    await mkdir(join(bin, "node_modules", ".bin"), { recursive: true });
    const script = `#!${process.execPath}\nprocess.stdin.resume().on("end", () => console.log(process.argv[3]));\n`;
    await writeFile(join(bin, "node_modules", ".bin", "prettier"), script, { mode: 0o755 });
    const formatWith = (manifest: object) =>
      sourceFormatter({ cwd: bin, tryShowFile: async () => JSON.stringify(manifest) }, "sha");
    expect(await formatWith({ devDependencies: { prettier: "^3" } })("src/a.ts", "x")).toBe("src/a.ts\n");
    expect(await formatWith({ devDependencies: {} })("src/a.ts", "x")).toBeUndefined();
  });
});
