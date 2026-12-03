// The `larkcode` command bundled in the desktop app, so installing the app is enough to get the CLI. It runs with the
// app's own executable in Node mode (ELECTRON_RUN_AS_NODE=1), as the launcher from Install Command Line Tool… does.
import { createRequire } from "node:module";
import { runCli } from "@larkcode/cli";

/** The app's version (from its package.json, next to out/ in the app bundle), which the CLI reports as its own. */
function appVersion(): string {
  const pkg: unknown = createRequire(import.meta.url)("../../package.json");
  if (typeof pkg === "object" && pkg !== null && "version" in pkg && typeof pkg.version === "string") {
    return pkg.version;
  }
  throw new Error("The LarkCode app's package.json has no version");
}

await runCli(appVersion());
