#!/usr/bin/env node
import { createRequire } from "node:module";
import { runCli } from "./main.js";

function readVersion(): string {
  const pkg: unknown = createRequire(import.meta.url)("../package.json");
  if (typeof pkg === "object" && pkg !== null && "version" in pkg && typeof pkg.version === "string") {
    return pkg.version;
  }
  throw new Error("@larkcode/cli package.json has no version");
}

await runCli(readVersion());
