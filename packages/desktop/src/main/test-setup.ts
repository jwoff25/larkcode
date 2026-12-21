import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tests must not depend on the developer's git setup (signing, hooks, default branch, identity).
// An empty file rather than os.devNull: Git for Windows can't read \\.\nul as a config file.
const emptyGitConfig = join(mkdtempSync(join(tmpdir(), "larkcode-gitconfig-")), "gitconfig");
writeFileSync(emptyGitConfig, "");
process.env.GIT_CONFIG_GLOBAL = emptyGitConfig;
process.env.GIT_CONFIG_NOSYSTEM = "1";
for (const name of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"]) {
  delete process.env[name];
}

// Never ask the npm registry for package versions: tests stay offline and deterministic.
process.env.LARKCODE_NO_REGISTRY = "1";
