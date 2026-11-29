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

---

## M1: model providers and `stepwise check-models`

These cases call real model APIs, so they cost a little money. You need an Anthropic key, an OpenAI key, and
optionally [Ollama](https://ollama.com) running locally with a small model pulled (for example
`ollama pull llama3.1`). Never paste a key into `.harness/config.json`; export it in the shell instead.

### M1-1 Help lists the new command

1. Run `stepwise --help`.

**Expected:** a `check-models [path]` entry with `--provider <anthropic|openai|openai-compatible>`, `--model`,
`--base-url` and `--api-key-env`.

### M1-2 The same role prompt on two providers

1. `mkdir m1 && cd m1 && stepwise init`.
2. Edit `.harness/config.json` so `models` is:

   ```json
   {
     "planner": { "provider": "anthropic", "model": "claude-sonnet-4-5" },
     "reconciler": { "provider": "anthropic", "model": "claude-sonnet-4-5" },
     "chunker": { "provider": "openai", "model": "gpt-4.1-mini" }
   }
   ```

3. `export ANTHROPIC_API_KEY=... OPENAI_API_KEY=...`, then run `stepwise check-models`.

**Expected:**

- First line `Checking 2 models with a sample planner prompt...`.
- One `pass anthropic:claude-sonnet-4-5 (planner, reconciler): valid output on attempt N (S steps, X tokens in / Y out)`
  line and one `pass openai:gpt-4.1-mini (chunker): ...` line, with N usually 1, S between 2 and 6, and real token
  counts. Exit code 0.
- `.harness/config.json` is unchanged and contains no key; `grep -r sk- .harness` finds nothing.

### M1-3 A local OpenAI-compatible server (Ollama)

1. With Ollama running, run
   `stepwise check-models --provider openai-compatible --model llama3.1 --base-url http://localhost:11434/v1`.

**Expected:** `Checking 1 model ...` then a `pass openai-compatible:llama3.1: ...` line (no role list, since it came
from flags). A weak model may need attempt 2 or 3; if it fails all three, the `FAIL` line ends with the last
validation problem, and the command exits 1 with `1 of 1 model failed the check.` on stderr.

### M1-4 Missing or wrong API key

1. `unset ANTHROPIC_API_KEY`, then run `stepwise check-models --provider anthropic --model claude-sonnet-4-5`.
2. `export ANTHROPIC_API_KEY=sk-ant-wrong` and run it again.
3. `export MY_KEY=<a real key>` and run it with `--api-key-env MY_KEY`.

**Expected:**

1. `FAIL anthropic:claude-sonnet-4-5: anthropic needs an API key, but ANTHROPIC_API_KEY is not set: set it, or name
   another variable with apiKeyEnv in .harness/config.json.`, exit 1, returned instantly (no network call).
2. `FAIL ...: The planner model failed. anthropic:claude-sonnet-4-5: request failed: ...` mentioning an invalid key or
   authentication; the key value itself never appears in the output.
3. `pass ...`.

### M1-5 Bad configuration

1. In a folder with no `.harness/`, run `stepwise check-models`.
2. After `stepwise init` (no models set), run `stepwise check-models` again.
3. Set `"chunker": { "provider": "openai-compatible", "model": "x" }` (no `baseUrl`) and run it again.
4. Run `stepwise check-models --provider acme --model x`.
5. Set `"chunker": { "provider": "openai-compatible", "model": "x", "baseUrl": "https://me:sk-123@example.com/v1" }`
   and run it again.
6. Run `stepwise check-models . --provider anthropic --model claude-sonnet-4-5`.

**Expected:** each prints one clean `stepwise: ...` line and exits 1, with no stack trace:

1. `No .harness/ in <path>. Run "stepwise init" first, or pass --provider and --model.`
2. `No models are set in <path>/config.json. Add one under "models", or pass --provider and --model.`
3. `config.json is invalid:` followed by an issue about `baseUrl` under `models.chunker`.
4. `Invalid model flags:` followed by the allowed provider names.
5. `config.json is invalid:` with an issue saying `baseUrl` must not contain a username or password.
6. `check-models takes either a path or --provider and --model, not both`.

### M1-6 Unreachable server

1. Run `stepwise check-models --provider openai-compatible --model x --base-url http://localhost:9/v1` (nothing
   listening).

**Expected:** after a few seconds of retries, `FAIL openai-compatible:x: The planner model failed.
openai-compatible:x: request failed: ...` naming a connection error, and exit 1. Ctrl-C during the wait exits
promptly.

### M1-7 Output limit and OpenAI reasoning models

1. In the M1-2 project, set the planner to a Claude model id the SDK doesn't list yet (for example
   `"claude-future-1"` if Anthropic has released a newer model, or any made-up `claude-` id) and run
   `stepwise check-models`.
2. Add `"maxOutputTokens": 8000` to that entry and run it again.
3. Run `stepwise check-models --provider openai --model o4-mini` (or another current OpenAI reasoning model).

**Expected:**

1. Either a `FAIL` for an unknown model, or, for a real new model, a `pass` line followed by a `warning:` line saying
   the output limit defaulted to 4,096 tokens.
2. The same line without that warning.
3. `pass openai:o4-mini: ...` with no API error about `max_tokens`, the `system` role or `temperature`.
