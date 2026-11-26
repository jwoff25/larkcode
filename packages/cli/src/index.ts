#!/usr/bin/env node
import { createRequire } from "node:module";
import { run } from "./cli.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

const code = await run(
  process.argv.slice(2),
  { out: (l) => console.log(l), err: (l) => console.error(l), cwd: process.cwd() },
  version,
);
process.exitCode = code;
