import type { ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, join, normalize, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { PREVIEW_PORT_PLACEHOLDER, type Preview } from "@larkcode/schema";
import crossSpawn from "cross-spawn";
import { hasErrorCode } from "./errors.js";

/** How long a preview's dev server may take to answer before LarkCode gives up on it. */
export const PREVIEW_START_TIMEOUT_MS = 90_000;

/** How much of a dev server's output is kept for the message when it fails to start. */
const MAX_PREVIEW_OUTPUT_CHARS = 2_000;

/** How often the dev server's URL is tried while it starts. */
const POLL_MS = 500;

/** A web UI opened for the design review: where it is, and how to stop the dev server behind it. */
export interface RunningPreview {
  url: string;
  stop(): Promise<void>;
}

/** Why a preview couldn't be opened, for the user and the log; the design review goes on without screenshots. */
export class PreviewError extends Error {
  override name = "PreviewError";
}

/**
 * The page a project's web UI opens from when no preview is configured: an `index.html` at the top of the project that
 * opens straight from its file (one that loads source a bundler must build, such as `/src/main.tsx`, needs a dev
 * server). Undefined when there is none.
 */
export async function detectStaticPreview(projectDir: string): Promise<Preview | undefined> {
  let html: string;
  try {
    html = await readFile(join(projectDir, "index.html"), "utf8");
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return undefined;
    throw err;
  }
  const needsBundler = /<script[^>]+src=["'][^"']+\.(?:tsx?|jsx|vue|svelte)["']/i.test(html);
  return needsBundler ? undefined : { url: "index.html" };
}

/**
 * Opens `preview` from `projectDir`: a file URL for a static page, or the URL of the dev server `preview.command`
 * starts (with `{port}` replaced by a free port, also passed as `PORT`), once it answers. Always `stop()` the result.
 * @throws PreviewError when the page is outside the project, the URL isn't http(s), or the server doesn't start.
 */
export async function startPreview(
  preview: Preview,
  options: { projectDir: string; env: Readonly<Record<string, string>>; signal?: AbortSignal },
): Promise<RunningPreview> {
  if (preview.command === undefined) return { url: staticUrl(options.projectDir, preview.url), stop: async () => {} };
  const port = String(await freePort());
  const url = preview.url.replaceAll(PREVIEW_PORT_PLACEHOLDER, port);
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) {
    throw new PreviewError(`The preview URL "${preview.url}" isn't an http(s) address.`);
  }
  const [program, ...args] = preview.command.map((word) => word.replaceAll(PREVIEW_PORT_PLACEHOLDER, port));
  if (program === undefined) throw new PreviewError("The preview command is empty.");
  const urls = await possibleUrls(url, args, port);
  const server = spawnServer(program, args, { ...options, env: { ...options.env, PORT: port } });
  try {
    return { url: await waitForServer(urls, server, options.signal), stop: server.stop };
  } catch (err) {
    await server.stop();
    throw err;
  }
}

/**
 * Where the server may answer. A URL with a port of its own (`http://localhost:3000/`) is wrong when the server goes by
 * `PORT`, as most do, so the free port is tried as well, unless the command names the URL's port. The URL's own is left
 * out when something answers there already: that is another server, with other code.
 */
async function possibleUrls(url: string, args: readonly string[], freePort: string): Promise<string[]> {
  const { hostname, port } = new URL(url);
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  if (!isLocal || port === "" || port === freePort || args.some((arg) => arg.includes(port))) return [url];
  const moved = new URL(url);
  moved.port = freePort;
  return (await answers(url)) ? [moved.href] : [moved.href, url];
}

/** The file URL of a page inside the project. */
function staticUrl(projectDir: string, path: string): string {
  const relative = normalize(path.replace(/^\.?\//, ""));
  if (isAbsolute(relative) || relative === ".." || relative.startsWith(`..${sep}`)) {
    throw new PreviewError(`The preview page "${path}" is outside the project.`);
  }
  return pathToFileURL(join(projectDir, relative)).href;
}

/** A port nothing listens on right now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

interface SpawnedServer {
  child: ChildProcess;
  output: () => string;
  exited: () => boolean;
  stop: () => Promise<void>;
}

/**
 * Starts a dev server without a shell. On macOS and Linux it gets its own process group, so stopping it also stops
 * what it started (`npm run dev` runs the real server as a child); on Windows `taskkill /T` does that.
 */
function spawnServer(
  program: string,
  args: readonly string[],
  options: { projectDir: string; env: Readonly<Record<string, string>> },
): SpawnedServer {
  let output = "";
  let hasExited = false;
  const child = crossSpawn(program, [...args], {
    cwd: options.projectDir,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  const append = (data: Buffer) => {
    output = (output + data.toString("utf8")).slice(-MAX_PREVIEW_OUTPUT_CHARS);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  const exit = new Promise<void>((resolve) => {
    child.on("error", (err) => {
      append(Buffer.from(`\n${err.message}`));
      hasExited = true;
      resolve();
    });
    child.on("exit", () => {
      hasExited = true;
      resolve();
    });
  });
  const stop = async () => {
    if (hasExited || child.pid === undefined) return;
    try {
      if (process.platform === "win32") crossSpawn("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
      else process.kill(-child.pid, "SIGTERM");
    } catch (err) {
      // Already gone: nothing to stop.
      if (!hasErrorCode(err, "ESRCH")) throw err;
    }
    await Promise.race([exit, new Promise((resolve) => setTimeout(resolve, 5_000))]);
  };
  return { child, output: () => output, exited: () => hasExited, stop };
}

/** Whether something serves `url`: any status below 500 will do. */
async function answers(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2_000) })).status < 500;
  } catch {
    // Nothing listens there.
    return false;
  }
}

/** The first of `urls` to answer. Fails when the server exits or `PREVIEW_START_TIMEOUT_MS` passes first. */
async function waitForServer(
  urls: readonly string[],
  server: SpawnedServer,
  signal: AbortSignal | undefined,
): Promise<string> {
  const shown = urls.join(" or ");
  const deadline = Date.now() + PREVIEW_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if (server.exited()) {
      throw new PreviewError(`The preview server stopped before it served ${shown}:\n${server.output().trim()}`);
    }
    for (const url of urls) if (await answers(url)) return url;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new PreviewError(
    `The preview server didn't answer at ${shown} within ${PREVIEW_START_TIMEOUT_MS / 1000}s:\n${server.output().trim()}`,
  );
}
