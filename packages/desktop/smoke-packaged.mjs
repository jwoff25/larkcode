// Starts the app electron-builder unpacked for this computer in release/ and waits for its window to load, so a build
// that can't start fails in CI and not on a user's computer. Usage: node smoke-packaged.mjs
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const START_TIMEOUT_MS = 60_000;
const DEBUG_PORT = 9_333;

const release = join(dirname(fileURLToPath(import.meta.url)), "release");
const suffix = process.arch === "x64" ? "" : `-${process.arch}`;
const macApp = join(release, `mac${suffix}`, "LarkCode.app");
const programs = {
  darwin: join(macApp, "Contents", "MacOS", "LarkCode"),
  win32: join(release, `win${suffix}-unpacked`, "LarkCode.exe"),
  linux: join(release, `linux${suffix}-unpacked`, "larkcode"),
};
const program = programs[process.platform];
if (!program) throw new Error(`No packaged app for ${process.platform}`);

// A broken signature is what macOS reports as "LarkCode is damaged".
if (process.platform === "darwin") {
  execFileSync("codesign", ["--verify", "--deep", "--strict", "--verbose=2", macApp], { stdio: "inherit" });
}

const userData = mkdtempSync(join(tmpdir(), "larkcode-smoke-"));
const args = [`--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${userData}`];
// Linux CI has no setuid sandbox helper for an unpacked app.
if (process.platform === "linux") args.push("--no-sandbox");
const app = spawn(program, args, {
  stdio: "inherit",
  env: { ...process.env, LARKCODE_CONFIG_DIR: userData, LARKCODE_DISABLE_UPDATES: "1" },
});
let ended;
app.on("error", (err) => {
  ended = err.message;
});
app.on("exit", (code, signal) => {
  ended ??= `it exited with ${signal ?? `code ${code}`}`;
});

try {
  const page = await loadedPage();
  console.log(`LarkCode started: "${page.title}"`);
} finally {
  app.kill();
  for (let i = 0; i < 50 && ended === undefined; i++) await delay(100);
  rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** The app's window once its page has a title. */
async function loadedPage() {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (ended !== undefined) throw new Error(`LarkCode didn't start: ${ended}`);
    const pages = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)
      .then((response) => response.json())
      // Not listening yet: try again until the deadline.
      .catch(() => []);
    const page = pages.find((entry) => entry.type === "page" && entry.title.includes("LarkCode"));
    if (page) return page;
    await delay(500);
  }
  throw new Error(`LarkCode showed no window within ${START_TIMEOUT_MS / 1000} seconds`);
}
