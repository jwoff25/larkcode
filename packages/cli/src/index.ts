#!/usr/bin/env node
import { createRequire } from "node:module";
import { run } from "./cli.js";

function readVersion(): string {
  const pkg: unknown = createRequire(import.meta.url)("../package.json");
  if (typeof pkg === "object" && pkg !== null && "version" in pkg && typeof pkg.version === "string") {
    return pkg.version;
  }
  throw new Error("@stepwise/cli package.json has no version");
}

try {
  process.exitCode = await run(
    process.argv.slice(2),
    { out: (l) => console.log(l), err: (l) => console.error(l), cwd: process.cwd(), env: process.env },
    readVersion(),
  );
} catch (err) {
  // run() already printed every user-actionable error; anything that reaches here is a bug.
  console.error("stepwise: unexpected error. Please report it with the details below.");
  console.error(err);
  process.exitCode = 1;
}
