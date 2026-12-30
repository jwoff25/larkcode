import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { detectStaticPreview, PreviewError, startPreview } from "./preview-server.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = { PATH: process.env.PATH ?? "" };

/** A dev server that answers on the port it is given as its argument. */
const SERVER = `import { createServer } from "node:http";
createServer((req, res) => res.end("ok " + process.env.PORT)).listen(Number(process.argv[2]), "127.0.0.1");
`;

describe("detectStaticPreview", () => {
  it("opens an index.html that loads its scripts as they are", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "index.html"), '<script src="game.js"></script>');
    expect(await detectStaticPreview(dir)).toEqual({ url: "index.html" });
  });

  it("leaves out a page a bundler must build, and a project without one", async () => {
    const dir = await tempDir();
    expect(await detectStaticPreview(dir)).toBeUndefined();
    await writeFile(join(dir, "index.html"), '<script type="module" src="/src/main.tsx"></script>');
    expect(await detectStaticPreview(dir)).toBeUndefined();
  });
});

describe("startPreview", () => {
  it("opens a static page as a file URL, and refuses one outside the project", async () => {
    const dir = await tempDir();
    await mkdir(join(dir, "public"));
    const preview = await startPreview({ url: "./public/index.html" }, { projectDir: dir, env });
    expect(preview.url).toBe(pathToFileURL(join(dir, "public", "index.html")).href);
    await preview.stop();
    await expect(startPreview({ url: "../elsewhere.html" }, { projectDir: dir, env })).rejects.toThrow(PreviewError);
  });

  it("starts the dev server on a free port, waits for it, and stops it", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "server.mjs"), SERVER);
    const preview = await startPreview(
      { command: [process.execPath, "server.mjs", "{port}"], url: "http://127.0.0.1:{port}/" },
      { projectDir: dir, env },
    );
    try {
      expect(preview.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      const port = new URL(preview.url).port;
      expect(await (await fetch(preview.url)).text()).toBe(`ok ${port}`);
    } finally {
      await preview.stop();
    }
    await expect(fetch(preview.url)).rejects.toThrow();
  });

  it("stops a server that ignores being asked to, started by a command that ends first", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "server.mjs"), `process.on("SIGTERM", () => {});\n${SERVER}`);
    const start = `import { spawn } from "node:child_process";
spawn(process.execPath, ["server.mjs", process.argv[2]], { stdio: "inherit" });
process.on("SIGTERM", () => process.exit(0));
`;
    await writeFile(join(dir, "start.mjs"), start);
    const preview = await startPreview(
      { command: [process.execPath, "start.mjs", "{port}"], url: "http://127.0.0.1:{port}/" },
      { projectDir: dir, env },
    );
    await preview.stop();
    await expect(fetch(preview.url)).rejects.toThrow();
  });

  it("finds a server that goes by PORT although the URL names another port", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "server.mjs"), SERVER.replaceAll("process.argv[2]", "process.env.PORT"));
    const preview = await startPreview(
      { command: [process.execPath, "server.mjs"], url: "http://127.0.0.1:3999/play" },
      { projectDir: dir, env },
    );
    try {
      const { port, pathname } = new URL(preview.url);
      expect(port).not.toBe("3999");
      expect(pathname).toBe("/play");
      expect(await (await fetch(preview.url)).text()).toBe(`ok ${port}`);
    } finally {
      await preview.stop();
    }
  });

  it("says what the server printed when it stops before serving", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "crash.mjs"), 'console.error("Port in use"); process.exit(1);');
    await expect(
      startPreview(
        { command: [process.execPath, "crash.mjs"], url: "http://127.0.0.1:{port}/" },
        { projectDir: dir, env },
      ),
    ).rejects.toThrow(/stopped before it served .*\nPort in use/);
  });

  it("refuses a dev server URL that isn't http(s)", async () => {
    const dir = await tempDir();
    await expect(
      startPreview({ command: [process.execPath, "-e", ""], url: "file:///etc/passwd" }, { projectDir: dir, env }),
    ).rejects.toThrow(/isn't an http\(s\) address/);
  });
});
