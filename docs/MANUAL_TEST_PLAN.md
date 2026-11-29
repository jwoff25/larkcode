# Manual Test Plan

Checks a person runs by hand before a release, and after each milestone merges. Automated tests (`pnpm test`) cover
the logic; this plan covers what only a real terminal, a real git setup and a human eye can confirm. Each milestone
adds a section. Run the whole plan before a release; run a milestone's section when that milestone changes.

## How to run

1. From the repo root: `corepack enable && pnpm install && pnpm build`.
2. Make the CLI easy to call for this shell session:

   ```bash
   alias stepwise="node $PWD/packages/cli/dist/index.js"
   ```

   On Windows PowerShell: `function stepwise { node "$PWD\packages\cli\dist\index.js" @args }`.

3. Work in throwaway folders outside the repo (for example under `/tmp` or `%TEMP%`).
4. Record the result of each case as pass / fail with a note, plus OS, Node and git versions.

Useful commands while checking: `ls -a .harness`, `cat .harness/cursor.json`, `git for-each-ref refs/stepwise`,
`git show --stat <sha>`, `git status`.

---

## M0: `stepwise init`

### M0-1 Help and version

1. Run `stepwise --help`, then `stepwise` with no arguments, then `stepwise --version`.

**Expected:** help starts with `LarkCode:` and lists `init` with `--mode` and `--force`. `--help` exits 0
(`echo $?`), no arguments prints the same help and exits 1. `--version` prints `0.0.0`.

### M0-2 Init in a plain folder

1. `mkdir demo && cd demo && stepwise init`.

**Expected:**

- Output, in order: `Initialized a git repository in <path>`, `Created .harness/ (mode: learn)`,
  `Initial checkpoint <12 hex chars> at refs/stepwise/checkpoints/init`.
- `.harness/` holds exactly `config.json`, `conventions.md`, `cursor.json`, `log.jsonl`, `plan.json`, `spec.md`.
- `config.json`: `"mode": "learn"`, `"depth": "teach"`, quiz mode `gated`, budget 30/50/150, `"models": {}`, no
  API keys anywhere.
- `cursor.json`: phase `SPEC`, `chunkId` null, `approvedSha` equal to the full sha of
  `git rev-parse refs/stepwise/checkpoints/init`.
- `log.jsonl`: three lines (`init`, `transition` INIT→SPEC, `checkpoint` with the same sha).
- `git log` says there are no commits yet (HEAD is untouched); `git status` shows `.harness/` as untracked.

### M0-3 Init in an existing repo with uncommitted work

1. In a repo with at least one commit, a branch checked out, one modified tracked file, one staged change and one
   new untracked file, note `git rev-parse HEAD`, `git branch` and `git diff --cached --stat`.
2. Run `stepwise init`.

**Expected:**

- No `Initialized a git repository` line.
- HEAD, the current branch and the staged diff are exactly as before; no new branch appears in `git branch -a`.
- `git show --stat refs/stepwise/checkpoints/init` shows a commit whose parent is the old HEAD and which contains
  the modified file, the staged change, the untracked file and `.harness/`.
- The commit author is your git identity, and the message is `LarkCode: initial checkpoint`.

### M0-4 Modes

1. In three fresh folders run `stepwise init --mode pro`, `stepwise init --mode custom`, `stepwise init --mode learn`.

**Expected:** the output names the mode. `pro`: depth `brief`, quiz `off`, budget 50/70/150. `custom`: depth
`teach`, quiz `optional`, budget 30/70/150. `learn`: as in M0-2.

### M0-5 Re-running init

1. In a folder that already has `.harness/`, run `stepwise init`.
2. Then run `stepwise init --force --mode pro`.

**Expected:** step 1 prints `stepwise: .harness/ already exists in <path>. Use --force to start over.`, exits 1 and
changes nothing. Step 2 succeeds; `config.json` now says `pro`, `log.jsonl` has exactly three fresh lines, and
`refs/stepwise/checkpoints/init` points at a new sha that matches `cursor.json`.

### M0-6 Bad input

1. In an empty folder run each of: `stepwise init --mode yolo`, `stepwise init --nope`, `stepwise init a b`,
   `stepwise frobnicate`.

**Expected:** each prints one readable `stepwise: ...` (or `Unknown command: ...`) message with no stack trace,
exits 1, and leaves the folder empty (no `.harness/`, no `.git/`).

### M0-7 Target path

1. From an empty folder run `stepwise init projects/app`.

**Expected:** `projects/app/` is created with its own `.git/` and `.harness/`; the output shows the path relative to
where you ran it (`Created projects/app/.harness/`).

### M0-8 Ignored files stay out of checkpoints

1. In a repo, add `.env` to `.gitignore` and create `.env` with a fake secret, plus a `node_modules/` folder if
   ignored.
2. Run `stepwise init`, then `git ls-tree -r --name-only refs/stepwise/checkpoints/init`.

**Expected:** `.gitignore` is listed; `.env` and ignored folders are not.

### M0-9 No git identity

1. Run with an empty git config:
   `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 stepwise init` in a fresh folder (on Windows set both variables,
   using `NUL` for the path).

**Expected:** init succeeds; `git log -1 --format='%an <%ae>' refs/stepwise/checkpoints/init` prints
`LarkCode <larkcode@localhost>`.

### M0-10 Commit signing turned on

1. In a repo with `git config commit.gpgSign true` (and a real or bogus `gpg.program`), run `stepwise init`.

**Expected:** no pinentry or passphrase prompt; init succeeds and the checkpoint is unsigned.

### M0-11 Something already named `.harness`

1. In a folder, create a plain file called `.harness`, then run `stepwise init --force`.

**Expected:** a `stepwise: ... exists but is not a folder. Move or rename it, then try again.` message, exit 1, and
the file is still there with its contents.

### M0-12 Git missing

1. Run with git off the PATH, for example `PATH=/nonexistent "$(command -v node)" packages/cli/dist/index.js init`
   from the repo root, pointing at an empty folder.

**Expected:** a `stepwise: Could not run git in <path>. Check that git is installed...` message, exit 1, and no
`.harness/` left behind.

### M0-13 Cross-platform

1. Repeat M0-2 and M0-3 on macOS, Windows (PowerShell, and a path containing a space) and Linux.

**Expected:** same results; on Windows the `Created ...` line uses backslashes, and the paths inside the checkpoint
use forward slashes.
