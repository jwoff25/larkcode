import { accessSync, chmodSync, constants, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { LarkCodeError } from "@larkcode/core";
import type { PtyProcess, SpawnPty } from "./terminal-host.js";

/** What `loadPty` needs from node-pty. */
interface NodePty {
  spawn(file: string, args: string[], options: Record<string, unknown>): PtyProcess;
}

/**
 * The helper programs node-pty starts shells through on macOS, inside the installed package `packageDir`. Files in an
 * app's asar archive are read from the unpacked copy beside it.
 */
export function spawnHelperPaths(packageDir: string, platform: NodeJS.Platform, arch: string): string[] {
  if (platform !== "darwin") return [];
  const unpacked = packageDir.replace(/\bapp\.asar\b/, "app.asar.unpacked");
  return [
    join(unpacked, "prebuilds", `${platform}-${arch}`, "spawn-helper"),
    join(unpacked, "build", "Release", "spawn-helper"),
  ];
}

/**
 * Makes `path` executable when it exists and isn't. node-pty 1.1.0 publishes its macOS helper without the execute
 * bit, and its own install script doesn't add it, so every shell would fail with "posix_spawnp failed".
 */
export function ensureExecutable(path: string): void {
  if (!existsSync(path)) return;
  try {
    accessSync(path, constants.X_OK);
  } catch {
    chmodSync(path, 0o755);
  }
}

/**
 * Loads node-pty and returns its `spawn`. The native module is loaded on the first terminal, not at start-up, so an
 * install without it still runs everything else; the terminal then says what went wrong.
 */
export function lazyNodePtySpawn(options: {
  platform: NodeJS.Platform;
  arch: string;
  onProblem: (problem: string) => void;
}): SpawnPty {
  let loaded: NodePty | undefined;
  return (file, args, spawnOptions) => {
    loaded ??= loadNodePty(options);
    return loaded.spawn(file, [...args], spawnOptions);
  };
}

function loadNodePty(options: {
  platform: NodeJS.Platform;
  arch: string;
  onProblem: (problem: string) => void;
}): NodePty {
  const require = createRequire(import.meta.url);
  try {
    const packageDir = dirname(require.resolve("node-pty/package.json"));
    for (const helper of spawnHelperPaths(packageDir, options.platform, options.arch)) {
      try {
        ensureExecutable(helper);
      } catch (err) {
        options.onProblem(`couldn't make ${helper} executable: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return require("node-pty") as NodePty;
  } catch (err) {
    throw new LarkCodeError(
      "The terminal isn't available: its native module (node-pty) didn't load. Run `corepack pnpm install` again, " +
        `or reinstall LarkCode. (${err instanceof Error ? err.message : String(err)})`,
      { cause: err },
    );
  }
}
