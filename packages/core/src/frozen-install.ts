import type { Command } from "@larkcode/schema";

/** Flags that make a package manager refuse to change its lockfile. */
const FROZEN_FLAGS = new Set(["--frozen-lockfile", "--immutable", "--frozen", "--locked", "--locked-mode"]);

/** The command that installs the same way as `command` but may bring the lockfile up to date; undefined for others. */
export function lockUpdatingInstall(command: Command): Command | undefined {
  const [program = "", verb = "", ...rest] = command;
  const isClean = (program === "npm" && ["ci", "clean-install"].includes(verb)) || (program === "bun" && verb === "ci");
  if (isClean) return [program, "install", ...rest];
  if (!command.some((arg) => FROZEN_FLAGS.has(arg))) return undefined;
  const open = command.filter((arg) => !FROZEN_FLAGS.has(arg));
  // These two freeze the lockfile by themselves where CI is set.
  if (command.includes("pnpm")) return [...open, "--no-frozen-lockfile"];
  if (command.includes("--immutable")) return [...open, "--no-immutable"];
  return open;
}
