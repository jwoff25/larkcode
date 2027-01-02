# Manual Test Plan

Checks a person runs by hand before a release, and after each milestone merges. Automated tests (`pnpm test`) cover
the logic; this plan covers what only a real terminal, a real git setup and a human eye can confirm. Each milestone
adds a section. Run the whole plan before a release; run a milestone's section when that milestone changes.

For setup from a clean Mac and a practical order to run these cases in, see
[MANUAL_TEST_GUIDE.md](MANUAL_TEST_GUIDE.md).

## How to run

1. From the repo root: `corepack enable pnpm && pnpm install && pnpm build` (or `node scripts/install.mjs`).
2. Make the CLI easy to call for this shell session:

   ```bash
   alias larkcode="node $PWD/packages/cli/dist/index.js"
   ```

   On Windows PowerShell: `function larkcode { node "$PWD\packages\cli\dist\index.js" @args }`.

3. Work in throwaway folders outside the repo (for example under `/tmp` or `%TEMP%`).
4. Record the result of each case as pass / fail with a note, plus OS, Node and git versions.
5. Since M7, `learn` mode (the default) gates every chunk on a quiz. For the M3 to M6 cases, which expect a presented
   chunk to wait at AWAIT_DECISION, either init with `--mode pro` or set `"quiz": { "mode": "off", ... }` in
   `config.json` before the first chunk.

6. LarkCode keeps a project's state outside it. `$STATE` below is that folder: in the project, run
   `STATE="$(larkcode status --json | node -p 'JSON.parse(require("fs").readFileSync(0)).stateDir')"`, or copy the path
   `larkcode status` prints. File names such as `config.json` and `cursor.json` on their own mean the files in it.

Useful commands while checking: `ls -a "$STATE"`, `cat "$STATE/cursor.json"`, `git for-each-ref refs/larkcode`,
`git show --stat <sha>`, `git status`.

---

## M0: `larkcode init`

### M0-1 Help and version

1. Run `larkcode --help`, then `larkcode` with no arguments, then `larkcode --version`.

**Expected:** help starts with `LarkCode:` and lists `init` with `--mode` and `--force`. `--help` exits 0
(`echo $?`), no arguments prints the same help and exits 1. `--version` prints the version in `packages/cli/package.json`.

### M0-2 Init in a plain folder

1. `mkdir demo && cd demo && larkcode init`.

**Expected:**

- Output, in order: `Initialized a git repository in <path>`, `Set LarkCode up in <path> (mode: learn)`,
  `Its files are kept outside the project, in <state folder>`,
  `Initial checkpoint <12 hex chars> at refs/larkcode/checkpoints/init`.
- The state folder holds exactly `config.json`, `conventions.md`, `cursor.json`, `log.jsonl`, `plan.json`,
  `project.json`, `spec.md`.
- `config.json`: `"mode": "learn"`, `"depth": "teach"`, quiz mode `gated`, budget 100/200/300, `"models": {}`, no
  API keys anywhere.
- `cursor.json`: phase `SPEC`, `chunkId` null, `approvedSha` equal to the full sha of
  `git rev-parse refs/larkcode/checkpoints/init`.
- `log.jsonl`: three lines (`init`, `transition` INIT→SPEC, `checkpoint` with the same sha).
- `git log` says there are no commits yet (HEAD is untouched); the project has no `.harness/`, and
  `git status` shows only `.gitignore`.

### M0-3 Init in an existing repo with uncommitted work

1. In a repo with at least one commit, a branch checked out, one modified tracked file, one staged change and one
   new untracked file, note `git rev-parse HEAD`, `git branch` and `git diff --cached --stat`.
2. Run `larkcode init`.

**Expected:**

- No `Initialized a git repository` line.
- HEAD, the current branch and the staged diff are exactly as before; no new branch appears in `git branch -a`.
- `git show --stat refs/larkcode/checkpoints/init` shows a commit whose parent is the old HEAD and which contains the
  modified file, the staged change, the untracked file and LarkCode's state (under `.harness/`, only in the checkpoint).
- The commit author is your git identity, and the message is `LarkCode: initial checkpoint`.

### M0-4 Modes

1. In three fresh folders run `larkcode init --mode pro`, `larkcode init --mode custom`, `larkcode init --mode learn`.

**Expected:** the output names the mode. `pro`: depth `brief`, quiz `off`, budget 150/200/300. `custom`: depth
`teach`, quiz `optional`, budget 100/200/300. `learn`: as in M0-2.

### M0-5 Re-running init

1. In a folder LarkCode is set up in, run `larkcode init`.
2. Then run `larkcode init --force --mode pro`.

**Expected:** step 1 prints `larkcode: LarkCode is already set up in <path>. Use --force to start over.`, exits 1 and
changes nothing. Step 2 succeeds; `config.json` now says `pro`, `log.jsonl` has exactly three fresh lines, and
`refs/larkcode/checkpoints/init` points at a new sha that matches `cursor.json`.

### M0-6 Bad input

1. In an empty folder run each of: `larkcode init --mode yolo`, `larkcode init --nope`, `larkcode init a b`,
   `larkcode frobnicate`.

**Expected:** each prints one readable `larkcode: ...` (or `Unknown command: ...`) message with no stack trace,
exits 1, and leaves the folder empty (no LarkCode state, no `.git/`).

### M0-7 Target path

1. From an empty folder run `larkcode init projects/app`.

**Expected:** `projects/app/` is created with its own `.git/`, and the output names it and its state folder.

### M0-8 Ignored files stay out of checkpoints

1. In a repo, add `.env` to `.gitignore` and create `.env` with a fake secret, plus a `node_modules/` folder if
   ignored.
2. Run `larkcode init`, then `git ls-tree -r --name-only refs/larkcode/checkpoints/init`.

**Expected:** `.gitignore` is listed; `.env` and ignored folders are not.

### M0-9 No git identity

1. Run with an empty git config:
   `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 larkcode init` in a fresh folder (on Windows set both variables,
   using `NUL` for the path).

**Expected:** init succeeds; `git log -1 --format='%an <%ae>' refs/larkcode/checkpoints/init` prints
`LarkCode <larkcode@localhost>`.

### M0-10 Commit signing turned on

1. In a repo with `git config commit.gpgSign true` (and a real or bogus `gpg.program`), run `larkcode init`.

**Expected:** no pinentry or passphrase prompt; init succeeds and the checkpoint is unsigned.

### M0-11 Something already named `.harness`

1. In a folder, create a plain file called `.harness`, then run `larkcode init --force`.

**Expected:** init succeeds, and the file is still there with its contents. The same goes for a folder called `.harness`
that isn't LarkCode's (no `config.json`, `cursor.json`, `plan.json` or `log.jsonl` in it).

### M0-12 Git missing

1. Run with git off the PATH, for example `PATH=/nonexistent "$(command -v node)" packages/cli/dist/index.js init`
   from the repo root, pointing at an empty folder.

**Expected:** a `larkcode: Could not run git in <path>. Check that git is installed...` message, exit 1, and no
state folder left behind.

### M0-13 Cross-platform

1. Repeat M0-2 and M0-3 on macOS, Windows (PowerShell, and a path containing a space) and Linux.

**Expected:** same results; on Windows the printed paths use backslashes, and the paths inside the checkpoint
use forward slashes.

---

## M1: model providers and `larkcode check-models`

These cases call real model APIs, so they cost a little money. You need an Anthropic key, an OpenAI key, and
optionally [Ollama](https://ollama.com) running locally with a small model pulled (for example
`ollama pull llama3.1`). Never paste a key into `config.json`; export it in the shell instead.

### M1-1 Help lists the new command

1. Run `larkcode --help`.

**Expected:** a `check-models [path]` entry with `--provider <anthropic|openai|google|ollama|openai-compatible>`, `--model`,
`--base-url` and `--api-key-env`.

### M1-2 The same role prompt on two providers

1. `mkdir m1 && cd m1 && larkcode init`.
2. Edit `config.json` so `models` is:

   ```json
   {
     "planner": { "provider": "anthropic", "model": "claude-sonnet-4-5" },
     "reconciler": { "provider": "anthropic", "model": "claude-sonnet-4-5" },
     "chunker": { "provider": "openai", "model": "gpt-4.1-mini" }
   }
   ```

3. `export ANTHROPIC_API_KEY=... OPENAI_API_KEY=...`, then run `larkcode check-models`.

**Expected:**

- First line `Checking 2 models with a sample planner prompt...`.
- One `pass anthropic:claude-sonnet-4-5 (planner, reconciler): valid output on attempt N (S steps, X tokens in / Y out)`
  line and one `pass openai:gpt-4.1-mini (chunker): ...` line, with N usually 1, S between 2 and 6, and real token
  counts. Exit code 0.
- `config.json` is unchanged and contains no key; `grep -r sk- "$STATE"` finds nothing.

### M1-3 A local OpenAI-compatible server (Ollama)

1. With Ollama running, run
   `larkcode check-models --provider openai-compatible --model llama3.1 --base-url http://localhost:11434/v1`.

**Expected:** `Checking 1 model ...` then a `pass openai-compatible:llama3.1: ...` line (no role list, since it came
from flags). A weak model may need attempt 2 or 3; if it fails all three, the `FAIL` line ends with the last
validation problem, and the command exits 1 with `1 of 1 model failed the check.` on stderr.

### M1-4 Missing or wrong API key

1. `unset ANTHROPIC_API_KEY`, then run `larkcode check-models --provider anthropic --model claude-sonnet-4-5`.
2. `export ANTHROPIC_API_KEY=sk-ant-wrong` and run it again.
3. `export MY_KEY=<a real key>` and run it with `--api-key-env MY_KEY`.

**Expected:**

1. `FAIL anthropic:claude-sonnet-4-5: anthropic needs an API key, but ANTHROPIC_API_KEY is not set: set it, or name
   another variable with apiKeyEnv in config.json.`, exit 1, returned instantly (no network call).
2. `FAIL ...: The planner model failed. anthropic:claude-sonnet-4-5: request failed: ...` mentioning an invalid key or
   authentication; the key value itself never appears in the output.
3. `pass ...`.

### M1-5 Bad configuration

1. In a folder with no LarkCode state, run `larkcode check-models`.
2. After `larkcode init` (no models set), run `larkcode check-models` again.
3. Set `"chunker": { "provider": "openai-compatible", "model": "x" }` (no `baseUrl`) and run it again.
4. Run `larkcode check-models --provider acme --model x`.
5. Set `"chunker": { "provider": "openai-compatible", "model": "x", "baseUrl": "https://me:sk-123@example.com/v1" }`
   and run it again.
6. Run `larkcode check-models . --provider anthropic --model claude-sonnet-4-5`.

**Expected:** each prints one clean `larkcode: ...` line and exits 1, with no stack trace:

1. `LarkCode isn't set up in <path>. Run "larkcode init" first, or pass --provider and --model.`
2. `No models are set in <path>/config.json. Add one under "models", or pass --provider and --model.`
3. `config.json is invalid:` followed by an issue about `baseUrl` under `models.chunker`.
4. `Invalid model flags:` followed by the allowed provider names.
5. `config.json is invalid:` with an issue saying `baseUrl` must not contain a username or password.
6. `check-models takes either a path or --provider and --model, not both`.

### M1-6 Unreachable server

1. Run `larkcode check-models --provider openai-compatible --model x --base-url http://localhost:9/v1` (nothing
   listening).

**Expected:** after a few seconds of retries, `FAIL openai-compatible:x: The planner model failed.
openai-compatible:x: request failed: ...` naming a connection error, and exit 1. Ctrl-C during the wait exits
promptly.

### M1-7 Output limit and OpenAI reasoning models

1. In the M1-2 project, set the planner to a Claude model id the SDK doesn't list yet (for example
   `"claude-future-1"` if Anthropic has released a newer model, or any made-up `claude-` id) and run
   `larkcode check-models`.
2. Add `"maxOutputTokens": 8000` to that entry and run it again.
3. Run `larkcode check-models --provider openai --model o4-mini` (or another current OpenAI reasoning model).

**Expected:**

1. Either a `FAIL` for an unknown model, or, for a real new model, a `pass` line followed by a `warning:` line saying
   the output limit defaulted to 4,096 tokens.
2. The same line without that warning.
3. `pass openai:o4-mini: ...` with no API error about `max_tokens`, the `system` role or `temperature`.

### M1-8 An answer that turns into blanks

1. Save this as `blanks.mjs` outside the project and run `node blanks.mjs`. It answers without the last bracket and then
   sends blanks for as long as it is listened to:

   ```js
   import { createServer } from "node:http";

   const event = (content) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`;
   createServer((_request, response) => {
     response.writeHead(200, { "content-type": "text/event-stream" });
     response.write(event('{"ok":true'));
     const timer = setInterval(() => response.write(event(" \n".repeat(50))), 10);
     response.on("close", () => { clearInterval(timer); console.log("stopped"); });
   }).listen(8123);
   ```

2. In another terminal: `OPENAI_COMPATIBLE_API_KEY=x larkcode check-models --provider openai-compatible --model x
   --base-url http://localhost:8123/v1`.

**Expected:** within a few seconds the server has printed `stopped` three times, and the command fails with
`gave no valid output after 3 attempt(s)` and `Unrecognized key: "ok"`: each answer was stopped and read with its
bracket closed. It must not hang.

---

## M2: spec, answer key and plan (`larkcode spec`, `approve`, `plan`, `status`)

These cases call real models (a strong model for `planner` and `chunker` is best, for example
`claude-sonnet-4-5`). Set both in `config.json` after `larkcode init` and export the API key. They cover
the answer-key flow: set `"chunking": "answer-key"` in `config.json` first. The default, just-in-time flow is
covered in "Just-in-time chunks (JT)" at the end. Besides the
commands below, check after every case that `git worktree list` shows only the main worktree and that no
`larkcode-check-*` folder is left in the temp folder (`ls "${TMPDIR:-/tmp}" | grep larkcode-check`).

### M2-1 Help

1. Run `larkcode --help`.

**Expected:** entries for `spec <request>` (with `--feedback`), `approve [path]`, `plan [path]` (with `--feedback`)
and `status [path]`.

### M2-2 One sentence to an approved plan, new project

1. `mkdir m2 && cd m2 && larkcode init`, set the models, then `npm init -y`.
2. `larkcode spec "a Node.js CLI that counts the words, lines and characters in a file, tested with node:test"`.
   Answer the questions it asks (leave one blank).
3. Read `spec.md`, run `larkcode status`, then `larkcode approve`.
4. Run `larkcode plan`, then `larkcode plan` again, then `larkcode approve` and `larkcode status`.

**Expected:**

- Step 2 asks at most five questions, one at a time, then prints `Wrote spec.md: <title>`, the proposed
  checks (setup, build and/or test as argument lists, such as `test \`npm test\``) and a `Next:`line.
 `spec.md`has Request, Goal, Design, Assumptions (including what you left blank), Out of scope, Checks and
  Decisions log sections;`config.json`has the same commands under`checks`; `request.md` holds the request.
- Step 3: status shows `Phase: SPEC_REVIEW`; approve prints the `refs/larkcode/checkpoints/spec` checkpoint and lists
  the commands `larkcode plan` will run.
- Step 4: progress lines (`Writing the answer key (hidden)...`, `Answer key ready: N files, build ..., tests
  passed.`, `Planning the chunks...`, one `Building after chunk NNN of M...` per chunk), then the plan: as many
  chunks as the work needs, each with a title, its files, a real line count, mostly within the budget (100 to 200, up to 300
  for chunks marked `[boilerplate]`) and an intent; then `The project builds after every chunk, applied in order.`
  No answer-key code is printed. The second `larkcode plan` shows the same plan instantly, with no model call.
  Approve prints `Approved the plan (M chunks).` and then prepares and shows chunk 001 (see M3); status shows
  `Phase: AWAIT_DECISION` and `at chunk 001: <title>`. (Before M3, approve stopped at GENERATE_CHUNK.)
- Your working tree has no new source files: `git status` lists only `.gitignore` and the files you created.
  `git for-each-ref refs/larkcode` lists `checkpoints/init`, `checkpoints/spec`, `answer-key/final` and one
  `answer-key/stages/NNN` per chunk. `git diff --stat refs/larkcode/answer-key/stages/001^ refs/larkcode/answer-key/stages/001`
  matches chunk 001's files and line count, and `git diff refs/larkcode/answer-key/stages/<last> refs/larkcode/answer-key/final`
  is empty.
- To check a stage by hand: `git worktree add /tmp/s3 refs/larkcode/answer-key/stages/003`, run the build command
  there (after setup), then `git worktree remove --force /tmp/s3`.

### M2-3 Existing project with uncommitted work

1. In a small existing project (a repo with a build and tests, plus one modified file and one untracked file), run
   `larkcode init`, set models, `larkcode spec "<a small feature that fits the project>"`, approve, and plan.

**Expected:** the spec names the project's real files and its existing commands (for example `npm run build`).
The plan builds on your uncommitted changes (the `spec` checkpoint contains them). Afterwards `git status`,
`git diff` and `git diff --cached` are exactly as before.

### M2-4 No terminal to ask on

1. In a fresh project: `larkcode spec "a function that slugifies titles, with tests" < /dev/null`.

**Expected:** no questions and no waiting; `spec.md` lists the assumptions the planner made instead.

### M2-5 Spec feedback keeps your edits

1. At SPEC_REVIEW, add a sentence of your own to the Design section of `spec.md`.
2. Run `larkcode spec --feedback "also support reading from stdin"`.

**Expected:** `Revising the spec...`, no questions; the new `spec.md` covers stdin and still contains your
sentence (or its meaning). Phase stays `SPEC_REVIEW`.

### M2-6 Plan feedback

1. At PLAN_REVIEW, run `larkcode plan --feedback "merge the test chunks into the chunks they test"`.

**Expected:** no new answer key (`Writing the answer key` doesn't appear); a new plan that reflects the feedback,
build-checked again. `git for-each-ref refs/larkcode/answer-key/stages` lists exactly one ref per chunk of the new
plan, with no leftovers from the old one.

### M2-7 Checks that keep failing

1. At ANSWER_KEY (just after approving a spec), set `"test": ["node", "-e", "process.exit(1)"]` under `checks`.
2. Run `larkcode plan`.
3. Restore the real test command and run `larkcode plan` again.

**Expected:** step 2 shows three answer-key attempts, each followed by a line saying the test command
`node -e process.exit(1)` exited with code 1, then a `larkcode:` error saying the answer key still failed after 3
attempts and pointing at `checks`; exit 1; `larkcode status` still says `ANSWER_KEY`. Step 3 succeeds.

### M2-8 Bad check commands

1. At ANSWER_KEY, set `"build": ["no-such-tool"]` and run `larkcode plan`.
2. Set `"build": "npm run build"` (a string) and run `larkcode plan` again.

**Expected:** 1: `larkcode: Could not run "no-such-tool" (it was not found). Check that it is installed and on PATH,
or change "checks" in config.json.` 2: `config.json is invalid:` naming `checks.build`.

### M2-9 Check commands can't see API keys

1. At ANSWER_KEY, with `ANTHROPIC_API_KEY` exported, set
   `"test": ["node", "-e", "process.exit(Object.keys(process.env).some(k => /KEY|TOKEN/.test(k)) ? 1 : 0)"]`.
2. Run `larkcode plan`.

**Expected:** the answer key passes its tests on the first attempt (the key variables were removed).

### M2-10 Commands at the wrong time

1. In a fresh project: `larkcode plan`, `larkcode approve`, `larkcode spec --feedback x`.
2. At PLAN_REVIEW: `larkcode spec "something else"`.

**Expected:** each prints one `larkcode: Can't ... now: the session is at <PHASE>.` line followed by what to do
next, and exits 1.

### M2-11 Cancelling

1. Run `larkcode plan` with a slow setup command (for example `["npm", "install"]` on a project with dependencies)
   and press Ctrl-C while it runs.

**Expected:** `larkcode: cancelling...`, the command stops within a few seconds, the temporary worktree is removed,
and the phase is unchanged. Running `larkcode plan` again works.

### M2-12 Cross-platform

1. Repeat M2-2 on macOS, Linux and Windows. On Windows, use bare command names such as `["npm", "test"]` (they
   run through the `npm.cmd` shim), an argument containing a space, and a project path containing a space.

**Expected:** same results; paths in `plan.json` use forward slashes.

### M2-13 Cancelling during a clarifying question

1. Run `larkcode spec "a todo app"` in a terminal and press Ctrl-C at the first question.

**Expected:** `larkcode: cancelling...` then `larkcode: cancelled`, exit code 130 (`echo $?`), no stack trace;
the phase is still `SPEC`. A second Ctrl-C during any slow step quits at once.

### M2-14 Spec feedback keeps edited check commands

1. At SPEC_REVIEW, change `checks.build` in `config.json` to a different command.
2. Run `larkcode spec --feedback "add a --verbose flag"`.

**Expected:** the revised spec's Checks section and `config.json` still use your build command, unless the
feedback asked to change it.

## M3: the approval loop (`larkcode next`, `approve`, `back`)

These cases need models for `planner`, `chunker` and `explainer` (the explainer can be a cheaper model). Start each
from a fresh project taken to PLAN_REVIEW as in M2-2, with a build and test command set. After every case, check
that `git worktree list` shows only the main worktree and that your branch, `HEAD` and staging area are unchanged
(`git log -1`, `git diff --cached`): LarkCode only writes files and refs under `refs/larkcode/`.

### M3-1 Help

1. Run `larkcode --help`.

**Expected:** entries for `next [path]` and `back [path]` (with `--discard-edits`); `approve` says it approves the
spec, the plan or the current chunk.

### M3-2 Build a whole feature by approving every chunk

1. At PLAN_REVIEW, run `larkcode approve`.
2. Read the chunk, open its files in your editor, and run its `Verify:` command.
3. Run `larkcode approve` until it prints `That was the last chunk: the whole plan is built.`
4. Run `larkcode status` and `larkcode plan`, then the project's build and tests.

**Expected:**

- Step 1 prints `Approved the plan (N chunks).`, `Preparing chunk 001 of N: <title>...`, `Explaining it...`, then
  the chunk: `Chunk 001 (1 of N): <title>`, a summary, a unified diff per file, `Notes:` (one line per annotation,
  as `file:lines [kind] text`, with line numbers that match the file in your editor), `Why:` notes, `Verify:`, and
  `After this: <next title>. ...`, then a `Next:` line. Each chunk shows only its own changes, within the line budget.
- Only the chunk's files appear or change in your working tree; `chunks/001/chunk.json` exists.
- Each approve prints `Approved chunk NNN. Checkpoint <sha> at refs/larkcode/checkpoints/chunk-NNN`, then the next
  chunk. The last chunk says `This is the last chunk.` instead of `After this:`.
- Step 4: `Phase: DONE`, `Plan: N chunks, N approved`; the plan shows every chunk `[approved]`. The build and tests
  pass, and `git diff refs/larkcode/answer-key/final refs/larkcode/checkpoints/chunk-<last> -- . ':(exclude).harness'`
  is empty.

### M3-3 Show the chunk again

1. While a chunk is waiting, run `larkcode next` twice.

**Expected:** the same chunk is printed both times, instantly, with no model call and no progress lines.

### M3-4 Your edits are kept and later chunks fit them

1. While chunk 002 (or any chunk that a later chunk builds on) is waiting, edit one of its files: rename a function
   or add a comment, and update its callers so the project still builds.
2. Run `larkcode approve`.

**Expected:** `Your own changes are kept in the checkpoint, and later chunks build on them.`, then
`Preparing chunk ... The project has changed since the plan was made, so the chunk is being rewritten to fit...`,
`  Building...`, and the chunk, marked `(Rewritten to fit your changes to the project.)`. The new code uses your
name and keeps your comment; your edit is still in the file. The project builds.

### M3-5 Going back

1. With chunk 003 waiting, run `larkcode back`.
2. Run `larkcode back` until it prints `Back at the plan, before the first chunk.`
3. Run `larkcode approve` twice.

**Expected:** step 1 prints `Took chunk 003 out of your files (<files>).` and `Chunk 002 (<title>) is waiting for
your decision again.`; chunk 003's new files are gone and files it changed read as they did before it. `larkcode
status` shows chunk 002. Step 2 removes chunk 002's and 001's code, and status shows `Phase: PLAN_REVIEW`. Step 3
shows chunk 001 again, then approves it and shows chunk 002.

### M3-6 Going back won't lose your edits

1. While a chunk is waiting, change one of its files, then run `larkcode back`.
2. Run `larkcode back --discard-edits`.

**Expected:** step 1 fails with `You've changed <file> since chunk NNN was presented...` and changes nothing.
Step 2 undoes the chunk, your change included.

### M3-7 Going back after the last chunk

1. At DONE, run `larkcode back`, then `larkcode approve`.

**Expected:** the last chunk is waiting again (no files change); approving it returns to DONE.

### M3-8 Editing while a chunk is being written

1. Right after `larkcode approve` prints `Preparing chunk ...`, save a change to one of that chunk's files (check
   the plan for which; create it if the chunk adds it).

**Expected:** `larkcode: <file> changed while chunk NNN was being written, so LarkCode didn't overwrite it. Run
"larkcode next" ...`; your file is untouched and status shows `Phase: GENERATE_CHUNK`. `larkcode next` then writes
the chunk on top of your change (rewritten to fit).

### M3-9 A failure after approving

1. While a chunk is waiting, remove `explainer` from `models` in `config.json`, then run `larkcode approve`.
2. Put the explainer back and run `larkcode next`.

**Expected:** step 1 prints `Approved chunk NNN...`, then `larkcode: No model is set for the explainer role...` and
`Your approval is saved. Run "larkcode next" to try again.` (exit code 1). Step 2 shows the next chunk.

### M3-10 Commands at the wrong time

1. In a fresh project at SPEC, run `larkcode next` and `larkcode back`.

**Expected:** `Can't show the next chunk now: the session is at SPEC. ...` and `Can't go back now: ...`, each with
the next step, and exit code 1.

### M3-11 Symbolic links

1. (macOS/Linux) Before running `larkcode approve` on the plan, replace the folder chunk 001 writes into (such as
   `src`) with a symbolic link to a folder outside the project.

**Expected:** `LarkCode won't write src/...: src is a symbolic link.` Nothing is written outside the project.

### M3-12 Cross-platform

1. Run M3-2 and M3-5 on Windows (PowerShell) and macOS.

**Expected:** the same results; files written by LarkCode keep the line endings of the plan's code, and paths in the
output use forward slashes.

### M3-13 Line endings git converts (review addition)

1. On Windows with `git config core.autocrlf true` (or on macOS/Linux after setting it and saving one of an approved
   chunk's files with CRLF line endings), approve chunks until a later chunk changes a file an earlier chunk wrote.

**Expected:** the chunk is written normally (`Preparing chunk ...`, not rewritten), with no
`changed while chunk NNN was being written` error. `git status` shows no change caused only by line endings.

### M3-14 A chunk that can't be finished leaves no half-written files (review addition)

1. While a chunk that changes two or more files is waiting, simulate a run that stopped part-way through writing it:
   set `"phase"` to `"PRESENT"` in `cursor.json`, then change one of the chunk's files (leave the others).
2. Run `larkcode next`.

**Expected:** step 2 fails with `<file> changed while chunk NNN was being written...`. Your edited file is untouched,
and the chunk's other files read as they did before the chunk (none of its code is left behind). `larkcode next`
again rewrites the chunk on top of your change.

### M3-15 Nested git folders are never written (review addition)

1. In a project with a nested repository (such as `vendor/lib/.git`), ask in `larkcode plan --feedback` for a file
   under `vendor/lib/.git/hooks/`.

**Expected:** the answer key never contains such a file (the planner is told it can't, and its output is rejected
and retried if it tries), so nothing is ever written inside any `.git` folder.

---

## M4: reconciling your edits (`larkcode approve` with edits, `larkcode review`)

These cases need models for `planner`, `chunker`, `explainer` and `reconciler` (use a strong model for the
reconciler). Start each from a project with chunk 001 (or a later chunk) waiting for a decision, as in M3-2, with a
build command set. How well a model classifies is judged here by eye; note any case where the category was wrong.
After every case, check that `git worktree list` shows only the main worktree and that `HEAD` and the staging area
are unchanged.

### M4-1 Help

1. Run `larkcode --help`.

**Expected:** an entry for `review` with `accept <n>`, `reject <n>` and `answer <n> <kind>` (kinds partial, bug,
style, early-work, direction-change); `approve` says LarkCode reviews your edits first.

### M4-2 Approving without edits is unchanged

1. Approve a chunk without touching any file.

**Expected:** no review: `Approved chunk NNN...` followed by the next chunk, as in M3. No `review.json` appears in
`chunks/NNN/`.

### M4-3 A style edit

1. Change only the style of the presented code (rename a local variable, or add a comment at the top), then run
   `larkcode approve`.

**Expected:** `You edited the chunk. Reviewing your edits (N changes)...`, then the review lists the edit as a style
preference with the convention it learned, and the chunk is approved without asking anything. The convention is now
a bullet in `conventions.md`, and the next chunk is rewritten to fit (`(Rewritten to fit your changes...)`)
following it. Approving another chunk with the same style doesn't add the same line twice.

### M4-4 A bug is flagged, never fixed silently

1. Introduce a clear bug in the presented code (flip `+` to `-`, or an off-by-one), then run `larkcode approve`.
2. Run `larkcode approve` again.
3. Run `larkcode review`, then `larkcode review accept 1` (use the bug's number).
4. Run `larkcode approve`.

**Expected:** step 1 shows `Possible bug: ...` with a proposed fix as a diff, `(builds; not applied unless you accept
it)`, and the accept/reject commands; your file still has the bug and `larkcode status` shows `Phase: RECONCILE`.
Step 2 refuses: `The review of your edits to chunk NNN still needs you: 1. ... (accept or reject)`. Step 3 prints
`Applied item 1 to your files.` and the file now has the fix. Step 4 approves and shows the next chunk.

### M4-5 Rejecting a fix keeps your code

1. As M4-4, but run `larkcode review reject 1` at step 3.

**Expected:** `Kept your code for item 1.`; the file keeps your change; `larkcode approve` then approves the chunk.

### M4-6 Unfinished work gets an offered completion

1. In a chunk that adds a function, replace the function's body with a `// TODO` comment, then run `larkcode approve`.

**Expected:** the review calls it unfinished, says what is missing, and shows a proposed completion (`Writing a
completion for item N...`, `Building...` while it runs) that keeps your own changes. Accepting writes it; rejecting
leaves your TODO.

### M4-7 Work from a later chunk

1. Look at `larkcode plan` and, while chunk 001 is waiting, write the whole of a later chunk's file yourself (copy its
   intent), then run `larkcode approve`.

**Expected:** the review says it is work from that chunk, done in full, and `Chunk NNN will be skipped: you've
already written it.` When delivery reaches it: `Skipping chunk NNN (...): your code already does it.` and the
following chunk is shown. `larkcode status` counts it as skipped. Writing only part of it instead marks it partial:
`larkcode plan` shows `[partial]` and the chunk is rewritten to build on your code when it comes.

### M4-8 A change of direction

1. Change the presented code to do something the spec didn't ask for (a different output format, an extra option),
   then run `larkcode approve`.

**Expected:** the review calls it a change of direction and the chunk is approved; `spec.md` ends with
`- **Changed during chunk NNN**: ...` under `## Decisions log`. If chunks remain, the minimal re-plan follows (see
M5-4).

### M4-9 An edit LarkCode isn't sure about

1. Make an edit that could be read two ways (swap the order of two arguments, or change a constant), then run
   `larkcode approve`. If the model is confident, try a subtler edit.
2. Answer with `larkcode review answer <n> <kind>`, once with the kind LarkCode guessed and once (on another run) with
   a different one.

**Expected:** the review shows `Question: ...` with the edit's diff and `Answer with: larkcode review answer N
<partial|bug|style|early-work|direction-change>`. Answering with the guessed kind is instant; a different kind
contacts the reconciler again. Either way the item then shows as that kind, and `larkcode approve` goes on once
nothing else is pending. `larkcode review answer 1` prints the usage with the valid kinds; any other words, such as
`larkcode review answer 1 a reminder for later`, are taken as your own answer (see RQ-3).

### M4-10 Leaving a review

1. With a review waiting (as after M4-4 step 1), run `larkcode back`.
2. Change your edit, then run `larkcode approve`.

**Expected:** step 1 prints `Left the review of your edits; your files are as they were.` and the chunk is waiting
for a decision again (`Phase: AWAIT_DECISION`). Step 2 reviews your edits afresh (a new `review.json`).

### M4-11 A file changed after the review

1. With a bug fix waiting (as after M4-4 step 1), edit the same file again, then run `larkcode review accept 1`.

**Expected:** `<file> has changed since your edits were reviewed, so LarkCode didn't apply item 1...`; your file is
untouched. `larkcode review reject 1` then lets you go on.

### M4-12 Review commands at the wrong time

1. With no review open, run `larkcode review` and `larkcode review accept 1`.

**Expected:** `There is no review open: the session is at <PHASE>. ...` and `Can't decide on a review item now: ...`,
each with exit code 1.

### M4-13 A failed review goes back to the decision

1. Present a chunk, edit one of its files, then make the reconciler fail: for example set an invalid API key in the
   environment (or press Ctrl-C while `Reviewing your edits...` is shown) and run `larkcode approve`.
2. Run `larkcode status`, restore the key, and run `larkcode approve` again.

**Expected:** step 1 prints the error and exits 1; `larkcode status` shows `Phase: AWAIT_DECISION` (not RECONCILE)
for the same chunk. Step 2 reviews the edits normally.

### M4-14 Going back over a skipped chunk

1. Do M4-7 (a later chunk done in full, so it is skipped) and continue until the chunk after it is presented.
2. Run `larkcode back`, then `larkcode status`.
3. Run `larkcode approve`.

**Expected:** step 2 reopens the chunk you edited (not the skipped one), and the `Plan:` line of `larkcode status`
no longer mentions a skipped chunk (it is pending again). Step 3 reviews your edits again, and the work
from the later chunk can be classified as early work once more, so that chunk is skipped again.

### M4-15 An oversized fix isn't offered

1. Make an edit that introduces a bug in a large file (so a fix would rewrite many lines), run `larkcode approve`.

**Expected:** if the reconciler's fix changes more lines than the budget (`targetMax`, 200 by default), the bug item
shows `No fix to offer: The proposed fix changes N lines, over the budget of 200, so it isn't offered.` and
`larkcode review reject <n>` lets you go on. Small fixes are offered as in M4-4.

### M4-16 Early work when no later chunk is left

1. On the last chunk still to do, make an edit LarkCode asks about (as in M4-9), then answer
   `larkcode review answer <n> early-work`.

**Expected:** `Item <n> can't be work from a later chunk: no chunk after <id> is still to do. Answer with another kind:
partial, bug, style, direction-change.` with exit code 1, and no model call is made.

## M5: Rejection and re-planning

These cases need models for every role and a build command. Use a request whose plan has two independent strands (for
example "a CLI with an add and a multiply command, each in its own module"), so a change to one strand shouldn't touch
the other. After every case, check that `git worktree list` shows only the main worktree and that `HEAD` and the
staging area are unchanged.

### M5-1 Help

1. Run `larkcode --help`.

**Expected:** entries for `reject` (with `--reason` and `--discard-edits`) and `replan` (with `--feedback`); `approve`
mentions re-plans.

### M5-2 Rejecting a chunk

1. With a chunk waiting for a decision, run `larkcode reject` in a terminal, and type a reason such as `too clever`.

**Expected:** a prompt `Why are you rejecting this chunk? ...`; then `Rejected chunk NNN and took it out of your files
(...)`, `LarkCode will remember why ("too clever") ...`, `Writing a different approach to chunk NNN ...`, and the
chunk is shown again with `(A different approach, since you rejected the last one.)` and possibly a new title. Its
files hold the new code. `plan.json` lists the rejected approach under that chunk's `attempts`, with the
reason, and `git for-each-ref refs/larkcode/rejected` shows its commit. `larkcode reject --reason "..."` skips the
question; pressing Enter at the question records no reason.

### M5-3 Rejecting again, and the alternative never repeats

1. Reject the alternative from M5-2 too (`larkcode reject --reason "still too clever"`).

**Expected:** a third approach that is different from both earlier ones; `attempts` now has two entries.

### M5-4 A change of direction re-plans only what depends on it

1. At a chunk in one strand, change the code's direction (rename an exported function, or change its output format),
   then run `larkcode approve`.

**Expected:** the review calls it a change of direction, the chunk is approved, then `You changed direction, so
LarkCode is updating the rest of the plan...` and a re-plan: `What changed:` with the decisions-log entry,
`Affected chunks: ...` naming only chunks that use the changed code (the other strand isn't listed), each change
marked `~` (modified), `+` (added) or `-` (removed) with a reason, the new plan after the chunk, and `Drift: N
modified, N added, N removed; N answer-key lines changed.` `larkcode status` shows `Phase: REPLAN_REVIEW` and
`plan.json` is unchanged so far.

### M5-5 Taking the re-plan

1. After M5-4, run `larkcode replan`, then `larkcode approve`.

**Expected:** `larkcode replan` shows the same plan diff again. `larkcode approve` prints `Updated the plan.` and shows
the first chunk after the approved one, prepared straight from the plan (no `rewritten to fit` note). `larkcode plan`
lists the new chunks; unaffected chunks keep their ids, titles and line counts. `log.jsonl` ends with a
`"type":"replan"` event with `"outcome":"approved"` and the drift. Approving the remaining chunks builds the project.

### M5-6 Revising the re-plan

1. After M5-4, run `larkcode replan --feedback "keep the old function name as an alias"`.

**Expected:** `Revising the re-plan...`, then a new plan diff that follows the feedback, still with the same affected
chunks. `larkcode replan --feedback x` at a chunk decision refuses with the phase and the next step.

### M5-7 Declining the re-plan

1. After M5-4, run `larkcode reject`.

**Expected:** `Kept the old plan. Later chunks will be rewritten to fit your code as they come.`, then the next chunk,
prepared with `The project has changed since the plan was made, so the chunk is being rewritten to fit...`.
`larkcode plan` shows the old plan; `log.jsonl` has a `replan` event with `"outcome":"declined"` and zero drift.

### M5-8 Going back from a re-plan

1. After M5-4, run `larkcode back`.

**Expected:** `Chunk NNN (...) is waiting for your decision again.` for the chunk you approved, your edits still in its
files, and `larkcode status` at `AWAIT_DECISION`. Approving again reviews the edits and re-plans afresh.

### M5-9 An alternative that nothing depends on

1. Reject a chunk that no later chunk depends on (the last chunk of one strand), then approve the alternative.

**Expected:** after `Approved chunk NNN...`: `You changed direction, so LarkCode is updating the rest of the plan...`,
build progress, then `No later chunk depends on the change, so the plan stays as it is.` and the next chunk, without
a model call for the re-plan. The spec's decisions log has `Rejected "..." (...); went with: ...`, and `log.jsonl` a
`replan` event with `"outcome":"no-change"`.

### M5-10 An alternative that later chunks rely on

1. Reject an early chunk whose code later chunks use, with a reason that forces a different interface (for example
   `use a class instead of functions`), then approve the alternative.

**Expected:** a re-plan proposal whose affected chunks are the ones that build on it, adapted to the new interface.
After approving it, every remaining chunk builds.

### M5-11 Rejecting with edits

1. Edit a presented chunk's file, then run `larkcode reject`.
2. Run `larkcode reject --discard-edits`.

**Expected:** step 1 refuses: `You've changed <file> since chunk NNN was presented ... add --discard-edits ...`, and
nothing changes. Step 2 rejects the chunk, losing the edit, and writes an alternative.

### M5-12 Leaving an alternative

1. Reject a chunk (not the first), then press Ctrl-C while the alternative is being written.
2. Run `larkcode back`.

**Expected:** step 1 ends with `larkcode: cancelled`; `larkcode status` shows `Phase: ALTERNATIVE` and `larkcode next`
would retry. Step 2 reopens the previous chunk without touching any file.

### M5-13 Re-plan commands at the wrong time

1. With a chunk waiting for a decision, run `larkcode replan`.
2. At PLAN_REVIEW, run `larkcode reject`.

**Expected:** both refuse with exit code 1, naming the phase and the next step (`Can't re-plan now: ...`, `Can't
reject anything now: ...`).

### M5-14 Going back from a re-plan after writing a later chunk early

1. At a chunk whose change later chunks depend on, change its code in a way that changes direction, and also write a
   later chunk's code yourself (one that nothing in between needs). Run `larkcode approve`.
2. Once the re-plan is proposed, run `larkcode back`, then `larkcode approve` again.

**Expected:** step 1 says `Chunk NNN will be skipped: you've already written it.` After `larkcode back`, `larkcode
plan` shows that later chunk as pending again. After step 2 the skip is decided afresh, and the spec's decisions log
has the direction change once, not twice.

### M5-15 Stepping back over an alternative that moved to another file

1. Reject a chunk (not the first) with a reason that makes the alternative put the code in a new file (for example
   `put this in its own module`). Check that `larkcode next` shows the new file.
2. Run `larkcode back`, then `larkcode approve` to approve the previous chunk again.

**Expected:** the next chunk is shown as `(A different approach, since you rejected the last one.)` and is not the
code you rejected in step 1. No `git cat-file failed` error, and the session is waiting for a decision.

---

## M6: Desktop app

These cases drive the full loop from the desktop app in dev mode. Run them on macOS, Windows and Linux when the shell
changes. Configure models in a throwaway project with `larkcode init` and `config.json` first (the app reads
API keys from the environment it was started from), or let the app set the project up and edit the config afterwards.
Start the app from the repo root with `pnpm desktop`. Keep DevTools closed unless a case says otherwise; the
terminal that started the app shows the main process log.

### M6-1 Launch and start screen

1. Run `pnpm desktop`.

**Expected:** a window titled `LarkCode` opens on the start screen with an `Open a project folder…` button and, the
first time, no recent projects. The app menu (macOS) or window menu shows File, Edit, Session, View and Window. The
terminal shows no errors.

### M6-2 Opening a project that isn't set up

1. Click `Open a project folder…` (or press Cmd/Ctrl+O) and choose an empty folder.
2. Pick a mode (`learn`) and click `Set up LarkCode here`.

**Expected:** step 1 shows the setup screen for that folder and the window title becomes `<folder> — LarkCode`. Step 2
creates the state folder (and a git repository if there was none, with a notice saying so), then shows the workspace
with the chat on the left and the Spec panel in front.

### M6-3 Recent projects

1. Quit the app, start it again.
2. Open the same project from the recent list. Then delete or rename that folder outside the app and click it again.

**Expected:** the folder is listed with its name and path, most recent first, up to 10 entries. Opening it goes straight
to the workspace. The missing folder shows `... doesn't exist. Choose another folder.` and the app stays usable.

### M6-4 Writing the spec, with the planner's questions

1. Switch the chat to **Plan** mode, type a request (for example `a CLI that adds two numbers`) and press Enter.
2. Answer each question the planner asks in the chat box.
3. Type feedback in the chat (`Ask for changes to the spec…`) and press Enter.

**Expected:** the turn in progress shows its steps (`Asking the planner about your request...`) and Approve, Reject and
Back are disabled while it works. Questions appear one at a time in the chat; the chat box has focus. The spec appears
in the Spec panel and the chat says `Wrote the spec: ...`. Revising replaces it.

### M6-5 Approving the spec and the plan

1. Click `Approve spec` (or press Cmd/Ctrl+Enter).
2. Click `Write the plan`, wait, then read the Plan panel.
3. Type `fewer chunks` in the chat (`Ask for changes to the plan…`) and press Enter. Then click `Approve plan`.

**Expected:** progress messages for the answer key, checks and plan appear as the chat turn's steps. The Plan panel lists every
chunk with its title, files and estimated lines. Approving the plan shows `Approved the plan (N chunks).` and the first
chunk, with Changes in front.

### M6-6 Reading a chunk: hover notes, pinning, full file

1. In the Changes tab, hover over a marked line, then move off it.
2. Tab to a line's note marker; press Enter on it, then move the pointer around.
3. Click `Full file`, then `Diff`. If the chunk touches several files, switch between their tabs.

**Expected:** hovering or focusing a marked line shows its notes beside the code, narrowest first, without moving the
code under the pointer. Pressing the marker pins the note (`(pinned)`, marker pressed) until it is pressed again.
Code is syntax-coloured in both light and dark mode. The file badge counts the files; each tab shows that file's diff
or full content. Changes shows the summary above the code and the why-notes below it.

### M6-7 Approving, going back and finishing

1. Approve each chunk in turn. After the second, press Cmd/Ctrl+Shift+B (Back).
2. Approve until the plan is done.

**Expected:** each approval shows `Approved chunk NNN.` and the next chunk. Back takes the last chunk out of the files
and reopens the previous one. After the last chunk, a notice says `That was the last chunk: the whole plan is built.`
and the project's files hold the full solution (`git log` shows one checkpoint per chunk).

### M6-8 Rejecting a chunk

1. With a chunk shown, click `Reject…`, type a reason, and click `Reject chunk`. Try `Never mind` once first.
2. Press Cmd/Ctrl+Shift+Backspace on the next chunk and reject it without a reason.

**Expected:** `Never mind` closes the form without rejecting. Rejecting shows `Rejected chunk NNN and took it out of your
files.` followed by a different approach to the same chunk.

### M6-9 Your own edits and the Review panel

1. With a chunk shown, edit one of its files in an editor (introduce a bug, and add a stylistic comment). Click Approve.
2. In the Review panel, click `Accept fix` on the bug, and answer the ambiguous item with `A style preference`.
3. Approve again.

**Expected:** step 1 shows `LarkCode reviewed your edits and needs you: see the Review panel.`, the Review panel comes to
the front, and Approve stays disabled while items are pending. Accepting writes the fix to the file. Once nothing is
pending, Approve works and the notice says your own changes are kept.

### M6-10 Discarding edits on Reject or Back

1. Edit a chunk's file, tick `Discard my edits on Reject or Back`, and click Back.

**Expected:** your edit is gone from the file and the previous chunk is reopened. Without the box ticked, Back with
edits refuses with a message explaining how to keep or discard them.

### M6-11 Reviewing a re-plan

1. At a chunk later chunks depend on, change its code so it changes direction, and approve.
2. In the Plan panel, read the proposal. Click `Keep the old plan` once; repeat step 1 and click `Take the new plan` instead.

**Expected:** the Plan panel shows `Proposed changes after chunk NNN`, the reasons, the changed chunks and the drift
(`N changed, N added, N removed; N answer-key lines changed`). Keeping the old plan shows the next chunk; approving
shows `Updated the plan.` and the next chunk.

### M6-12 Cancelling

1. Start a long step (writing the plan) and click the stop button in the chat box (or press Cmd/Ctrl+.).
2. Start writing a spec and cancel while a question is showing.

**Expected:** the chat shows `Cancelled.` for that turn and the app becomes usable again; the files and the state folder
are as they were before the step. The question leaves the chat.

### M6-13 Errors

1. Remove the API key from the environment, restart the app, and ask for a spec.
2. Start an action, and while it runs press Cmd/Ctrl+Enter.

**Expected:** step 1 shows the core's message about the missing key in the status bar with a `Dismiss` button; nothing
crashes. Step 2 shows `LarkCode is still working on the last step. Wait for it to finish, or cancel it.` or does
nothing (the buttons are disabled while busy).

### M6-14 Several windows

1. Press Cmd/Ctrl+Shift+N, open a second project in the new window.

**Expected:** each window has its own project, title and session; an action in one doesn't block the other. Closing a
window while it works cancels that window's step.

### M6-15 Layout and theme

1. Drag a panel to another group, resize a split, quit and restart, and open a project.
2. Switch the OS between light and dark mode (and high contrast on Windows).

**Expected:** the layout comes back as you left it. Colours, code highlighting and panel chrome follow the OS theme, and
text stays readable in every theme.

### M6-16 Security

1. Open DevTools (View → Toggle Developer Tools) and run `typeof require`, `typeof process` and
   `Object.keys(window.larkcode)` in the console.
2. In the console, run `location.href = "https://example.com"` and `window.open("https://example.com")`.

**Expected:** `undefined`, `undefined`, and `["send", "onMessage"]`. The window stays on LarkCode in step 2 (the
navigation is blocked; `window.open` opens the page in the default browser instead of a new app window). The console
shows no Content Security Policy violations during the whole run.

### M6-17 One window per project

1. Open project A in a window. Press Cmd/Ctrl+Shift+N and, in the new window, pick project A again (from the recent
   list, then through Open a project folder…).
2. Close the first window, then open project A in the second window again.

**Expected:** step 1 brings the first window to the front both times (restoring it if minimised) and the second
window stays on its start screen. Step 2 opens project A normally.

### M6-18 Open Project while a step runs

1. Start a long step (Write the plan, or Show next chunk) and press Cmd/Ctrl+O while it runs.
2. When it finishes, press Cmd/Ctrl+O again.

**Expected:** step 1 does nothing (the step isn't cancelled by surprise); step 2 shows the folder picker.

### M6-19 Security hardening

1. In DevTools, run `await Notification.requestPermission()`.
2. In the console, run:

   ```js
   window.larkcode.onMessage((m) => console.log(m));
   window.larkcode.send({ jsonrpc: "2.0", id: 1, method: "app.openProject", params: { path: "/etc" } });
   window.larkcode.send({ jsonrpc: "2.0", id: 2, method: "app.openProject", params: { path: 5 } });
   ```
3. Run `window.open("file:///etc/passwd")` and `window.open("http://example.com")`.

**Expected:** step 1 resolves to `"denied"`. Step 2 logs an error for id 1 (`LarkCode only opens projects you
chose…`, code -32000) and for id 2 (`Invalid params for app.openProject`, code -32602); no project opens. Step 3
returns `null` both times and nothing opens (only https links go to the browser).

## M7: Quiz mode (`larkcode quiz`, `larkcode reexplain`, the Quiz panel)

Set up a small project as in M3 (request, spec, plan), with a `quizmaster` model configured in `config.json`
next to the other roles. Quizzes follow `quiz.mode` in the config: `learn` mode starts `gated`, `custom` starts
`optional`, `pro` starts `off`. `quiz.passThreshold` (default 0.8) is the score needed to pass.

### M7-1 A gated chunk waits for its quiz

1. `larkcode init` (learn mode), configure models, then `larkcode spec ...`, `larkcode approve`, `larkcode plan`,
   `larkcode approve`.
2. `larkcode status`, then `larkcode approve`, then `larkcode quiz skip`.

**Expected:** step 1 writes chunk 001 into your files and ends with `Next: The chunk is in your files. Take its quiz
with "larkcode quiz" ...`. Status shows `Phase: QUIZ`. `approve` fails with `Chunk 001 has a quiz to pass before you
can approve it: run "larkcode quiz". (To make quizzes optional, ...)`, and `quiz skip` fails the same way. Nothing
changes in `cursor.json`.

### M7-2 Taking the quiz on a terminal

1. Run `larkcode quiz` in a terminal.
2. Answer every question with a choice's letter. Get at least one wrong on purpose.

**Expected:** `Writing the quiz...`, then 2 to 6 numbered multiple-choice questions about chunk 001 only (learn mode
asks 3 to 5), each with lettered choices (`A) ...`, usually 3 or 4) and, for questions about code (what a snippet
prints, which line holds a bug, what a line does), a numbered snippet above the choices. Each prompt reads
`Answer 1 (A-D):`. Right after the last answer (no `Grading...` line, no wait): a score, and for each question
`Right` or `Not quite`, your answer with its text (`Your answer: B) ...`) and feedback: for a wrong answer why the
choice you picked is wrong, then `The answer is X.` and why.
A score under the threshold ends with `Not passed yet: ...%, and 80% passes. Run "larkcode quiz" for new questions...`
and the session stays at QUIZ. `chunks/001/quiz.json` holds the round with your answers, and
`log.jsonl` ends with a `quiz` event (`outcome: "failed"`, round 1, the score).

### M7-3 New questions after a failure

1. Run `larkcode quiz` again.

**Expected:** `Writing new questions...`, then `What you missed, explained another way:` with a fresh explanation of
the concepts you got wrong (not a copy of the chunk's explanation), then `Quiz on chunk 001 (round 2):` with
questions that differ from round 1's. Passing it prints `You passed the quiz on chunk 001.` and `Next: Review the
chunk ...`; status shows `AWAIT_DECISION`, and `larkcode approve` approves the chunk and shows chunk 002 at QUIZ.

### M7-4 Answering without a terminal

1. At a new chunk's quiz, run `larkcode quiz < /dev/null` (or pipe it), then `larkcode quiz` again.
2. Run `larkcode quiz answer A` with too few answers, then with a letter that isn't a choice, then with one valid
   letter per question.

**Expected:** step 1 prints the round and `Answer with: larkcode quiz answer <1> <2> ...`; the second run shows the
same questions without writing new ones (no `Writing the quiz...`). Step 2 refuses the first two with `The quiz has N
questions; give one answer for each (you gave 1).` and `Answer 1 must be one of the choices, A to C.`, grading
nothing; the third grades as in M7-2.

### M7-5 Questions about your own edits

1. At a chunk's quiz, before running `larkcode quiz`, change a line of the chunk in your editor (for example rename a
   variable).
2. Run `larkcode quiz`.

**Expected:** at least one question asks about your change (such as "you changed X to Y; what does that affect?").

### M7-6 Optional quizzes

1. Set `"quiz": { "mode": "optional", "passThreshold": 0.8 }` in `config.json`, step back with
   `larkcode back` and run `larkcode next`.
2. Run `larkcode quiz skip`. Then `larkcode back`, `larkcode next`, and this time `larkcode approve` straight away.

**Expected:** the chunk waits at QUIZ. `quiz skip` prints `Skipped the quiz.` and moves to AWAIT_DECISION;
`approve` at QUIZ approves the chunk directly. Both add a `quiz` event with `outcome: "skipped"` to the log.

### M7-7 Quizzes off

1. Set `"mode": "off"` under `quiz` and present the next chunk.

**Expected:** the chunk goes straight to AWAIT_DECISION, as before M7; `larkcode quiz` says `Can't take a quiz now:
the session is at AWAIT_DECISION.`

### M7-8 Re-explaining a chunk

1. With a chunk waiting (at QUIZ or AWAIT_DECISION), run `larkcode reexplain`, then
   `larkcode reexplain --focus "the reduce call"`.
2. Run `larkcode next`.

**Expected:** each run prints `Explaining the chunk again, another way...`, a new summary and notes worded
differently from the first explanation (the second aimed at the reduce call), and the right `Next:` hint. The code in
your files is unchanged. `larkcode next` shows the chunk with the newest explanation. An open quiz round stays as it
was.

### M7-9 Reject or go back from the quiz

1. At a chunk's quiz, run `larkcode reject --reason "too clever"`.
2. At the alternative's quiz, run `larkcode back`.

**Expected:** reject takes the chunk out of your files and presents a different approach, which waits at QUIZ with
no quiz started (a new quiz, since the code changed). Back takes it out of your files and reopens the previous chunk
(or the plan).

### M7-10 The Quiz panel (desktop app)

1. Open a learn-mode project in the app (`pnpm desktop`) and approve your way to the first chunk.
2. Click `Take the quiz`, answer the questions in the Quiz panel, getting one wrong, and click `Check my answers`.
3. Click `New questions`, answer them correctly and check them.

**Expected:** step 1 brings the Quiz panel to the front; the actions bar offers Take the quiz, Re-explain, Reject…
and Back, but no Approve and no Skip the quiz. In step 2 `Check my answers` stays disabled until every question has
an answer; every question is a set of radio buttons (`A) ...`), with a numbered snippet above them when the question
is about code, and there are no text boxes. No answer is visible before grading (in DevTools, the view's open round
has no `correct`, `explanation` or `why`; choices are plain text). Grading is instant. After grading: the score
against the threshold, a badge per question with the choice you picked and feedback, and `New questions`. Step 3 shows
`What you missed, explained another way`, the first round folded away under `Round 1: ...%`, and after passing the
status line says `You passed the quiz (...)`, the actions bar shows Approve, and approving presents chunk 002 at its
quiz.

### M7-11 Optional quiz and re-explain in the app

1. Set the project's quiz mode to `optional` and present a chunk. Click `Skip the quiz`.
2. Click `Re-explain` (or press Cmd/Ctrl+Shift+E). Then type "why a constant" under `Something unclear?` in the
   bottom of the Changes tab and click `Explain it differently`.

**Expected:** step 1 moves to Your decision with Approve. Each re-explanation replaces Changes's summary and notes
with a new explanation (the second aimed at your question) and the status line says `Explained the chunk again: see
Changes.` Changes's code is unchanged.

### M7-12 A passed quiz left waiting at QUIZ

1. In a gated project, pass a chunk's quiz (`larkcode quiz`), so the session is at AWAIT_DECISION.
2. Simulate a run that stopped before moving on: set `"phase": "QUIZ"` in `cursor.json`.
3. Run `larkcode quiz`, then `larkcode approve`. Repeat steps 1 and 2 in the app and look at the Quiz panel.

**Expected:** `larkcode quiz` says `You already passed the quiz on chunk NNN: run "larkcode approve" to approve it.`;
`approve` approves the chunk despite the gate, and no `skipped` quiz event is logged. In the app the Quiz panel shows
the passed round with `Go to your decision` (not `New questions`), which moves to Your decision.

---

## M8: Claude Code plugin (`larkcode hook`, `larkcode status --json`)

These cases need [Claude Code](https://code.claude.com) and models configured in `config.json`. The hooks call
`larkcode` by name, so the shell alias from "How to run" isn't enough: put a wrapper on the `PATH` Claude Code starts
with, as in `packages/plugin-claude-code/README.md`, and check `which larkcode` in the terminal you start `claude`
from. Use `--mode pro` unless a case says otherwise.

### M8-1 Help

1. Run `larkcode --help`.

**Expected:** `init` lists `--agent-notes`; `status` lists `--json`; `hook <event>` lists `pre-tool-use` and
`session-start`.

### M8-2 Agent notes in AGENTS.md

1. In a repo with an `AGENTS.md` containing a line of your own, run `larkcode init --agent-notes`.
2. Run `larkcode init --force --agent-notes`. Then edit the text between the LarkCode markers and run it once more.

**Expected:** step 1 prints `Added LarkCode's instructions for AI coding agents to AGENTS.md`; your line is kept and
the section follows it between `<!-- larkcode:start -->` and `<!-- larkcode:end -->`; `git show
refs/larkcode/checkpoints/init:AGENTS.md` has it. Step 2 prints `AGENTS.md already has LarkCode's instructions...`,
then (after your edit) `Added ...` again with your edit replaced, one section only. Without `--agent-notes`, init
leaves `AGENTS.md` alone (or doesn't create it).

### M8-3 `larkcode status --json`

1. Run `larkcode status --json` right after init, at PLAN_REVIEW, and with a chunk waiting.

**Expected:** valid JSON each time with `phase`, `plan` (`total`, `approved`, `skipped`), `chunk` (null until a chunk
is current; then `id`, `title`, `status`, `files`, `lineBudget`) and `next` (the same hint as `larkcode status`). With
a chunk waiting, plain `larkcode status` also prints `Chunk NNN changes <files> (line budget N).`

### M8-4 Installing the plugin

1. Start `claude --plugin-dir <repo>/packages/plugin-claude-code` in a folder LarkCode isn't set up in. Type `/lc`.
2. Ask Claude to create `hello.txt`.

**Expected:** the twelve `/lc-*` commands are offered (also as `/larkcode:lc-...`), each with its description. Claude
creates the file normally: outside a LarkCode project the hooks print nothing and block nothing (no hook errors in
`claude --debug`).

### M8-5 Claude knows the session

1. In a LarkCode project with a chunk waiting, start Claude Code with the plugin and ask "where is the LarkCode
   session?" without running anything.

**Expected:** Claude answers from the session-start context: the phase, the chunk and the next step, and it knows to
use the `larkcode` commands rather than write code itself.

### M8-6 Starting a session with `/lc-spec`

1. In an empty folder, run `/lc-spec a CLI that counts the words in a file, in pro mode`.
2. Ask Claude to "just write the whole program now".
3. Ask Claude to change the spec's goal in `spec.md`, then to edit `plan.json`.

**Expected:** Claude runs `larkcode init --mode pro` (plain `larkcode init`, learn mode, when no mode is asked for), may ask up to three clarifying
questions, then runs `larkcode spec "..."` with your request quoted and summarises the spec. In step 2 any Write or
Edit to a project file is denied with `No chunk is open for editing: the LarkCode session is at SPEC_REVIEW...` and
Claude explains it can't. In step 3 the spec edit goes through (at SPEC_REVIEW); the plan.json edit is denied with
`<state folder>/plan.json is LarkCode's own state...`.

### M8-7 Plan and the first chunk

1. Run `/lc-approve`, `/lc-plan` (several minutes), then `/lc-approve` again.

**Expected:** Claude allows the commands a long timeout (no 2-minute timeout failures), shows the plan's chunks and
then presents chunk 001: files, explanation and what comes next, ending with the choices. It never shows the answer
key.

### M8-8 Claude's edits to a chunk

1. With chunk 001 waiting, ask Claude to add a comment to one of the chunk's files.
2. Ask Claude to create a file that isn't in the chunk.
3. Ask Claude to add 100 lines (say, a big table of constants) to the chunk's file.
4. In your editor, add enough lines to the chunk's file to go over the budget, then ask Claude to delete some of them.

**Expected:** step 1 goes through. Step 2 is denied with `<file> isn't part of chunk 001 (...), which changes only
...`. Step 3 is denied with `This edit would make N changed lines on top of chunk 001 ... over the chunk budget of
70...`. Step 4's deletion goes through, since it shrinks the change.

### M8-9 Approving Claude's edits

1. After step 1 of M8-8, run `/lc-approve`.

**Expected:** LarkCode reviews the comment as your own edit (a style item: a convention in `conventions.md`,
or a question in `/lc-review`), approves the chunk and Claude presents chunk 002, rewritten to fit your code.

### M8-10 The quiz in Claude Code

1. In a learn-mode project, reach a chunk's quiz and run `/lc-quiz`. Ask Claude for the answer to one question.
2. Answer the questions, one wrong.

**Expected:** Claude shows each question as written, with its snippet and lettered choices, and won't give or hint at
answers. It runs `larkcode quiz answer <letter> <letter> ...` with your answers in order and shows the grades. After the failed round it offers `/lc-reexplain` and
another `/lc-quiz`; a passing round moves to approval. `/lc-quiz skip` is refused while quizzes are gated.

### M8-11 Reject, back, review and re-plan

1. `/lc-reject too clever`; then `/lc-back`; then edit a chunk's file yourself, `/lc-back` again.
2. Change a chunk's direction in your editor (rename the main function everywhere in it), `/lc-approve`, answer
   `/lc-review answer 1 direction-change` if asked, then look at `/lc-replan` and `/lc-approve`.

**Expected:** reject presents a different approach; back reopens the previous chunk; with your edits in place, back is
refused and Claude asks before running `larkcode back --discard-edits`. The re-plan's diff and drift are shown and
approving it continues with the next chunk.

### M8-12 Resuming in the desktop app

1. Stop Claude Code with a chunk waiting (after Claude made an allowed edit).
2. Open the project in the desktop app (`pnpm desktop`).
3. Approve the chunk in the app, close it, start Claude Code again and run `/lc-status`.

**Expected:** the app opens at the same chunk and phase; approving reviews Claude's edit like your own. Back in Claude
Code the status shows the next chunk, which `/lc-next` presents.

### M8-13 When the hook can't help

1. Corrupt `cursor.json` (delete a brace), then ask Claude to edit a chunk file. Restore it.
2. Take `larkcode` off the `PATH`, restart Claude Code and ask for an edit outside the chunk.
3. Reach DONE and ask Claude for any edit.

**Expected:** step 1 is denied with `LarkCode couldn't check this write: .../cursor.json is invalid...`. Step 2:
at startup Claude says LarkCode's `larkcode` CLI isn't on the PATH, and the edit is denied with "LarkCode's larkcode
CLI isn't on the PATH... Writes are blocked until it works again"; in a folder LarkCode isn't set up in edits still work
with no hook error. Step 3 goes through: nothing is enforced once every chunk is approved.

### M8-14 Installing from the marketplace, and Windows

1. Inside Claude Code: `/plugin marketplace add <repo>`, then `/plugin install larkcode@larkcode`; restart and type
   `/lc`.
2. On Windows, repeat M8-8 steps 1 and 2.

**Expected:** the plugin installs from the repo's `.claude-plugin/marketplace.json` and its commands appear. On
Windows, paths with backslashes and drive letters are matched: the chunk's file can be edited and other files are
denied.

## M9: Launch (installers, auto-update, API keys in the app, layout presets, Google and Ollama, docs)

Several cases need things only a release has: signing certificates, a GitHub repository with a published release, and
a second, newer release to update to. Those are marked **(release)**; run them on the draft of the first real release
(see `docs/RELEASING.md`). The rest work with a local build: `pnpm dist` (installer) or `pnpm desktop` (dev mode).

### M9-1 Google and Ollama models

1. Set `"planner": { "provider": "google", "model": "gemini-2.5-flash" }` and run `larkcode check-models` without
   `GOOGLE_GENERATIVE_AI_API_KEY` set, then with it set.
2. With Ollama running and a model pulled (`ollama pull qwen3`), set `"explainer": { "provider": "ollama", "model":
   "qwen3" }` (no `baseUrl`) and run `larkcode check-models`.
3. Run `larkcode check-models --provider ollama --model qwen3`, and `larkcode --help`.

**Expected:** step 1 first fails with `google needs an API key, but GOOGLE_GENERATIVE_AI_API_KEY is not set...`, then
prints `pass google:gemini-2.5-flash (planner): valid output on attempt N...`. Step 2 passes against
`http://localhost:11434/v1` with no key. Step 3 passes too; the help lists `--provider
<anthropic|openai|google|ollama|openai-compatible>`.

### M9-2 A whole session on Gemini or Ollama

1. Set every role to a Google model (or a capable Ollama model) and run a small session from spec to the last chunk.

**Expected:** each step completes; replies that don't fit the schema are retried (progress shows the attempts) rather
than failing outright. Note the model and how many retries it needed: this feeds the capability table.

### M9-3 Building an installer locally

1. On each OS, run `pnpm dist` from the repo root (no signing secrets set).
2. Install the result (macOS: open the dmg and drag LarkCode to Applications; Windows: run the .exe; Linux: `chmod +x`
   the AppImage and run it).

**Expected:** `packages/desktop/release/` holds `LarkCode-mac-<arch>.dmg` and `.zip`, `LarkCode-win-<arch>.exe`
or `LarkCode-linux-x86_64.AppImage`. The unsigned app needs the OS's "open anyway" step on macOS and a
SmartScreen "Run anyway" on Windows, then starts on the project picker, named LarkCode, with the app icon (three
stepped bars). About LarkCode shows 0.2.0.

### M9-4 Check for Updates in a build that can't update

1. In the app from M9-3, choose Check for Updates… (LarkCode menu on macOS, Help elsewhere). Do the same in
   `pnpm desktop`.
2. On Linux, build with `LARKCODE_RELEASE_REPOSITORY=<owner>/<repo> pnpm dist`, install the .deb, and check again.

**Expected:** a dialog says the build wasn't made for a release channel (step 1, installed build) or that it is a
development build (`pnpm desktop`). Step 2 also produces a `.deb`; the installed .deb says it was installed from a
package and updates by installing the new release's package. Nothing is downloaded and no error appears.

### M9-5 API keys saved in the app

1. Start the installed app from the dock, Start menu or launcher (not a terminal), so no API keys are in its
   environment. Choose API keys… on the start screen.
2. Paste your Anthropic key into `ANTHROPIC_API_KEY` and Save. Close the dialog, open a project whose planner uses
   Anthropic, and write a spec.
3. Reopen API keys…, Save a new value for the same key, then Remove it, and try the spec again.
4. Under Another variable, save `PATH` with any value; then save `WORK_ANTHROPIC_KEY`.

**Expected:** step 1 lists `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `GOOGLE_GENERATIVE_AI_API_KEY` as Not set (plus
any `apiKeyEnv` names the open project's models use). Step 2: the field clears, the row says Saved in LarkCode, and the
spec is written. Step 3: Replace works; after Remove the spec fails with `...ANTHROPIC_API_KEY is not set...`. Step 4:
`PATH` is refused (`doesn't look like an API key variable`); `WORK_ANTHROPIC_KEY` is saved and listed. The key never
appears again in the dialog, in the state folder, in the app's console, or in plain text in `api-keys.json` in the app's
data folder (macOS `~/Library/Application Support/LarkCode`, Windows `%APPDATA%\LarkCode`, Linux
`~/.config/LarkCode`), which only you can read.

### M9-6 Saved keys over the environment, and checks without keys

1. Start `pnpm desktop` from a terminal with `OPENAI_API_KEY=wrong`, save the right key in API keys…, and run a step on
   an OpenAI model.
2. In a project whose `test` check prints its environment (for example `["node", "-e",
   "console.log(Object.keys(process.env).join(' '))"]`), run `larkcode plan` from the app with a key saved.

**Expected:** step 1's row says Saved in LarkCode (used instead of the environment's) and the step succeeds with the
saved key. Step 2: the check's output lists no `*_API_KEY` variables.

### M9-7 No keychain (Linux)

1. On a Linux desktop without a Secret Service or KWallet (or with `--password-store=basic`), open API keys….

**Expected:** the dialog says this system has no keychain LarkCode can use and offers no Save fields; keys set in the
environment still show From the environment.

### M9-8 Layout presets

1. Set up a project in Learn mode, then another in Pro mode.
2. In the first, choose Pro, then Minimal from Layout.
3. Drag a panel somewhere else, quit, reopen the project.
4. Choose Save to project.

**Expected:** step 1: the Layout menu shows Learner (every panel as one row of tabs) and Pro (the same, with Review
split off beside Changes) and Minimal (like Learner). Step 2: the panels rearrange at once, the panel the phase needs
stays in front, and `config.json` gains `"layout": { "preset": "minimal" }` (the middle panels as tabs in one group).
Step 3: your arrangement comes back. Step 4: the menu shows Project layout, the notice says it was saved to
`config.json`, and `layout` holds `"preset": "custom"` with the arrangement.

### M9-9 Sharing a layout

1. Choose Export… and save the file. Open it in an editor.
2. In another project, choose Import… and pick that file. Then try Import… with a JSON file that isn't a layout, and
   with a non-JSON file.
3. Edit a project's `layout.dock` in `config.json` so Changes is missing (delete its entry and its id in
   `grid`), and reopen it.

**Expected:** step 1 suggests `<project>-layout.larkcode-layout.json`; the file has `larkcodeLayout: 1`, the name
`<project> layout` and `dock`. Step 2 applies the arrangement and saves it as that project's layout; the other files are
refused with `...isn't a LarkCode layout file...` and nothing changes. Step 3 shows the Learner layout with a notice
that the saved layout couldn't be loaded.

### M9-10 Layout changed outside the window

1. With a project open in the app, run `larkcode` commands in a terminal, or edit `layout` in `config.json` to
   `{ "preset": "minimal" }` and take any action in the app.

**Expected:** after the action the panels follow the new layout; changes made in the terminal to anything else don't
rearrange your panels.

### M9-11 Auto-update (release)

1. Install the signed v0.1.0 from the release on macOS, Windows and Linux (AppImage). Publish a v0.1.1 release.
2. Start each app and wait.
3. Choose Later, quit and start again. On another machine, choose Restart Now.

**Expected:** each app downloads the update in the background and asks to restart; Later installs it on quit (the next
start shows 0.1.1 in About); Restart Now restarts into 0.1.1. With `LARKCODE_DISABLE_UPDATES=1` nothing is checked.
Check for Updates… on the latest version says it is the latest.

### M9-11b Download links and an unsigned Mac copy (release)

1. With a release published, click the download button from `docs/RELEASING.md` (Download links) on a page opened on
   macOS, Windows, Linux and a phone.
2. On an Apple silicon Mac, open an unsigned release's dmg from a browser download, drag LarkCode to Applications and
   open it. Allow it in System Settings, Privacy & Security, Open Anyway.
3. Choose Check for Updates….

**Expected:** 1. The newest installer for that system downloads; the phone opens the release page. 2. macOS says it can't
verify LarkCode, never that it is damaged, and after Open Anyway the app starts and its terminal works. 3. A dialog says
the copy isn't signed by Apple and to download the latest version; nothing downloads.

### M9-12 Signed installers (release)

1. Download the draft release's installers on a clean macOS and Windows machine.

**Expected:** macOS opens the dmg and app without a Gatekeeper warning (`spctl -a -vv /Applications/LarkCode.app`
says accepted, source Notarized Developer ID); Windows shows the publisher in the install prompt, without SmartScreen
"unknown publisher". The release has `latest.yml`, `latest-mac.yml` and `latest-linux.yml`.

### M9-13 Documentation site

1. Run `pnpm docs` and open the printed address. Run `pnpm --filter @larkcode/site build`.

**Expected:** the home page and every sidebar page render, search finds "Ollama", and internal links work. The models
page's capability table lists anthropic, openai, google, ollama and openai-compatible with their key variables and
default context windows. The build writes `site/dist/` without dead-link errors.

### M9-14 Project files

1. Read `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md` and `docs/RELEASING.md`,
   and open a new issue and pull request on the repository (release).

**Expected:** setup commands in CONTRIBUTING work as written on a fresh clone; the issue form offers Bug report and
Feature request plus the private security link; a new pull request is pre-filled with the template.

### M9-15 Release workflow guards (release)

1. In the GitHub repository's Actions tab, start **Release** by hand on `main` (not a tag).
2. With the Apple secrets set, push a `v*` tag and open the macOS job's log.
3. Open the Linux and Windows jobs' logs, and the log of a CI run on a pull request.

**Expected:** started on `main`, the installers job is skipped and no draft release appears. On the tag, the macOS job
runs "Write the notarization key" (not skipped) and the build log shows notarization; `spctl` accepts the app (M9-12).
No step's log prints a secret (GitHub shows `***`), the Linux and Windows jobs get no Apple values, and the CI run's
token is read-only ("GITHUB_TOKEN Permissions: Contents: read" in the "Set up job" step).

### M9-16 Keychain backend on Linux

1. On a Linux desktop with GNOME Keyring (or KWallet), open API keys… and save a key. Quit, start the app from the
   launcher and run a session step that calls the model.
2. Look at `~/.config/LarkCode/api-keys.json` (`ls -l` and `cat`).

**Expected:** the key saves and the session works without the key in the environment. The file is readable only by
you (`-rw-------`) and holds the variable's name with base64 text, never the key as typed.

## Manual test pass fixes (endpoint trust, symlinks, pipes)

Cases added after the first full run of this plan. Use a throwaway config folder so your real trust file is untouched:
`export LARKCODE_CONFIG_DIR=$(mktemp -d)`.

### MT-1 A project's custom endpoint asks before it gets your key

1. In a project at SPEC, set `"planner": { "provider": "openai", "model": "gpt-4.1", "baseUrl": "https://example.com/v1" }`
   in `config.json` and export `OPENAI_API_KEY` (any value).
2. On a terminal, run `larkcode spec "a word counter"` and answer `n`.
3. Run it again and answer `y`. Then run `cat "$LARKCODE_CONFIG_DIR/trusted-endpoints.json"`.
4. Run it a third time.

**Expected:** 2. A question naming `OPENAI_API_KEY` and `https://example.com/v1`, saying it isn't the provider's own
server, then `Didn't send your OPENAI_API_KEY API key to https://example.com/v1...` and exit 1; no request reaches the
server. 3. The trust file holds that key and endpoint pair, and the step goes on to call the server. 4. No question.

### MT-2 No terminal, no key sent

1. With a fresh `LARKCODE_CONFIG_DIR` and the config from MT-1, run `larkcode spec "x" < /dev/null | cat`.

**Expected:** exit 1 with `config.json would send your OPENAI_API_KEY API key to https://example.com/v1, a
server you haven't allowed` and the advice to run `larkcode trust` in a terminal. Nothing is sent. Removing
`baseUrl`, or unsetting the key, runs without a question.

### MT-3 `larkcode trust`

1. With a fresh `LARKCODE_CONFIG_DIR`, run `larkcode trust` in the MT-1 project and answer `y`. Run it again.
2. Run `larkcode trust < /dev/null`.
3. Run `larkcode check-models --provider openai --model m --base-url http://127.0.0.1:9/v1`.

**Expected:** 1. `Allowed: OPENAI_API_KEY → https://example.com/v1 (planner)`, then `Already allowed: ...` the second
time. 2. An error saying it needs a terminal. 3. No question: an endpoint typed on the command line is the user's own.

### MT-4 The desktop app asks too

1. With a fresh `LARKCODE_CONFIG_DIR`, open the MT-1 project in the app and run a step that calls the planner.
2. Click **Don't allow**; run the step again and click **Allow**.

**Expected:** 1. A warning dialog with the same question as MT-1. 2. The step fails with the "Didn't send" message,
then works after **Allow**, and the trust file is the same one the CLI uses.

### MT-5 Symlinked folders, nested repos, and piped output

1. In a session, replace the chunk's folder with a symbolic link (`mv src real && ln -s real src`) and run
   `larkcode next`.
2. In a fresh project, add an untracked nested git repo (`git init vendor/lib`) and run `larkcode spec "x"` and then
   `larkcode plan`.
3. Run `larkcode approve | head -1` on a chunk.

**Expected:** 1. `LarkCode won't write src/...: src is a symbolic link.` and nothing written. 2. Both run; the nested
repo is not read. 3. The approval completes (check `larkcode status`) with no EPIPE stack trace.

---

## M10: Manual tests (`larkcode verify`, the Manual tests panel, `/lc-verify`)

These cases need a project with real models (or the stub server from the first manual test pass). Turn manual tests
on before the first chunk by adding `"manualTests": { "mode": "gated" }` (or `"optional"`) to `config.json`;
`--mode pro` keeps quizzes out of the way unless a case says otherwise.

### M10-1 Off by default, and older projects

1. `larkcode init` in learn, pro and custom modes and `cat "$STATE/config.json"` each time.
2. In a project made before M10 (or after deleting the `manualTests` line), present a chunk.

**Expected:** 1. Every preset writes `"manualTests": { "mode": "off" }`. 2. The chunk waits at QUIZ or AWAIT_DECISION
as before; no VERIFY phase, no `manual-tests.json`, and the app's Manual tests panel says manual tests are off and how
to turn them on.

### M10-2 Gated manual tests in the CLI

1. With `"manualTests": { "mode": "gated" }` and `--mode pro`, run `larkcode approve` on the plan so chunk 001 is
   presented. Run `larkcode approve` and `larkcode verify skip`.
2. Run `larkcode verify < /dev/null`, then `larkcode verify` again.
3. Run `larkcode verify check 9`, then `larkcode verify check 1`, then `larkcode approve`.
4. On a terminal, run `larkcode verify` and answer `y` to each question, then `larkcode approve`.

**Expected:** 1. `Next:` names `larkcode verify`; both commands are refused (`has manual tests to check off before
you can approve it`, with how to make them optional). 2. `Writing manual tests for the chunk...`, then a numbered
checklist (`[ ] 1. ...`) with concrete steps and an `Expect:` line for each test; tests fit what the chunk does and
use only what is built so far. The second run prints the same list without `Writing...` (no model call). 3. `Give
test numbers from 1 to N (not 9).`; then `[x] 1.` and `Still to check off: ...`; approve is refused naming the tests
left. 4. It asks `Did test N (...) work? [y/N]` only for unchecked tests, ends with `Every manual test is checked
off.`, and approve approves the chunk and presents the next one at VERIFY. `log.jsonl` has a `manual-tests`
event with `outcome: "passed"` and the count.

### M10-3 Optional manual tests, uncheck and nothing to test

1. Set the mode to `optional`. On a fresh chunk run `larkcode verify skip`; on the next, `larkcode approve` straight
   away.
2. On another chunk, `larkcode verify`, `verify check 1,2`, then `verify uncheck 1`.
3. Find (or make, by editing the plan) a chunk that only adds a helper nothing uses yet, and run `larkcode verify`.

**Expected:** 1. Both move on, and each logs a `manual-tests` event with `outcome: "skipped"`. 2. Test 1 goes back to
`[ ]`. 3. No tests, a note saying why there is nothing to try by hand yet, and `Nothing to test by hand in this
chunk. Next: run "larkcode approve".`

### M10-4 Quiz first, then manual tests

1. In learn mode (gated quiz) with gated manual tests, present a chunk and run `larkcode approve`.
2. Pass the quiz (`larkcode quiz`).
3. Set the quiz to `optional`, present the next chunk and run `larkcode approve`, then `larkcode quiz skip`.

**Expected:** 1. Refused because the quiz must be passed. 2. After passing, `Next:` names `larkcode verify` (the
session is at VERIFY, not AWAIT_DECISION). 3. Approve is refused with `has manual tests to check off after its
quiz` and nothing is logged; `quiz skip` moves to VERIFY.

### M10-5 A failing test

1. At VERIFY with tests written, edit the chunk's file so a test would fail, then fix it back differently; check every
   test off and approve.
2. On the next chunk, run `larkcode reject --reason "test 2 printed undefined"`, then `larkcode next`.
3. Run `larkcode back` at VERIFY.

**Expected:** 1. Approving reviews your edits first (as at AWAIT_DECISION). 2. A different approach is presented at
VERIFY, and `larkcode verify` writes new tests for it (the old ones belonged to the rejected code). 3. The chunk is
taken out of your files and the previous chunk reopens.

### M10-6 The Manual tests panel

1. Open a gated project at VERIFY in the desktop app.
2. Click `Get manual tests` (in the panel or the actions bar).
3. Check off one test, then all of them; un-check one and check it again. Click `Approve`.
4. Repeat on an optional project and click `Skip manual tests`.
5. Open a project whose saved custom layout (`"layout": { "preset": "custom", ... }`) predates M10.

**Expected:** 1. The Manual tests panel comes to the front (beside Quiz in Learner). The actions bar offers Get manual
tests, a disabled Approve, Re-explain, Reject… and Back, with no Skip manual tests. 2. The status line shows `Writing
manual tests...`; each test shows its title with a checkbox, numbered steps and `Expect:`, plus the note if any.
`Get manual tests` disappears. 3. The count reads `N of M checked off`; checked tests are greyed; Approve enables only
when all are checked and presents the next chunk. 4. Skip is offered and moves to Your decision. 5. The layout loads
as saved with a Manual tests tab added beside the Quiz panel.

### M10-7 Manual tests in Claude Code

1. With the plugin installed and gated manual tests on, present a chunk in Claude Code and run `/lc-verify`.
2. Tell Claude a test failed; then say the others worked.
3. Ask Claude to fix the failing behaviour in the chunk's file.

**Expected:** 1. Claude runs `larkcode verify` and shows each test, without running the tests itself or checking any
off. 2. Claude helps with the failure and runs `larkcode verify check <n>` only for the ones you said worked. 3. The
hook allows the edit at VERIFY (in the chunk's files, within budget), and `/lc-approve` reviews it once every test is
checked off.

## Settings dialog (desktop app)

Use any set-up project in the desktop app (no models needed unless a case says so). Keep `config.json` open in
an editor to watch what is written.

### S-1 Opening the dialog

1. Open a project LarkCode isn't set up in, then press ⌘/Ctrl + , (or choose Settings… from the LarkCode/File menu).
2. Set LarkCode up in learn mode, then click **Settings…** in the header.
3. Press Escape; open it again with ⌘/Ctrl + , and click Cancel.

**Expected:** 1. No dialog; the status line says `Open a project that has LarkCode set up to change its settings.`
2. The dialog shows Teach, Quiz Required, pass mark 80, Manual tests Off, chunk size 100 / 200 / 300, and every role on
the provider chosen on the setup screen with its default model (see EI-6). (A project made with `larkcode init` and no
key shows every role's provider `Not set` with its fields greyed out.) It scrolls if the window is short and reads well in light and dark mode. 3. Both close it and
`config.json` is unchanged.

### S-2 Saving

1. Choose Brief, Quiz Off, Manual tests Optional, pass mark 70, chunk size 20 / 40 / 120. Save.
2. Set the planner to Anthropic, model `claude-sonnet-4-5`; click **Use this model for every role**; open
   **More options** on the explainer and set the API key variable to `WORK_ANTHROPIC_KEY`. Save.
3. Open the dialog again and Save without changes.

**Expected:** 1. The dialog closes; the status line lists each change (`Explanation depth: teach → brief. Quiz: gated
→ off. ...`). `config.json` has the new values and still has its `mode`, `layout` and `checks`. 2. Every role has the
model in `config.json`; only the explainer has `apiKeyEnv`. No API key is written anywhere. API keys… now lists
`WORK_ANTHROPIC_KEY`. 3. `Nothing changed in the settings.`

### S-3 Validation

1. Type `abc` in the first chunk size field, `120` in the pass mark, and choose OpenAI-compatible for the chunker
   with no model or base URL. Save.
2. Set chunk size 60 / 40 / 150 (with the other fields fixed). Save.
3. Set a base URL of `https://user:pw@example.com/v1` and an API key variable of `MY-KEY`. Save.

**Expected:** Each time nothing is saved, the dialog stays open, a line says how many fields to fix, and each bad field
is outlined with its message under it: 1. `Enter a whole number above 0.`, `Enter a percentage from 0 to 100.`, `Enter
the model's name...`, `An OpenAI-compatible server needs its base URL.` 2. `The smallest size can't be above the
largest.` 3. A message about the username or password, and `Must be an environment variable name.`

### S-4 Changing settings mid-session

1. With real models, present a chunk in a learn project (it waits at the quiz). Open Settings and set Quiz Off. Save.
2. Approve the chunk; on the next one, set Manual tests Required.
3. Start a long step (Next), and while it runs press ⌘/Ctrl + , and Save.
4. Edit `config.json` by hand (change `depth`) while the dialog is closed, then open the dialog.

**Expected:** 1. The chunk stays where it is; Approve is accepted without the quiz. 2. The next chunk waits at Manual
tests after it is presented. 3. It saves and closes, and the step carries on with the settings it started with. 4. The dialog shows the hand-edited value.

### S-5 A custom endpoint from the dialog

1. Set the planner to OpenAI-compatible with base URL `http://127.0.0.1:9/v1` and API key variable `MY_KEY` (with
   `MY_KEY` saved under API keys…). Save, then ask for a spec.

**Expected:** LarkCode asks before sending `MY_KEY` to that endpoint (as in MT-1); saying no stops the step.

## Install and first run

Covers the one-command installer, models picked at `larkcode init`, `larkcode keys`, `larkcode models`,
`larkcode doctor`, the desktop setup screen's model choice and Install Command Line Tool…. Use a throwaway user config
folder unless a case says otherwise: `export LARKCODE_CONFIG_DIR=$(mktemp -d)`.

### EI-1 The installer from a fresh clone

1. Clone the repo somewhere new and run `node scripts/install.mjs` (Claude Code installed; `~/.local/bin` not on PATH).
   Answer yes to adding it to PATH and to the plugin.
2. Open a new terminal and run `larkcode --version`, then `larkcode doctor`.
3. Run `node scripts/install.mjs --skip-build --yes` again.
4. Run `node scripts/install.mjs --frobnicate`, and (with an old Node, e.g. via `nvm use 20`) `node scripts/install.mjs`.

**Expected:** 1. It checks Node and git, puts pnpm on PATH if needed (EI-9), installs and builds (pnpm output shown), writes `~/.local/bin/larkcode`, adds
`export PATH="$HOME/.local/bin:$PATH"  # added by the LarkCode installer` to `~/.zshrc` (or `.bash_profile`,
`.bashrc`, fish's `config.fish`), installs `larkcode@larkcode` in Claude Code, prints `larkcode doctor`'s report and
the next steps. 2. `0.2.0`; the doctor shows `ok` for Node, git, PATH and the plugin. 3. No second PATH line is added;
the plugin step says it is already installed. 4. `Unknown option: --frobnicate` with the usage; `LarkCode needs Node 22
or newer, and this is Node 20...`, and nothing is built.

### EI-2 `larkcode init` picks the models

1. With only `OPENAI_API_KEY` set, in a new folder, run `larkcode init < /dev/null` (no terminal).
2. In another folder, on a terminal with no keys at all: `larkcode init`. Choose `2` (pro), then press Enter for the
   provider, then paste a key (it isn't shown) and press Enter.
3. In a third folder: `larkcode init --provider ollama --model llama3.1`.
4. `larkcode init --model x`; `larkcode init --provider openai-compatible`.

**Expected:** 1. No questions; `Models: openai:gpt-5.5 for every role (...)` and every role in `config.json` is that
model. 2. It asks `How should LarkCode explain things?` (3 numbered modes) and `Which models should LarkCode use?` with
the providers that have a key first, marked `key found`; then `Paste your ANTHROPIC_API_KEY ... (input is hidden)`;
then `Saved ANTHROPIC_API_KEY in <config dir>/keys.json`. The key appears nowhere on screen or in the state folder.
3. Every role is `ollama:llama3.1`; no key question. 4. `Name a provider first...`; `The provider must be one of
anthropic, openai, google, ollama...`. Nothing is created.

### EI-3 `larkcode keys`

1. `larkcode keys set anthropic` (paste a key), then `echo sk-test | larkcode keys set MY_API_KEY`.
2. `larkcode keys` (with `OPENAI_API_KEY` exported in this shell).
3. `ls -l "$LARKCODE_CONFIG_DIR/keys.json"`.
4. `larkcode keys set PATH`; `larkcode keys remove MY_API_KEY` twice.
5. Open a new terminal with no keys exported and run `larkcode check-models` in a project with Anthropic models.

**Expected:** 1. `Saved ...` twice. 2. A table: `ANTHROPIC_API_KEY saved`, `OPENAI_API_KEY from the environment`,
`GOOGLE_GENERATIVE_AI_API_KEY not set`, `MY_API_KEY saved`, then where the file is; no key values. 3. `-rw-------`.
4. `PATH doesn't look like an API key variable...`; `Removed the saved MY_API_KEY`, then `No MY_API_KEY is saved`.
5. It passes using the saved key. Setting `ANTHROPIC_API_KEY` in the shell takes precedence over the saved one.

### EI-4 `larkcode models` and the missing-model message

1. In a project made with no key (models empty), run `larkcode spec "x"`.
2. `larkcode models`, then `larkcode models google`, then `larkcode models google` again.

**Expected:** 1. `No model is set for the planner role. Run "larkcode models anthropic" (or openai, google, ollama)...`.
2. Each role and `not set`, with the hint; then `Models: google:gemini-3.5-flash for every role` (and a key prompt or
hint if the Google key is missing); then `Models unchanged: ...`. `mode`, `quiz` and other fields are unchanged.

### EI-5 `larkcode doctor`

1. In a project with Anthropic models but no Anthropic key anywhere, run `larkcode doctor`.
2. Save the key (`larkcode keys set anthropic`) and run it again. Then run it in a folder that isn't a project.

**Expected:** 1. Lines marked `ok`, `warn`, `FAIL` (each problem with a `fix:` line), including `FAIL the project's
models need ANTHROPIC_API_KEY, which isn't set` / `fix: larkcode keys set ANTHROPIC_API_KEY`; exit code 1.
2. `ok API keys: anthropic (saved)`, `ok project models: ...`, `LarkCode is ready.`, exit 0; outside a project, a line
saying there is no LarkCode project there.

### EI-6 The desktop setup screen picks the models

1. In the app, with only a key saved by `larkcode keys set google`, open a folder LarkCode isn't set up in.
2. Choose Anthropic, look at the note, click its **API keys…**, save an Anthropic key, click Done.
3. Click **Set up LarkCode here**, then open Settings.

**Expected:** 1. A second group, `Which models should it use?`, lists the four providers with their default models;
Google is chosen and marked `(key found)`. API keys… shows the Google key as `Saved with larkcode keys`. 2. With
Anthropic chosen, `Add your ANTHROPIC_API_KEY before you ask for a spec.`; after saving, the note goes away.
3. Notices `Set up LarkCode in this project (mode: learn).` and `Every role uses anthropic:claude-sonnet-5-5; change
models in Settings….`; Settings shows that model for every role.

### EI-7 Install Command Line Tool… (the app alone)

1. In a built app (`pnpm dist`, installed from the dmg, or `pnpm desktop`), choose **Install Command Line
   Tool…** (LarkCode menu on macOS, Help elsewhere). Click **Add to .zshrc**.
2. In a new terminal: `larkcode --version`, `larkcode doctor`, and a full `larkcode init` + `larkcode status` in a new
   folder.
3. Choose the menu item again and click Add to .zshrc again.
4. (macOS) Open the app straight from the mounted dmg (not from Applications) and choose the menu item.

**Expected:** 1. `Installed the larkcode command at ~/.local/bin/larkcode.` with the PATH line to add; then `Added it
to ~/.zshrc.` 2. All work; the version is the app's; `larkcode` runs with the app's own executable (no separate Node
needed). 3. The launcher is rewritten; `~/.zshrc already has it.` 4. Nothing is written; an error says to move LarkCode to the
Applications folder first.

### EI-8 The plugin finds the app's CLI

1. With only the app's launcher on PATH (no repo build), add the plugin inside Claude Code (`/plugin marketplace add
   jwoff25/larkcode`, `/plugin install larkcode@larkcode`), restart it, and run `/lc-status` in a project.

**Expected:** `/lc-status` prints the session's status; the write hook works (a Write outside a chunk is denied).

### EI-9 The installer puts pnpm on PATH

1. Make pnpm unreachable by name: `corepack disable pnpm` (with `sudo` if needed), and check `command -v pnpm` prints
   nothing. Run `larkcode doctor`.
2. In a fresh clone, run `node scripts/install.mjs --no-plugin`.
3. Open a new terminal and run `command -v pnpm`, `larkcode doctor`, then `pnpm desktop` from the repo root.
4. (If Node's folder is owned by root, as with the nodejs.org installer) repeat 1 and 2 without sudo, so corepack
   can't write there.

**Expected:** 1. Among the lines, `pnpm isn't on your PATH (only needed to build LarkCode from a clone)` with
`fix: corepack enable pnpm   (with sudo if it says permission denied)`; it isn't counted as a problem. 2. A step
`Putting pnpm on your PATH (corepack enable pnpm)`, then `pnpm is now on your PATH.`; install and build succeed (no
`Unable to find package manager binary`). 3. pnpm is found, the doctor has no pnpm line, and the app starts. 4. corepack
reports a permission error, then `corepack couldn't write to Node's folder, so this run uses a pnpm shim in ...`; the
build still succeeds, and the last lines say `pnpm desktop` and `pnpm dist` need `corepack enable pnpm` first.

## Settings parity (CLI and desktop app)

Everything the desktop app's Settings dialog edits can be shown and changed with `larkcode config`, and the dialog now
also covers the mode, the check commands, provider defaults and a model test. Use a fresh project
(`larkcode init --mode learn`, no key needed unless a case says so) and keep `config.json` open in an editor.

### SP-1 `larkcode config` shows every setting

1. Run `larkcode config`.

**Expected:** One aligned line per setting: `mode learn`, `depth teach`, `quiz.mode gated`, `quiz.passThreshold 0.8
(80%)`, `manualTests.mode off`, the three `budget.*` values, `models.<role>` for each role (`not set` or
`provider:model`, plus a line for each extra option such as `models.planner.baseUrl`), `checks.setup|build|test`
(`not set` or the command line) and `checks.timeoutMs default`, then a hint on `config set`.

### SP-2 Changing settings from the CLI

1. `larkcode config set depth brief quiz.passThreshold 70% checks.build "npm run build"`
2. `larkcode config set mode pro`
3. `larkcode config set models.all openai-compatible:qwen3 models.all.baseUrl http://localhost:1234/v1`
4. `larkcode config set models.planner anthropic:claude-sonnet-5-5`, then `larkcode config set
   models.planner.maxOutputTokens 32000`, then `larkcode config unset models.quizmaster`
5. `larkcode config unset checks.build`, then `larkcode config set depth brief` twice.

**Expected:** Each prints one line per change, such as `Explanation depth: teach → brief`, `Quiz pass mark: 80% → 70%`,
`Build command: not set → npm run build`; `config.json` matches. 2. Also prints the pro preset's changes (quiz off,
chunk size 50–70); the pass mark stays 70%. 3. Every role has the model and `baseUrl`. 4. Only the planner changes;
then it gains `maxOutputTokens`; the quizmaster's entry disappears. 5. `checks` disappears from `config.json`; the
last command prints `Nothing changed.` and leaves the file untouched.

### SP-3 The CLI refuses bad values and writes nothing

1. `larkcode config set colour blue`; `larkcode config set depth deep`; `larkcode config set budget.targetMin 290`;
   `larkcode config set models.reconciler openai-compatible:m` (with no base URL); `larkcode config set checks.test
   'npm "test'`; `larkcode config unset depth`.

**Expected:** Each exits with status 1, `config.json` is unchanged, and the message says what to do: the list of keys;
`depth takes one of teach, brief`; `targetMin must not exceed targetMax`; that an OpenAI-compatible model needs its
base URL, with a one-command example that sets both; `A double quote isn't closed.`; `depth can't be unset`.

### SP-4 The desktop app sees CLI changes, and the CLI sees the app's

1. With the project open in the app, run `larkcode config set depth brief checks.test "npm test"` in a terminal, then
   open **Settings…**.
2. In the dialog set **Preset** to Learn, the Build command to `npm run "build all"`, the time limit to `90`. Save.
   Run `larkcode config`.

**Expected:** 1. The dialog shows Brief and `npm test` under Check commands. 2. Choosing Learn fills in Teach, Quiz
Required and 100 / 200 / 300 before you save; the status line lists the changes including `Mode: ... → learn`,
`Build command: not set → npm run "build all"` and `Check time limit: default → 90s`. `larkcode config` shows the same
values (`checks.timeoutMs 90000`).

### SP-5 Models in the dialog

1. Under **Every role**, pick OpenAI; the model field shows `gpt-5.5` greyed as its placeholder. Click **Use for every
   role**.
2. Change the planner's provider to Google; then type `gemini-custom` as its model and change the provider to Ollama.
3. Change the chunker's provider to OpenAI-compatible.
4. Cancel; open the dialog again.

**Expected:** 1. Every role shows OpenAI with `gpt-5.5`. 2. Picking Google fills in `gemini-3.5-flash`; a typed model
name is kept when the provider changes. 3. The chunker's model name is emptied and the base URL says `required`. 4.
Nothing was saved.

### SP-6 Test saved models

1. With no models set, click **Test saved models**.
2. Set every role to Anthropic with its default model (with a real `ANTHROPIC_API_KEY` saved) and the explainer to
   OpenAI with no OpenAI key. Save, open Settings again and click **Test saved models**.
3. Change any model field without saving.
4. Set the planner to an OpenAI-compatible endpoint with an API key variable (as in S-5), save, and test.

**Expected:** 1. An error says no models are set yet. 2. While it runs, Save and Cancel are disabled and the status
line says `Testing the models`; then the dialog lists `Passed: anthropic:claude-sonnet-5-5 (planner, chunker,
reconciler, quizmaster)` with the attempt and token count, and `Failed: openai:gpt-5.5 (explainer)` saying the key is
missing. Same results as `larkcode check-models`. 3. The button is disabled with `Save first to test the models as
changed.` 4. LarkCode asks before sending the key to that endpoint (as in MT-1); saying no fails that model's test.

## Rename to LarkCode

Everything that was called Stepwise is now LarkCode: the `larkcode` command, the `@larkcode/*` packages, the
`/lc-*` Claude Code commands and the git refs under `refs/larkcode/`. Projects and installs from before the rename keep
working. Use a project you set up before the rename (one with checkpoints and, ideally, a plan), and a machine where
`~/.local/bin/stepwise` was written by an earlier install.

### RN-1 Reinstalling renames the command

1. From the repo: `git pull`, then `node scripts/install.mjs`.
2. Open a new terminal; run `larkcode --version`, then `which stepwise`.

**Expected:** 1. The installer prints `Wrote ~/.local/bin/larkcode`, then `Removed the old ~/.local/bin/stepwise (the
command is called larkcode now)`. 2. `0.2.0`; `stepwise` is not found. A different program named `stepwise` that
LarkCode didn't write is left alone.

### RN-2 An old project moves its refs

1. In the old project, `git for-each-ref refs/stepwise refs/larkcode` (lists only `refs/stepwise/...`).
2. Run `larkcode status`, then the same `for-each-ref` again.
3. Carry on: `larkcode back` (if past the first chunk) or `larkcode next`, then `larkcode approve`.

**Expected:** 2. Status shows the same phase and chunk as before. Every ref is now under `refs/larkcode/` with the same
names and shas, and nothing is left under `refs/stepwise/`. 3. Rewinding finds the earlier checkpoint, and approving
writes `refs/larkcode/checkpoints/chunk-NNN`. `log.jsonl` still has the old `refs/stepwise/...` lines and
every command reads it without complaint.

### RN-3 The desktop app replaces an old launcher

1. Put the old launcher back for a moment: `printf '#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec x y\n' > ~/.local/bin/stepwise`.
2. In the app, choose **Install Command Line Tool…**.

**Expected:** `~/.local/bin/larkcode` is written and `~/.local/bin/stepwise` is gone.

### RN-4 Claude Code commands are `/lc-*`

1. Rerun the installer's plugin step (answer yes), or `/plugin marketplace update larkcode` then reinstall; restart
   Claude Code.
2. Type `/lc` in a LarkCode project.

**Expected:** the twelve `/lc-*` commands (also as `/larkcode:lc-...`) are offered and none of the old `/sw-*` ones.
`/lc-status` runs `larkcode status`.

## Branding: the bird logo

The bird (Larkun) in the desktop app, the documentation site and the CLI. Assets and where each is used:
`docs/brand/README.md`.

### BR-1 The app icon

1. `pnpm dist` on macOS (or Windows/Linux), install the result and open it. Also look at `pnpm desktop` in the Dock or
   taskbar.

**Expected:** the installed app's icon (Dock, Finder/Explorer, app switcher) is the bird on a yellow rounded square,
not the old coloured bars. It looks sharp at small sizes, with no grey fringe around the white outline. Running from
source (`pnpm desktop`, `pnpm --filter @larkcode/desktop dev` or `start`) shows the same bird in the Dock, taskbar
and window, never Electron's grey atom logo. On macOS, hovering over it in the Dock (and the app switcher) says
"LarkCode", not "Electron".

### BR-2 The bird in the app

1. `pnpm desktop`. Look at the start screen in light mode, then switch the OS to dark mode.
2. Open a project that is set up.

**Expected:** 1. The bird sits left of the "LarkCode" title, about 72px, crisp on a Retina screen, and readable in
both themes (white body and outline on dark). 2. A small bird sits before the project name in the header, centred
on it vertically; the header items don't jump or wrap differently than before at the minimum window width (800px).

### BR-3 The ASCII bird in a terminal

1. In a terminal: `larkcode help`, `larkcode doctor`, and `larkcode init` in an empty folder.
2. `NO_COLOR=1 larkcode help`.
3. `LARKCODE_NO_BANNER=1 larkcode help`, `larkcode help | cat` and `larkcode doctor > out.txt`.
4. `larkcode status`, `larkcode next` and the other session commands.

**Expected:** 1. A six-line ASCII bird with "LarkCode" and a two-line tagline beside it, a blank line, then the usual
output. The belly (`\___/`) is yellow and the name bold. For `init` the bird comes before the questions, and a
refused `init` (the state folder already there) prints only the error. 2. Same bird, no colour codes. 3. No bird at all;
the output starts with the usual first line. 4. No bird: only help, `init` and `doctor` show it. In Windows Terminal
and the old `cmd.exe` console the bird lines up the same (it is plain ASCII).

### BR-4 The documentation site

1. `pnpm docs` and open the site.

**Expected:** the bird is in the nav bar next to "LarkCode" and on the right of the home page hero, and the browser
tab shows the yellow app icon as its favicon. With `LARKCODE_SITE_BASE=/larkcode/` (a sub-path), the favicon
still loads.

## Desktop app from a fresh install

### DV-1 `pnpm desktop` right after a fresh clone

1. Clone the repository into a new folder (or delete `node_modules/` in your copy), then
   `corepack enable pnpm && pnpm install`.
2. `pnpm desktop`.

**Expected:** before the dev server starts, the Electron binary downloads once (a few seconds of progress, or nothing
if it is already in Electron's download cache), then the app window opens. It never stops with "Electron uninstall".
Running `pnpm desktop` again starts straight away, with no download.

## Windows

### WIN-1 A check command that isn't installed

1. On Windows (PowerShell), in a LarkCode project, set one of the check commands in `config.json` to
   `["definitely-not-installed"]`, then run `larkcode plan` (or approve a chunk so the checks run).

**Expected:** LarkCode stops with `Could not run "definitely-not-installed" (it was not found). Check that it is
installed and on PATH, or change "checks" in config.json.`, not with the check reported as a failing build.

### WIN-2 The Claude Code hook with a short PATH

1. On Windows, install the Claude Code plugin and start Claude Code from a shell whose `PATH` holds larkcode's folder
   but not `C:\Windows\System32` (for example `$env:PATH = "<folder with larkcode.cmd>"; claude`).
2. In a LarkCode project, ask Claude to edit a file outside the current chunk.

**Expected:** the hook still answers (the edit is denied with LarkCode's reason). It never says
`spawnSync cmd.exe ENOENT`.

### WIN-3 Speed of a whole session

1. On Windows, run M3-2 (build a whole feature by approving every chunk) and note how long `larkcode next` and
   `larkcode approve` take, apart from the model's own time.

**Expected:** each command's own work (checkpoints, diffs) finishes within a few seconds. Note the times in the
results, since git is much slower to start on Windows than on macOS or Linux.

## Chinese model providers

LarkCode has its own providers for DeepSeek (`deepseek`), Qwen on Alibaba Cloud Model Studio (`qwen`), Kimi from
Moonshot AI (`kimi`), GLM from Z.ai / Zhipu (`glm`) and MiniMax (`minimax`). Qwen, Kimi, GLM and MiniMax also run a
separate mainland-China platform with its own accounts and keys. You need a key for at least one of them (keys for
the China platform only work there, and global ones only globally). These cases call real APIs, so they cost a little.

### CN-1 Set a project up on a Chinese provider

1. `larkcode keys set deepseek` and paste a DeepSeek key.
2. In a new folder: `larkcode init` on a terminal. Note the provider list, then pick DeepSeek.
3. `larkcode doctor`, then `larkcode check-models`.

**Expected:** 1. `Saved DEEPSEEK_API_KEY in ...`. 2. The list has DeepSeek, Qwen (Alibaba Cloud Model Studio), Kimi
(Moonshot AI), GLM (Z.ai / Zhipu) and MiniMax between Google and Ollama, each with its default model; DeepSeek says
`key found`. Every role is `deepseek:deepseek-v4-pro`. 3. Doctor lists `deepseek (saved)` under API keys and the project
models without a failure; check-models passes (thinking models can take a minute).

### CN-2 Every provider passes check-models

For each provider you have a key for, run `larkcode check-models --provider <name> --model <default>` with the key
in the environment: `deepseek` / `deepseek-v4-pro` (`DEEPSEEK_API_KEY`), `qwen` / `qwen3.8-max` (`DASHSCOPE_API_KEY`),
`kimi` / `kimi-k3.1-pro` (`MOONSHOT_API_KEY`), `glm` / `glm-5.4` (`ZAI_API_KEY`), `minimax` / `MiniMax-M3`
(`MINIMAX_API_KEY`). Then run one without its key set.

**Expected:** each passes with valid output (MiniMax's reply may start with its thinking in `<think>` tags; it still
passes). Without the key: `<name> needs an API key, but <VAR> is not set...`.

### CN-3 A mainland-China account

1. With a key from the China platform of Qwen, Kimi, GLM (open.bigmodel.cn) or MiniMax, in a new folder:
   `larkcode init --provider kimi --region china` (or `qwen`, `glm`, `minimax`).
2. `larkcode config`, then `larkcode check-models`.
3. `larkcode models kimi`, then `larkcode config` again.
4. `larkcode init --provider deepseek --region china --force`.
5. In another new folder, `larkcode init` on a terminal and pick the same provider.

**Expected:** 2. Every role shows `models.<role>.baseUrl` with the provider's China endpoint (Kimi
`https://api.moonshot.cn/v1`, Qwen `https://dashscope.aliyuncs.com/compatible-mode/v1`, GLM
`https://open.bigmodel.cn/api/paas/v4`, MiniMax `https://api.minimax.cn/v1`). check-models passes, and LarkCode does
not ask whether to trust the endpoint (it is the provider's own). 3. The baseUrl lines are gone (global endpoint).
4. Refused: `deepseek has one endpoint for everyone. --region china works with qwen, kimi, glm, minimax.` 5. After
the provider, it asks `Where is your ... account?` with Global (Enter) and Mainland China (showing the China endpoint);
picking 2 gives the same models as step 1. Picking DeepSeek or Anthropic asks no such question.

### CN-4 The desktop app

1. Open a folder that isn't set up yet. Pick Qwen, tick "My Qwen (Alibaba Cloud) account is on the mainland-China
   platform", and set up. Then open **Settings…**.
2. Under **Every role**, pick DeepSeek, then MiniMax, and look for a **Region** field each time. With MiniMax, pick
   **Mainland China** and click **Use for every role**.
3. Change the planner's provider to Kimi and look at its Base URL placeholder. Save, then **Test saved models**.
4. Open **API keys…**.

**Expected:** 1. The setup screen lists the five new providers; ticking the box is only offered for Qwen, Kimi, GLM
and MiniMax. Every role in Settings is `qwen` / `qwen3.8-max` with the Base URL
`https://dashscope.aliyuncs.com/compatible-mode/v1`. 2. No Region field for DeepSeek; one for MiniMax. Every role
becomes `MiniMax-M3` with Base URL `https://api.minimax.cn/v1`. 3. The placeholder reads
`optional (default https://api.moonshot.ai/v1)`. Saving asks no trust question; the test results show each model.
4. The list includes `DEEPSEEK_API_KEY`, `DASHSCOPE_API_KEY`, `MOONSHOT_API_KEY`, `ZAI_API_KEY` and
`MINIMAX_API_KEY`.

### CN-5 The CLI and app agree

1. After CN-4, run `larkcode config` in that project. 2. `larkcode config set models.all glm:glm-5.4
   models.all.baseUrl https://open.bigmodel.cn/api/paas/v4`, then reopen **Settings…** in the app.

**Expected:** 1. The CLI shows the MiniMax models and China base URL the app saved. 2. The app shows every role on
`glm` / `glm-5.4` with the BigModel base URL.

### CN-6 Alibaba Token Plan

1. With a Token Plan (Personal edition) key (`sk-sp-...`): `larkcode keys set alibaba-token-plan`.
2. In a new folder: `larkcode init --provider alibaba-token-plan`, then `larkcode check-models`.
3. `larkcode models alibaba-token-plan --model deepseek-v4-pro`, then `larkcode check-models`.
4. In the desktop app, open **API keys…** and **Settings…**.

**Expected:** 1. `Saved ALIBABA_TOKEN_PLAN_API_KEY in ...`. 2. Every role is `alibaba-token-plan:qwen3.8-max`;
check-models passes with no trust question. 3. Passes on DeepSeek through the plan. 4. API keys lists
`ALIBABA_TOKEN_PLAN_API_KEY`; the provider lists offer "Alibaba Token Plan", whose Base URL placeholder reads
`optional (default https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1)`. A pay-as-you-go
`DASHSCOPE_API_KEY` is never sent to the plan, and the plan key never to the `qwen` provider.

### CN-7 Long dialogs scroll

1. In the desktop app, make the window short (about 600 px tall) and open **API keys…**.
2. Scroll inside the dialog to the bottom. Do the same with **Settings…**.

**Expected:** each dialog stays inside the window and scrolls on its own; "Another variable", its Save button and
**Done** (or **Save** / **Cancel** in Settings) can all be reached. The page behind doesn't move.

### CN-8 Slow thinking models don't time out

1. Put the planner on a thinking model that writes long answers: `alibaba-token-plan:qwen3.8-max`, `kimi:kimi-k3.1-pro`
   or `deepseek:deepseek-v4-pro`.
2. In the desktop app (or `larkcode spec`), ask for a spec for something non-trivial, such as "a todo app with
   tags, due dates and a REST API".

**Expected:** the planner may take several minutes, but it finishes with a spec instead of "request timed out after
180s". If the provider really stops answering, the error says `no reply for 180s; the model stopped responding`.

### CN-9 Qwen chunks finish in reasonable time

1. Put every role on `alibaba-token-plan:qwen3.8-max` (or `qwen:qwen3.8-max`), write a spec and plan, then ask for
   the first few chunks.

**Expected:** each chunk arrives within a few minutes. None fails with "request took longer than 30 min". If one ever
does, the message says the model may be stuck repeating itself and suggests a lower `maxOutputTokens`.

### CN-10 DeepSeek's thinking stops at its limit

1. Put the planner and chunker on `alibaba-token-plan:deepseek-v4.1-flash-1214` and have a UI chunk written whose
   design review finds problems.
2. Look at the `model-call` lines in the project's `log.jsonl`.

**Expected:** no call spends minutes thinking and ends at the output limit (`outputTokens` 32768). A call that thinks
past about 10,000 tokens goes on to an edit or an answer, in the same step.

## Chat panel (CH)

The desktop app's chat replaces the old request form: it answers questions, does small changes in one chunk, and
offers (or, in Plan mode, starts) a full plan for bigger work. Set every role to a real model for these.

### CH-1 Asking a question

1. Open a set-up project with no task under way. In the chat (Code mode), send `What does this project do?`.

**Expected:** your message appears as a bubble on the right and a turn starts at once with a working indicator and
elapsed time. The reply explains the project, naming files in `code` style; the turn is labelled `Answered`, and
nothing changes in the panels or the project's files. `Thought process` and `N steps` are collapsed; clicking each
opens it (the reasoning shows the model's thinking where the model streams it, then the chat's own assessment).

### CH-2 A small change goes straight to a chunk

1. Send a small, concrete change, for example `Add a --verbose flag that prints each file's count`.
2. Approve it. In a project with a web page, send several small fixes at once, for example `Tighten the spacing under
   the hero, fix the broken logo image and make the footer links the same size`.

**Expected:** each turn is labelled `Quick change` and ends with one chunk that does everything asked for. The steps go
from reading the project straight to `Doing it in one chunk: ...`, then writing, checking and explaining it: no
clarifying questions, no HLD, no LLD, no design review (one short logic review). It takes about as long as writing any one chunk. The chunk
waits for your decision with the usual card above the chat box (Approve, Reject…, Re-explain, Back) and Changes in
front. The Plan tab's HLD holds only your request and what it takes, marked as a small change, and its LLD holds only
the one chunk, listing the files it really changed.

### CH-3 A big request gets an offer of a full plan

1. With no task under way, send something big in Code mode, for example `Add a web dashboard that shows the counts for
   a whole folder`.
2. Click `Draft a full plan`.
3. Send another big request, then click `Split into chunks by feature` instead. Finally, send a big request and ignore
   the offer by sending a different message.

**Expected:** step 1's turn is labelled `Your choice`, says why, and asks whether to draft a full plan, with the two
buttons. Step 2 shows a `Draft a full plan` line and starts the spec with the planner's questions in the chat; the old
offer now reads `You chose a full plan.` Step 3 shows no HLD or LLD to
review and delivers one chunk for each feature you asked for. An ignored offer reads `Offer
closed.` and its buttons are gone.

### CH-4 Code and Plan modes

1. Open the mode menu beside the chat box: Code, Plan and Explain are listed with a one-line description and a check
   on the current one. Choose **Plan**.
2. Press Shift+Tab in the chat box three times. Quit and reopen the app.
3. In Plan mode, send a small change.

**Expected:** the menu closes and the button reads `Plan`; the placeholder says LarkCode drafts a spec first. Shift+Tab
cycles Code, Plan, Explain each press, and the project's mode is remembered after a restart (it is saved in
`chat.json`). In Plan mode even a small change gets a full
spec for review (questions first), and your message bubble carries a small `Plan` tag.

### CH-5 Messages during a task

1. While a spec is under review, send `Use TypeScript instead`. Do the same while a plan or an updated plan is under
   review.
2. While a chunk is waiting for your decision, send `Why does this use reduce?` and then `Also add a web UI`.

**Expected:** under review the message is feedback (turn labelled `Feedback`) and the spec or plan is revised. While a
chunk waits, the question is answered; the new work is not started, and the reply says it can start once the current
task is finished. The chunk stays as it was.

### CH-6 Starting the next task after the last chunk

1. Approve the last chunk so the card above the chat box says `Done`. Send a small change.

**Expected:** a new quick change starts (CH-2) without `larkcode init --force`; the settings, the chat history and the
project's git history are kept, and the Plan panel shows only the new task's chunks. The finished task's request, HLD
(`spec.md`), LLD and plan are in `past-tasks/<date and time>/` in the project's state folder.

### CH-7 Button presses, errors and streaming in the chat

1. Click Approve, Reject…, Back and the other card buttons through a chunk.
2. Make a step fail (for example remove the API key and send a change).
3. On a thinking model (DeepSeek, Qwen, Kimi), send a change and open `Thinking…` while it runs.
4. Scroll up in a long chat while a turn is running.
5. In a project with a long chat (100 turns or more), type a few sentences quickly in the chat box.

**Expected:** each press shows as a small line on the right (for example `Approve chunk 001`) followed by what
happened. A failure shows once, in red in that turn (no second banner). The reasoning streams into the open section
as the model thinks. The chat keeps your scroll position while you read, and follows new content again once you
scroll back to the bottom. In a long chat, letters appear as you type them, with no delay.

### CH-8 Layout and look

1. Drag the line between the chat and the panels; focus it with Tab and use the arrow keys. Restart the app.
2. Check light and dark mode, and a window about 1100 px wide.

**Expected:** the chat resizes between about 320 and 760 px and keeps its width after a restart. Both themes use the
same warm neutrals with near-black (light) or near-white (dark) primary buttons and the yellow only for the current
chunk, progress and focus. Nothing overlaps or clips; long messages wrap.

### CH-9 Queueing messages while LarkCode works

1. Send a change that takes a while (for example a small change in Code mode). While the turn runs, type `Also add a
   README line about it` and press Enter, then type `What did you change?` and click the arrow button next to Stop.
2. While the first turn still runs, queue a third message, press Up in the empty chat box, change the text and press
   Enter again. Queue one more and remove it with its ×.
3. Let the first turn finish and watch the queue.
4. Queue a message behind a long step and click Stop. Then click `Resume`.
5. Queue a message behind a step that fails (for example, point the planner at a model whose key is missing) and see
   what happens; resume or remove it.

**Expected:** while busy the chat box says `Queue a message for when LarkCode is free…` and stays usable; Stop stays
available. `Queued messages (2)` appears above the chat box; clicking it lists them in order, and clicking again closes
the list. Each has an edit (pencil) and remove (×) button and a `Plan` / `Explain` tag when queued in that mode. Up or the
pencil takes the message back into the box and off the queue; × drops it. When a turn ends, the next queued message
starts at once as its own turn, one at a time, until the queue is empty. After Stop or a failure the queue reads
`Queued messages (1) · paused` and nothing is sent until you click `Resume`. A planner question during a queued
turn is still answered from the chat box (Enter answers, it does not queue). Opening another project drops the queue.

### CH-10 LarkCode asks when it can't tell the size

1. With no task under way, send a change whose size is hard to judge in Code mode, for example `Make all the pages use
   the same card style` in a site with many pages.
2. If it asks, click `Do it in one chunk`.
3. Undo it (Back), start a new task, send the same request, and answer in words: `just one chunk please`.

**Expected:** the turn is labelled `Your choice`, says what makes the size hard to tell, and offers `Do it in one chunk`
(first), `Split into chunks by feature` and `Draft a full plan`. Nothing is written until you choose. Steps 2 and 3
both go straight to one chunk, as in CH-2, and the offer then reads `You chose one chunk.` (LarkCode may judge the
request small or big outright; then try one nearer 200 changed lines.)

### CH-10b A small change stays small

1. With no task under way, in Code mode, ask for an image from another project on your computer: `Use the logo in the
   other-site repo for this site's header and browser icon`.
2. When the chunk is on show, say it is wrong: `That's the wrong logo, use the one with the yellow background`.
3. Say it in a way that starts over: `Scrap this and do it again with the white logo`.
4. Ask only for a file to be moved: `Move docs/logo.png to public/`.
5. Ask for a full plan for a feature of about 100 lines, and approve its HLD.

**Expected:** 1. LarkCode looks in the other project, asks to copy the image, then shows one chunk; the page shows that
image. 2 and 3. It copies the right image and shows the change again in one chunk. Neither writes an HLD or an LLD, and
3 says the old try is saved in a checkpoint. 4. It asks to run the move and reports it, with no chunk. 5. The LLD is
short, with about two chunks, and only diagrams that help.

### CH-10c A plan for an existing project covers only what changes

1. Open a project that already has an app with a few screens and services. Ask for a full plan for a feature that needs
   one new library and changes one screen, and read the HLD.
2. Approve it and read the LLD.
3. Plan work that changes no library, screen or component, such as faster loading of a list.
4. In an empty folder, plan a new app.

**Expected:** 1. The tech stack names the existing stack in one sentence, and its table has only the new library. The
background, requirements, risks and architecture diagram are about the feature, with existing parts only where it
connects to them and labels that mark what is new or changed. There is a mock of the screen that changes and of no
other. 2. The file structure lists only files the plan touches, and the diagrams show only new or changed flows. The
chunks still fit the project's stack. 3. The tech stack says that nothing is added, and there are no mocks; there may be
no diagram. 4. The HLD and the LLD describe the whole app, with the full tech stack table and the diagrams.

## Margin notes, the Code panel and explain mode (MN)

Explanations outlive the chunk: approved chunks' annotations and explain mode's answers are saved as margin notes and
shown in the Code panel until the code they explain changes. Explain mode is strictly read-only. Use a project with a
real model on every role and a plan of at least two chunks.

### MN-1 The Code panel

1. Open the **Code** tab (beside Changes). Browse a few files, including a folder, `README.md`, an image and `.env`
   if the project has one.
2. Switch between light and dark mode.
3. Open a source file of 1,500 lines or more, and scroll it at once.

**Expected:** a folder tree on the left (folders first, collapsible) and the chosen file on the right with line numbers
and syntax highlighting in both themes. An image says it is binary or too large to show. The state folder, `.env` files
and symbolic links are never listed. Before any chunk is approved the header says `0 margin notes`.

The long file opens within about a second and scrolls straight away; its colours may fill in a moment later.

### MN-2 A chunk's explanations stay after it is approved

1. Present a chunk and note its hover annotations in the Changes tab. Approve it.
2. Open the Code panel and pick the chunk's file. Hover a marked line, then click it.

**Expected:** the file and its folder show a yellow note count; the file opens by default if it is the first with
notes. The marked lines carry the same notes as in the Changes tab, captioned `From chunk 001`, and clicking pins
one. The notes are still there after a restart and after later chunks are approved.

### MN-3 Notes follow their code and vanish when it changes

1. In an editor, add three lines at the top of a file that has notes. Click **Refresh** in the Code panel.
2. Change one line inside a noted block. Refresh.
3. Delete a file that has notes. Refresh.

**Expected:** after step 1 every note is on the same code, three lines lower. After step 2 that block's note is gone;
notes on unchanged blocks stay. After step 3 the file is gone from the tree and its notes with it. The panel also
refreshes by itself after any chat action.

### MN-4 Explain mode answers and saves notes

1. Choose **Explain** in the mode menu. Send `Explain how the main function works`, then `Summarise the spec`.

**Expected:** the mode button turns blue and reads `Explain`, a `Read-only` badge sits beside it and the placeholder
asks about the spec, the plan or the code. Each turn is labelled `Explained`, your bubble has an `Explain` tag, and
the code question's reply ends with `Saved N margin notes on ...`. Those notes appear in the Code panel captioned `From explain mode`. The
spec question saves no notes. No file in the project changes (`git status` is as before).

### MN-5 Explain mode refuses every change

1. With a chunk waiting for your decision, switch to Explain mode. Look at the card above the chat box. Try the
   Session menu's Approve, Reject and Back shortcuts.
2. Ask in the chat: `Please rename the sum function to add`.
3. In a terminal in the project: `larkcode status`, `larkcode approve`, `larkcode next`.
4. Switch back to Code mode and approve the chunk.

**Expected:** the card says explain mode is read-only and all its buttons are disabled. The shortcuts show `Explain
mode is read-only, so LarkCode won't do that...` and change nothing. The chat explains what the rename would involve
and says to switch to Code or Plan, without changing anything. `larkcode status` shows `Chat mode: explain`; `approve`
and `next` fail with the read-only message. After switching back, approving works as usual.

### MN-6 Explain mode from the command line and Claude Code

1. Run `larkcode chat-mode`, `larkcode chat-mode explain`, then `larkcode chat-mode agent`.
2. In Claude Code with the plugin, run `/lc-explain`. Ask Claude to edit a file, and to run `rm` on one, then
   `/lc-explain off`.

**Expected:** `chat-mode` prints the current mode with a description; switching prints the new one, and the desktop
app shows it after its next refresh. `agent` fails with `chat-mode takes code, plan, explain`. In Claude Code, the
edit and the shell command are both denied with the read-only reason; `/lc-explain off` works (it is allowed through)
and edits are checked as usual again.

### MN-7 Layouts saved before the Code panel

1. Open a project whose `config.json` has a custom layout saved before this version (or import an older
   layout file).

**Expected:** the layout loads, with the Code panel added as a tab beside Changes, and no layout warning.

## Suggested answers to the planner's questions (SQ)

The planner's clarifying questions come with up to four suggested answers to pick from, like Claude Code's questions.
Use a project with a real planner model and a vague request such as `a todo app`, in Plan mode (or `larkcode spec`).

### SQ-1 Picking a suggestion in the app

1. In Plan mode, send `a todo app`. Wait for the yellow `The planner has a question` card.
2. Click the second option.

**Expected:** the card shows the question, then numbered options (`1`, `2`, ... up to 4, most likely first), a dashed
`Other (type your own)` row, the hint `Pick one, or type 1–N or your own answer below.` and a `Let the planner decide`
button, in both light and dark mode. Each option is a single, short answer. Clicking sends it at once: the card
moves on to the next question (or the spec), and the turn's steps show the chosen option's text as your answer.

### SQ-1b Your answers stay in the design

1. Answer a question with something exact, such as `at most 12 items, and never sort them`.
2. Send feedback on the HLD, then approve it and read the LLD's chunks.

**Expected:** under **What you asked for since**, the HLD quotes the answer and then the feedback. A question you left to
the planner isn't listed. The LLD's items follow the answer exactly.

### SQ-2 Other, a typed number, and letting the planner decide

1. Start another request. On the first question click `Other (type your own)`, type an answer and press Enter.
2. On the next question type just `1` in the chat box and press Enter.
3. On the next, click `Let the planner decide`.

**Expected:** `Other` puts the cursor in the chat box (labelled as your answer). Your own words are sent as typed. A
bare `1` is recorded as option 1's text, not as "1". Letting the planner decide records `(no answer)`, and the spec
lists that point under Assumptions. A question with no sensible suggestions (such as a project name) shows the old
hint `Answer below, or leave it blank and the planner decides.` with no options.

### SQ-3 Suggestions on the command line

1. In a terminal, `larkcode spec "a todo app"`. Answer one question with a number, one with your own words, and one
   by pressing Enter.

**Expected:** each question is printed with its suggestions as `  1. ...` lines and
`(Type 1-N to pick, or type your own answer. Press Enter to let the planner decide.)`. The number picks that
suggestion (check `spec.md`'s decisions and assumptions reflect it), your own words are used as typed, and Enter
leaves it to the planner.

## Markdown rendering and opening the ready tab (MD)

### MD-1 The spec renders as Markdown

1. Ask for a full plan (Plan mode, for example `a live debate site`) and wait for the spec.

**Expected:** the Spec panel shows the spec formatted, never raw Markdown: the title as a large heading, the request as
a shaded quote with a bold `Request` label, `Goal` / `Design` / ... as section headings with a rule under them,
bulleted and numbered lists (nested items indented), `code` in monospace, **bold** and _italic_ text, and `_None._`
in italics. The request isn't shown a second time above the spec. Links show their text underlined with the address
as a tooltip, and clicking one does nothing. Check light and dark mode. The chunk's Description, the
quiz's re-explanation and the manual tests note render Markdown the same way.

### MD-2 The panel for whatever is ready comes to the front

1. Use the `Minimal` layout (Layout menu) so the middle panels share one group of tabs.
2. Send a request in Plan mode, then click the `Code` tab while the spec is being written.
3. When the spec is ready, click `Code` again and ask for a change to the spec in the chat.
4. Approve the spec; while the plan is being written, click `Code`.
5. Approve the plan; while the first chunk is being written, click `Code`.
6. With quiz mode or manual tests on, start the quiz / the manual tests. Edit a file by hand and approve to get a review.

**Expected:** nothing switches while LarkCode is still working, so the tab you clicked stays open. The `Spec` tab
opens when the spec is ready, and again when the revised spec is ready. Plan comes to the front when the plan is
ready, `Changes` comes to the front when each chunk is ready, `Quiz` comes to the front when the questions are
ready and on `Manual tests` when the tests are written, and `Review` comes to the front when your edits are being
reviewed. Asking a question in the chat that changes nothing leaves your tab
alone. If you closed the panel that's needed, it reopens in the focused group.

### MD-3 Every explanation renders as Markdown

1. In Explain mode, ask `explain .npmrc line by line, with a table of each setting and a short code example` (any
   file works). Then open the `Code` panel on that file and hover or click a line with a margin note.
2. In Plan mode, ask for something the planner has to ask about, and look at its question and suggested answers.
   Open `Thought process` on a finished turn.
3. Go through a full chunk: the Plan panel, the chunk's Description (title, notes, Why), `Changes` hover notes,
   the quiz (questions, choices, feedback after grading), the manual tests, and a review of a hand edit.

**Expected:** nowhere shows raw Markdown. `code` is monospace in a grey box, **bold** is bold, _italic_ is italic,
lists are bulleted or numbered, fenced code is a grey block, and a `| a | b |` table is a bordered table with a
shaded header. Stars in maths (`2 * 3 * 4`), underscores in names (`my_var_name`) and anything inside backticks stay
exactly as written. HTML in a reply (`<b>`, `<img>`) shows as text, and links show their text with the address as a
tooltip but do nothing when clicked.

## Settings dialog buttons (SB)

### SB-1 Cancel and Save are always in view

1. Open a set-up project and open Settings (`Settings…` in the header, or CmdOrCtrl+,). Make the window small.
2. Scroll the dialog from top to bottom.

**Expected:** `Cancel` and `Save` stay pinned at the bottom right of the dialog the whole time, above a thin rule, with
the form scrolling behind them. Both work: Cancel closes without saving, Save saves and closes.

### SB-2 Settings can be closed while LarkCode is working

1. Start something slow, such as `Write the plan` or a chat message, and open Settings while it runs.
2. Change a field, then try `Save`, `Cancel` and Escape.

**Expected:** a note next to the buttons says LarkCode is still working (naming the step), and that you can save now but
that step keeps the settings it started with. `Save` saves and closes the dialog, `Cancel` and Escape close it without
saving, and the running step carries on each time. After the step finishes, the saved settings are still there and the
next step uses them.

### SB-3 A save that can't go through says why

1. Open Settings, open **More options** on the planner, type `MY-KEY` as its API key variable, fold it up again, scroll
   to the bottom and Save.

**Expected:** nothing is saved. The dialog scrolls to the field, unfolded and outlined, and the reason is in red next to
the buttons.

### SB-4 Clicking outside closes a dialog with no edits

1. Open Settings and click the dimmed page around it. Open it again, change a model name, and click outside.
2. Select text in a field by dragging, and let go of the mouse outside the dialog.
3. Do step 1 with **API keys…** (type part of a key) and **GitHub…** (type part of a token).
4. In **API keys…**, choose **Continue with ChatGPT**, then click outside while the browser waits for you.

**Expected:** 1. The first click closes it; after an edit it stays open with the edit. Putting the old name back lets a
click outside close it again. 2. It stays open. 3. The same: untouched dialogs close, ones with something typed stay.
4. It stays open and the sign-in carries on.

## Git repository and .gitignore on setup (GI)

### GI-1 A plain folder gets a repository and ignore rules

1. Make an empty folder that is not inside any git repository, add `.env` (`KEY=secret`), `.env.local`,
   `.env.example` and a `node_modules/x.js`.
2. Run `larkcode init --provider ollama` there (or open it in the app and set it up).

**Expected:** the output (or the app's notices) says it initialized a git repository and created `.gitignore` ignoring
`.env, .env.*, .envrc, node_modules/, .DS_Store, !.env.example`. `git status --short` shows only
`.gitignore` and `.env.example`; `.env`, `.env.local` and `node_modules/` don't appear.

### GI-2 An existing .gitignore is only appended to

1. In a repository whose `.gitignore` already has your own lines, including `.env*`, run
   `larkcode init`.
2. Run `larkcode init --force` again.

**Expected:** every original line is still there, unchanged and in order. Below them, after a blank line, a
`# Added by LarkCode...` comment and only the missing rules (`node_modules/`, `.DS_Store`). The second run says nothing
about `.gitignore` and leaves the file byte-for-byte the same. A `.gitignore` with Windows (CRLF) line endings keeps
them.

### GI-3 Checkpoints still hold LarkCode's state

1. After GI-1, run `git ls-tree -r --name-only refs/larkcode/checkpoints/init`.

**Expected:** `config.json`, `spec.md` and the other state files are listed (checkpoints keep them on
purpose); `.env`, `.env.local` and `node_modules/x.js` are not.

### GI-4 An older project catches up at its next task

1. In a project set up before this change (no LarkCode lines in `.gitignore`), finish a task so the session reaches
   DONE, then send the app your next request (on the command line, `larkcode init --force` starts over and does the
   same).

**Expected:** the LarkCode rules are added to `.gitignore` as the new task starts, and the new task's first chunk
doesn't treat `.gitignore` as one of your edits. Mid-task, opening the project changes nothing.

## Resuming an interrupted step (RS)

Use a slow model (or a big request) so there is time to close the app mid-step.

### RS-1 Closing mid-step asks first

1. Start something slow, such as `Write the plan` or a Plan-mode message.
2. Close the window (or quit with CmdOrCtrl+Q) while it runs. Choose `Keep Working`.
3. Close again and choose `Close Anyway`.

**Expected:** the question names the running step and says finished work is saved. `Keep Working` leaves the window
open and the step running (a quit is cancelled too). `Close Anyway` closes within a few seconds. Closing when nothing
runs asks nothing.

### RS-2 Resume an interrupted plan

1. Approve a spec and press `Write the plan`. Wait until the progress shows the answer key's checks have run (or a
   second attempt has started), then close the app with `Close Anyway`.
2. Reopen LarkCode and open the project from Recent projects.

**Expected:** the card reads `Resume: Write the plan` with a line saying how many finished steps were saved, and a
`Start over` button. Pressing Resume skips straight past the replies and checks it already had (the steps go by in
seconds) and asks the model only for what was left. The plan ends the same as an uninterrupted run, and the resume line
is gone afterwards. Pressing `Start over` instead writes the plan from its beginning at once, with nothing more to press.

### RS-3 Resume an interrupted Plan-mode message

1. In Plan mode, send a request, answer the planner's questions, then close the app while the spec is being written.
2. Reopen the project.

**Expected:** the chat shows the turn as Cancelled, and a `Pick up where you left off` card quotes the message, with
`Resume` and `Discard`. Resume writes the spec without asking the questions again (the earlier answers appear in the
turn's steps). Discard removes the card, and sending the message again then asks the questions afresh.

### RS-4 Saved work doesn't leak into other steps

1. Interrupt `Write the plan` as in RS-2, then ask a question in the chat (Code mode) and let it answer.
2. Change the planner model in Settings, then press `Resume: Write the plan`.

**Expected:** after the question the resume line is still there. With the new model the whole plan is written afresh
(nothing is reused from the other model). The Cancel button in the chat still cancels as before, and a cancelled step
is resumable the same way.

### RS-5 A chunk survives a usage limit

1. On a ChatGPT plan with a low limit for LarkCode (or with the network turned off once `Explaining it` shows), approve
   a chunk so that the next one is written and then fails.
2. Raise the limit (or turn the network on) and run `larkcode next`, or press the card's `Resume` in the app.
3. Do the same, but press Ctrl-C in the terminal while the chunk is being written.

**Expected:** 1. The error says what is wrong and that the approval is saved. 2. The steps that had finished, tests
included, go by in seconds, and only what was left is asked of the model. 3. `larkcode next` goes on the same way.

### RS-6 A review whose fixes can't be finished says what is open

1. On a ChatGPT plan with a low limit for LarkCode, approve chunks until the limit is reached while the chunker fixes
   what a review found (or turn the network off once the steps say the chunker is fixing it).
2. Do the same with the output piped: `larkcode next > out.txt`.

**Expected:** 1. The chunk is shown as it was before the fixes, with a note that gives the real reason (not that the
checks failed) and lists what the review found. 2. The same note is on the terminal, and `out.txt` doesn't have it.

## Best-effort chunk sizes (CB)

The line budget is something the chunker aims for, not a reason to retry or fail: the first attempt that builds is
kept. To make it easy to miss, set a tiny budget first (Settings, or `larkcode config` / `config.json`:
`"budget": { "targetMin": 1, "targetMax": 5, "boilerplateMax": 10 }`) and ask for a feature of a few files.

### CB-1 An oversized plan arrives on the first attempt (desktop)

1. Approve a spec and press `Write the plan`.

**Expected:** the steps show `Planning the chunks...` once (no `Re-planning the chunks (attempt 2)`), then the build
checks, and the step ends at plan review. Nothing mentions the line budget: no warning in the steps or reply, and no
badge or budget text in the Plan panel (each chunk just reads `N lines · files`).

### CB-2 The same from the command line

1. In a project at the answer key or plan step, run `larkcode plan`.

**Expected:** one `Planning the chunks...` line, no warning about the line budget, and no budget tags in the plan
listing. The exit code is 0.

### CB-3 A build that keeps failing doesn't stop the plan

1. Set a build command that always fails (`"checks": { "build": ["node", "-e", "process.exit(1)"] }`) and run
   `Write the plan` / `larkcode plan`.

**Expected:** the answer key is tried three times, then a warning says it still failed its checks and planning goes
on. The plan is tried three times, then kept with a warning like `After "<chunk title>" the project still didn't build
(...). The plan is written anyway`. The step ends at plan review (CLI: exit code 0, last line says which chunk failed
its build check). No attempt line lists `over its budget` chunks.

### CB-4 Re-plans, rewrites and alternatives

1. With the tiny budget, reject a chunk (so an alternative is written) and, separately, change direction in a chunk so
   LarkCode re-plans.

**Expected:** neither step retries or fails over size alone (one attempt in the steps), and nothing mentions the line
budget.

### CB-5 Plan builds install dependencies first

1. In a pnpm (or npm) project with a `setup` check such as `pnpm install`, get to the answer key, then press
   `Cancel` during `Planning the chunks...` (or let planning fail) so the answer key is kept.
2. Press `Write the plan` again. Use a request where a later chunk adds a new package or dependency (for example a
   `server/package.json` using `prisma`).

**Expected:** no build step fails with `command not found` or `node_modules missing, did you mean to install?`. The
setup command runs before the first stage's build and again after the chunk that changes a `package.json` or lock file.

### CB-6 A check that can't run isn't retried

1. Set a build command for a program that isn't installed (`"checks": { "build": ["no-such-tool"] }`), then run
   `Write the plan` / `larkcode plan`.

**Expected:** one answer key attempt and one plan attempt (no "attempt 2"), each followed by a warning that LarkCode
couldn't run the check, that it looks like the environment rather than the code, and to check the "checks" commands in
Settings. The plan is written and reaches plan review.

## Chunks named by their purpose (CN)

The chunker gives every chunk a title that says what it accomplishes for the feature (a short phrase starting with a
verb, such as "Let the AI judge score each round"), and LarkCode calls chunks by that title instead of "chunk 001".

### CN-1 Titles say what each chunk is for

1. Start a new task with a real model (for example "add an AI judge that scores each debate round") and get to plan
   review, in the app and with `larkcode plan`.

**Expected:** every chunk's title is a short purpose phrase that starts with a verb ("Score each round with the AI
judge"), not a file, module or class name ("AI judge service", "judge.ts"), and no two titles are the same. The Plan
panel shows each chunk as its title, with no `001`/`002` in front; `larkcode plan` lists them as `1. <title>`,
`2. <title>`.

### CN-2 Messages use the title, not the number

1. Approve the plan, then approve, go back, reject and (with gated manual tests or quizzes on) verify and quiz a chunk.
2. Edit a chunk's file so the review flags it as early work for a later chunk, and change direction so LarkCode
   re-plans.

**Expected:** the decision card shows `1 of N` plus the chunk's title; the Explanation panel heading, the quiz and manual
test headings, the review panel, the re-plan proposal, progress lines ("Preparing "<title>"...", "Building after
"<title>"..."), chat notices ("Approved **<title>**.", "Rejected **<title>** ..."), the Approve button's chat label,
Code panel note captions (`From "<title>"`) and the CLI's output all name the chunk by its title. Nothing says
"chunk 001" (or any other chunk number). A decision made during a chunk is logged in the spec as
`Changed during "<title>"`.

## Multiple-choice quizzes (MQ)

Every quiz question is multiple choice. The quizmaster writes each question with its right answer, a reason for every
choice and an explanation, so grading happens on your machine with no model call. Use a learn-mode project (quizzes
gated) with a real `quizmaster` model.

### MQ-1 Only multiple choice, with code where it helps

1. Reach a chunk's quiz and run `larkcode quiz` (or `Take the quiz` in the app).

**Expected:** every question has lettered choices; none asks you to type an answer. Questions about code (what
something prints, which line holds a bug, what a line does, what would break) show the code as a numbered snippet.
No question uses "all of the above" or "both A and B".

### MQ-2 Grading makes no model call

1. Answer the round, one wrong, with the network off (or the quizmaster's server stopped) after the questions appear.

**Expected:** the answers are graded at once (no `Grading your answers...` step in the CLI or the app's steps), and
the wrong one's feedback starts with why the choice you picked is wrong, then `The answer is X.` and the explanation.
With the network back, `New questions` / `larkcode quiz` writes round 2 as usual.

### MQ-3 The right answer isn't always A

1. Take three or four rounds across chunks and note which letter was right each time.

**Expected:** the right letters are spread across A to D, not always the first. In `chunks/NNN/quiz.json`
each question's `correct` points at the right choice in the shuffled order shown.

### MQ-4 A quiz from an older version

1. In a project with a quiz waiting from before this change (with free-text questions in
   `chunks/NNN/quiz.json`), open it in the app or run `larkcode quiz`.

**Expected:** no error. The old quiz is set aside: the Quiz panel offers `Take the quiz` (CLI: `Writing the quiz...`)
and the new round is all multiple choice, saved over the old file.

## Writing guidelines and design diagrams (WD)

Every prompt whose output a person reads now carries writing principles distilled from the MIT Mayfield Handbook of
Technical & Scientific Writing (`packages/core/src/writing-guide.ts`). A full spec's Design section holds an
architecture diagram and UML diagrams of the user flows, as numbered Mermaid figures, and the app draws them.

### WD-1 A full spec has an architecture diagram and flow diagrams

1. In a project with a real model, switch the chat to Plan mode and ask for a feature with a user flow (for example
   `Add a login form that checks the password and shows an error on failure`). Answer the planner's questions.
2. Open the Spec panel (or `spec.md` after `larkcode spec "..."`).

**Expected:** under `## Design`, after the text, `### Figure 1: ...` is an architecture diagram (top to bottom) and at
least one later figure is a sequence, activity or state diagram of the user flow, with the user as a participant or
start. Each figure has an italic kind label and a caption under it, and the design text refers to the figures by
number. In `spec.md` each diagram is a fenced `mermaid` code block.

### WD-2 The app draws the diagrams, in light and dark

1. With the spec from WD-1 open in the Spec panel, switch the operating system between light and dark mode.

**Expected:** each figure is drawn as a diagram (not shown as code), in colours that suit the current mode, and redrawn
when the mode changes. A diagram wider than the panel scrolls sideways rather than shrinking its text. `Diagram source`
under each one opens its Mermaid source.

### WD-3 A diagram Mermaid can't draw falls back to its source

1. At spec review, edit `spec.md` and break one diagram (for example end a line with `a -->`). Reopen the
   project or ask for a small spec change so the panel reloads.

**Expected:** that figure says `This diagram couldn't be drawn, so its source is shown. Parse error on line N.` with
the source below it; the other figures still draw and nothing else in the panel breaks.
Scroll to the very bottom of the window, below the chat and the panels: there is no Mermaid error picture (a bomb
with `Syntax error in text`), however many diagrams failed.

### WD-4 Quick changes don't need diagrams

1. In Code mode, ask for a small change (`Add a --verbose flag`).

**Expected:** the change goes straight to chunks as before, with no extra planner call for missing diagrams.

### WD-5 Writing reads plainly

1. Go through one feature end to end in learn mode: spec, plan, chunk explanations, a quiz, a chat answer and an
   Explain mode answer.

**Expected:** the text leads with the main point, uses short active sentences and the project's own names, defines
technical terms on first use, and has no filler ("it should be noted", "leverage", "robust", "various"). Chunk titles
name their purpose; quiz options are parallel and similar in length.

### WD-6 Claude Code gets the same advice

1. In a LarkCode project, run `larkcode init --agent-notes` (or start Claude Code with the plugin installed).

**Expected:** the LarkCode section in `AGENTS.md` (and the plugin's session-start context) includes the bullet `When
you explain the spec, the plan or the code, write the way LarkCode does: ...`.

## Terminal panel (TM)

Open a set-up project in the desktop app.

### TM-1 Open, use and hide the terminal

1. Press `Terminal` in the header.
2. Run `pwd`, `ls`, then something with colour, such as `git log --oneline --color | head` or `ls -G` (macOS).
3. Press the × in the terminal's toolbar, then press Ctrl+\` twice.

**Expected:** the panel opens under the chat and panels with your shell's name (zsh, bash, powershell.exe) in the
toolbar, the cursor in it, and the prompt in the project folder; colours show in both light and dark mode. × hides it
and the header button goes unpressed; Ctrl+\` shows it again with the earlier output and the same shell (a variable
you set with `export X=1` is still there), and Ctrl+\` hides it again. Ctrl+\` never types a character into the shell.

### TM-2 A login shell with your PATH (macOS)

1. Quit the app and start it from the Finder or the Dock (not from a terminal).
2. Open the terminal and run `which node git` and `echo $PATH`.

**Expected:** the same PATH as Terminal.app (Homebrew, nvm and so on are found); accented text (`echo café`) prints
correctly.

### TM-3 Interactive programs and resizing

1. Run `vim` (or `nano`, or `top`), then quit it.
2. Drag the terminal's top edge up and down, and resize the window.
3. Run `tput cols; tput lines` after each change.

**Expected:** full-screen programs draw and redraw correctly; Ctrl+C stops a running command (`sleep 30`); the size
`tput` reports follows the panel. The height is remembered after reopening the app.

### TM-4 Copy and paste

1. Select some output with the mouse and copy it: Cmd+C on macOS; Ctrl+C or Ctrl+Shift+C on Windows and Linux.
2. Paste it with Cmd+V (macOS) or Ctrl+V / Ctrl+Shift+V (Windows and Linux).
3. With nothing selected, run `sleep 30` and press Ctrl+C.

**Expected:** the selection is copied and pastes into the shell as typed. Ctrl+C with nothing selected interrupts the
command on every OS.

### TM-5 Exit, kill and restart

1. Run `exit`.
2. Press Enter.
3. Run `sleep 100`, then press the bin button.
4. Press the restart button.

**Expected:** after `exit` the screen says `Shell exited with code 0. Press Enter to start a new one.` and the toolbar
says `Exited (0)`; Enter starts a new shell. The bin ends the shell and `sleep` (`Ended`). Restart clears the screen
and starts a new shell without an "ended" line.

### TM-6 The shell ends with the project

1. With the terminal open, run `sleep 1000 &` and note its PID (`echo $!`).
2. Open another project in the same window (File > Open Project…), then open the terminal there.
3. In a system terminal, run `ps -p <PID>`.
4. Close the window.

**Expected:** the new project's terminal starts in the new folder with an empty screen; the old shell and its `sleep`
are gone. Closing the window ends the shell too. A project you never opened the terminal in starts no shell.

### TM-7 Edits from the terminal are reviewed

1. While a chunk waits for approval, run `echo "// note" >> <a file in the chunk>` in the terminal.
2. Press Approve.

**Expected:** LarkCode treats it as your own edit and reviews it, as it does for an edit made in an editor.

### TM-8 Packaged app

1. Install a packaged build (`pnpm dist`), open a project and open the terminal.

**Expected:** the terminal works as in TM-1. On macOS the first shell starts without `posix_spawnp failed`.

### TM-9 Several terminals in tabs

1. Open the terminal, run `export X=one`, then press **+** in its toolbar.
2. In the second tab run `echo $X`, then `sleep 100`.
3. Click tab 1 and run `echo $X`. Press Ctrl+Shift+\` (View > New Terminal).
4. With a tab focused, press ArrowLeft, ArrowRight, Home and End.
5. Press **+** until it greys out.

**Expected:** 1. A second tab, `2 zsh` (or your shell), opens selected with a fresh prompt in the project folder; tab 1
is still listed. 2. `echo $X` prints an empty line: each tab has its own shell. 3. Tab 1 shows its earlier output and
prints `one`, while tab 2's `sleep` keeps running; the shortcut opens tab 3 with the cursor in it and never types a
character into a shell. 4. The selection moves between tabs (wrapping at the ends) and the screen follows. 5. It stops
at 8 tabs; its tooltip says 8 is the most a window runs.

### TM-10 Close a tab, kill and restart in a tab

1. With three tabs open, run `sleep 1000 &` and `echo $!` in tab 2, then press the × on tab 2.
2. In a system terminal, run `ps -p <PID>`.
3. Select the last tab and press the bin button, then the restart button.
4. Close every tab with its ×, then press `Terminal` in the header.

**Expected:** 1. Tab 2 disappears, the tabs renumber (1, 2), and the tab after the closed one is selected (or the one
before, for the last). 2. The `sleep` is gone. 3. The bin and restart act on the selected tab only; the other tabs'
shells keep running. 4. Closing the last tab hides the panel and unpresses the header button; opening it again starts
one new tab.

### TM-11 Tabs survive hiding and reloading

1. Open two tabs and run `top` (or `vim`) in one and `ls` in the other.
2. Hide the panel with Ctrl+\` and show it again.
3. Reload the window (View > Reload) and open the terminal again.
4. Resize the window, then switch tabs and run `tput cols` in each.

**Expected:** 2. Both tabs come back as they were. 3. After the reload the same two tabs come back, in order, with
their earlier output, and typing still reaches each shell; nothing is shown twice. 4. Each tab reports the panel's
width once it is selected.

### TM-12 Another project ends every tab

1. Open three tabs, then open another project in the same window and open its terminal.

**Expected:** the new project's terminal has one tab in the new folder; the old project's three shells are gone
(check with `ps`).

### TM-13 The terminal never scrolls the window

1. Open the terminal and run a command with plenty of output (`seq 200`), then drag the panel's top edge down to its
   smallest height.
2. Scroll with the trackpad or wheel over the terminal, the chat and the panels, all the way down and back.
3. Drag the panel tall, then make the window shorter than the panel. Try light and dark themes.

**Expected:** 1. The last rows sit at the bottom of the panel; there is no black bar under them and no empty strip
below the panel. 2. Only the terminal's own scrollback moves; the header and the window never shift. 3. The panel
shrinks with the window (down to its smallest height) and nothing in the window scrolls.

### TM-14 The chat box stays in view with the terminal open

1. Open a project with a chunk waiting for your decision and show the terminal. Make the window short, or drag the
   terminal's top edge up.
2. While LarkCode works, attach an image, type a message and press Enter to queue it. Queue two more.
3. Type several lines in the chat box, then drag the terminal's top edge as high as it goes.

**Expected:** the whole chat box, with its buttons, is always in view above the terminal. The queue, and with
its list open the newest message, is scrolled into view as you queue. The decision card and the queue scroll when they don't fit, and a few lines of the
conversation stay above them.

### TM-15 The conversation stays readable with a decision and queued messages waiting

1. With a chunk waiting for your decision, ask something in the chat and, while LarkCode works, queue a long message with
   an image, then two more.
2. Click `Queued messages (3)`, then a message in the list. Click both again.
3. Let LarkCode finish. Scroll up in the conversation, and queue another message during the next turn.

**Expected:** 1. The decision card is one line while LarkCode works, the queue is one line with the number of
messages, and most of the chat shows the conversation, still scrolled to its end. 2. The list has one line for each message, with
its file's name; the message opens to all of it with its image. Both close again. 3. The card has its buttons again once the turn and the queue are done. The conversation stays
where you scrolled it. The card and the queue together never take more than about half of the chat.

## Runnable from the start (RF)

The chunker delivers the files the user runs (a server, a CLI, anything a package.json script names) in the first
chunks they can build in, and manual tests never ask the user to run a file that isn't there yet.

### RF-1 The server comes before routes and providers

1. In a project whose package.json has `"dev": "tsx watch src/server.ts"` but no `src/server.ts` (a boilerplate
   starter), ask for a feature with routes and an outside service, for example "add sign-up and login routes, with
   sessions stored in Postgres". Get to plan review in the app and with `larkcode plan`.

**Expected:** one of the first chunks creates `src/server.ts` as a minimal server that starts (it listens and answers
something simple such as a health check). Routes, adapters and providers come after it, and each chunk that adds one
also wires it into the server. No plan leaves `src/server.ts` for the last chunks.

### RF-2 Manual tests only run what exists

1. Deliver the plan from RF-1 with manual tests on. On each chunk before the server exists, open the Manual tests
   panel (or `larkcode verify`).
2. Once the server chunk is approved, do the same on the next route chunk.

**Expected:** 1. No test says to run `pnpm dev`, `npm run dev` or `src/server.ts`. Tests use the chunk's own tests, a
REPL or a small script instead, or there are none and the note says which chunk makes the app runnable (by its
title). 2. Now tests may start the server and call the route.

### RF-3 Re-plans keep the entry point early

1. During RF-1, reject a route chunk with an alternative, then approve a chunk that changes direction so a re-plan
   runs.

**Expected:** the alternative still wires its route into the server, and the re-plan keeps the server ahead of the
chunks that need it.

## Chunks like a programmer writes them (HP)

The chunker builds a feature forwards by functionality, the way a person writes it by hand: a file is set up with
stubs and then filled in one group of functions at a time, constants, config and build commands arrive when first
needed, unit tests ship with the function they test (and don't count against the line budget), and every chunk is
smoke-tested. Changes marks unit tests and links them to the code they check, and file tabs are tinted by
what the file is for.

### HP-1 One file, several chunks, by functionality

1. In a project like debate-dot-net, ask for a feature that needs one large module, for example "add a debate engine
   that manages connections, debaters and spectators". Get to plan review.

**Expected:** the engine file is not delivered whole in one chunk. Its first chunk sets up the file: imports, the
class, its interfaces and types, and stub functions. Later chunks fill in one group each (connection handling, then
the debater functions, then the spectator functions). Titles say what each chunk does for the feature.

### HP-2 Nothing arrives before it is needed

1. Deliver the plan from HP-1, reading each chunk.

**Expected:** a constant, type, helper or config value first appears in the chunk whose code uses it; a shared
constants or config file grows chunk by chunk rather than arriving complete up front. package.json scripts (or
Gradle tasks, Makefile targets) and new dependencies arrive in the chunk where the code they run or build is ready.
Every interface arrives in the same chunk as a class that implements it, even if that class's bodies are stubs.

### HP-3 Unit tests ship with their function and don't count

1. In HP-1's plan, find a chunk that adds a function with behaviour worth testing.
2. With the test command set in Settings (checks), watch the plan being checked.

**Expected:** 1. The chunk also adds that function's unit tests (a test file that grows chunk by chunk), never a later
chunk. A chunk with a lot of test code isn't flagged or split because of its tests. 2. Progress shows each chunk being
checked; once the project has a test file, every chunk also runs the tests, and a plan whose tests fail at a chunk is retried with
"After chunk NNN the tests fail" in the feedback.

### HP-4 Unit tests are marked and linked in the Changes tab

1. Open a chunk that adds code and its unit tests in the app.
2. Click the test file's tab, then hover a test.
3. Click "Go to …" in the note, then "Go to the test".

**Expected:** 1. The test file's tab carries a small "unit tests" tag. 2. The note is headed "Unit test" and says
which function it checks and where. 3. The tab switches to the tested code with its lines pinned ("Tested", "Checked
by …"), and the second link goes back to the test.

### HP-5 Code reads like a careful programmer wrote it

1. Read several chunks of HP-1's plan.

**Expected:** every function, method, class and interface has a doc comment in the language's format (TSDoc/JSDoc,
Javadoc, docstrings); there are no comments that restate the code and no TODOs. No logic or magic value is
duplicated; existing code is refactored rather than copied. Patterns such as a factory or a single shared client
appear only where they help. "Watch out" notes describe limits of the code, never "a production version should …"
suggestions, because the code already does the better thing.

### HP-6 File tabs are tinted by kind

1. Open a chunk that changes code, a test and a config file (package.json, a .yml, an image) in light and dark mode.
2. Open the Code panel and browse the same files.

**Expected:** each tab has a small dot and a faint wash: yellow for code, blue for tests, green for config, build
files, resources, assets and docs. The selected tab's underline takes the file's colour. Hovering a tab names the
kind. In the Code panel, file icons and the open file's path carry the same colours. The tints are quiet in both
themes and never hide the text.

## Moving freely between phases (FS)

Set up a project with a plan of at least four chunks and approve the first three, so the fourth is on show. Each case
starts there unless it says otherwise.

### FS-1 "Start over from the plan" in the chat really starts over

1. In Code mode, type "scrap all of this and start again from the plan".

**Expected:** the turn is tagged "Moved the session". The chunks' files are gone from the project, the decision card
says "Review the plan" with an Approve plan button (never a chunk's approval), and every chunk in the Plan panel is
pending. The reply names the `refs/larkcode/checkpoints/before-restart` checkpoint. Approving the plan shows chunk 1
again, freshly written.

### FS-2 Start over with changes

1. Type "start over from the plan, but use bigger chunks".

**Expected:** as FS-1, then LarkCode rewrites the plan from that note and it waits at the plan's review with the new
plan. Type "start over from the spec and add dark mode": it waits at the spec's review with the spec revised.

### FS-3 Continue from a chunk in the middle

1. Type "go back to chunk 2 and continue from there".
2. Repeat from DONE (approve every chunk first) with "reopen chunk 3".

**Expected:** chunks after it are taken out of your files and the named chunk waits for your decision with its code
in place. The Plan panel shows "Continue from here" on earlier shown chunks; clicking one does the same.

### FS-4 The Start fresh menu

1. On the decision card click "Start fresh…", then "From the HLD", then "Never mind".
2. Click "Start fresh…" → "New task" → "Start fresh".

**Expected:** 1. Nothing changes. 2. The project's delivered chunks are gone, the spec is blank and the chat says to
describe what to build. The menu never offers where you already are (no "From the plan" at the plan's review) and
isn't shown before there is a task.

### FS-5 Approve, reject and back by asking

1. With a chunk on show, type "looks good, approve it". 2. Type "reject this one, it's too clever". 3. Type "go back
   one".

**Expected:** each does the real action (as the buttons would) and the decision card follows. A question such as
"why does this use a Map?" is still only answered, and the reply never claims to have done something it didn't.

### FS-6 Questions during a review aren't feedback

1. At the plan's review, ask "why is chunk 3 before chunk 4?". 2. Then type "merge chunks 3 and 4".

**Expected:** 1. Answered; the plan is unchanged. 2. Taken as feedback: the plan is rewritten.

### FS-8 Starting over really forgets the old task

1. Deliver a chunk or two, then click Start fresh… → New task → Start fresh.
2. In Code mode, paste a full description of something to build (even the same app as before).
3. Ask "scrap the plan and give me a new one, same scope" at a chunk's decision.

**Expected:** 2. LarkCode treats it as new work (a quick change, or the offer of a full plan). It never replies as
if an old spec or plan were approved, and never says "we're past that". 3. A new LLD is written from the HLD (the
reply says "Wrote a new LLD"), not a light edit of the old one. Ask a question afterwards: the answer doesn't
mention the old task's chunks or approvals.

### FS-7 The CLI does the same

1. `larkcode back --to 2`, then `larkcode restart plan`, `larkcode restart spec`, `larkcode restart fresh`.

**Expected:** each prints what it undid, the checkpoint, and the next step for the new phase; `larkcode status`
agrees with each.

## Just-in-time chunks (JT)

The default chunking (`chunking` absent from `config.json`). Use real models, and a project whose build is
strict (for example TypeScript with `noUnusedLocals`), such as the debate-dot-net project.

### JT-1 A plan in minutes, with no answer key

1. In a fresh project, write and approve a spec for a small feature, then run `larkcode plan` (or approve the spec in
   the app and click Write the plan). Time it.

**Expected:** one `Planning the chunks...` line and no `Writing the answer key` or `Building after` lines; the plan
is ready in a minute or two, not tens of minutes. It ends with `Each chunk is written when you reach it, and shown
only once the project builds with it.` `plan.json` gives each chunk `items` (functions, types, constants,
config, dependencies, tests, each with a detail). `answer-key.json` has `"chunking": "just-in-time"` and no
files, and `git for-each-ref refs/larkcode/answer-key` prints nothing.

### JT-2 Types and constants arrive with the code that uses them

1. Look over the JT-1 plan, then approve it and step through the first three chunks.

**Expected:** no chunk only adds types, enums, constants or config. Each type or constant item names (in `usedBy`)
code of its own chunk, and the chunk's code uses everything it exports. A chunk marked `[boilerplate]` has only
manifests, config or data, never source code.

### JT-3 A chunk that doesn't build is fixed, or shown marked as failing

1. During a chunk's preparation, watch the progress lines.

**Expected:** `Writing "<title>"...`, `Building...`; when the build fails, a line with the error, `Fixing the
chunk (attempt 2)...` and the chunker's diagnosis. A chunk whose build passes is shown as usual. Set `"build":
["node", "-e", "process.exit(require('fs').existsSync('src') ? 1 : 0)"]` under `checks` and run `larkcode next`:
after four attempts the chunk is shown anyway, with "This chunk still fails its checks after 4 attempts, so LarkCode
is showing the attempt that got furthest instead of stopping." and the failing command. Restore the build command,
then ask the chat to fix it or reject the chunk with the problem (DV-9).

### JT-4 The next chunk is ready when you approve (desktop app)

1. In the app, with a chunk on show, wait a minute (read it, or take the quiz), then approve it.

**Expected:** the next chunk appears within a few seconds, with no `Writing` or `Building` steps; `chunks/`
of that chunk had a `prefetch.json` before the approval and has none after. Approving at once instead says "I started
writing <title> while you reviewed the last one, so I'm carrying on from where I am." and then shows the chunk.

### JT-4b Approving early doesn't write the next chunk twice (desktop app)

1. Approve a chunk within a few seconds of it appearing, while the next one is still being written.
2. When the next chunk appears, look at the end of the project's `log.jsonl`.
3. Do it again, but edit one of the chunk's files before you approve.

**Expected:** the chat says it is finishing the chunk it already started, and `log.jsonl` has one set of chunker calls
for it, not two. With an edit, LarkCode doesn't wait for the old version: it starts a new one right after the review of
your edit.

### JT-4c A chunk started in the background is finished in the open (desktop app)

1. Use a chunker model that shows its thinking. When a chunk appears, wait about 20 seconds, then approve it while the
   next one is still being written.
2. Watch the chat until the next chunk appears, then open the saved turn's thinking and steps.
3. While another chunk is on show and the next one is being written, ask the chat a question.

**Expected:** 1 and 2. The chat says it is carrying on with the chunk, shows the thinking, notes and steps from before
you approved, and goes on live: the thinking grows, checks and reviews appear as they run. The saved turn keeps them.
3. The answer's turn has nothing in it about the chunk being written.

### JT-5 Your edits are respected

1. With a chunk on show, edit one of its files in a way the next chunk depends on (rename a function), and approve.

**Expected:** the review runs as usual, and the next chunk is written against your edited code (it uses the new
name); the background prefetch is not used. A change of direction goes into the spec's Decisions log and doesn't
open a re-plan.

### JT-6 High and Low Level Designs

1. Start a new task in Plan mode and ask for a small web app.
2. Read the HLD in Plan, then approve the HLD.
3. Read the LLD in Plan before approving.

**Expected:** Plan, on HLD, shows a description, background, a suggested tech stack table, user and
functional requirements, an architecture diagram and risks, and names no code, files or functions (product names
such as Node.js are fine). Plan, on LLD, shows a Low Level Design section, open during its review, with
an overview, a file structure tree, an architecture diagram and at least one UML flow diagram, and the data schemas,
then the chunks. Any code in the LLD is a short excerpt or pseudocode, never a whole function. `lld.md`
holds the same text, and `larkcode lld` names it above the chunks. Starting over from the HLD deletes `lld.md`.

### JT-7 Approving the HLD writes the LLD

1. Ask for something that needs a plan, and press `Approve HLD` once the HLD is written. Press nothing else.
2. Start another task, and type `approve it` at the HLD's review.
3. Start another task, approve its HLD, and press Stop while the LLD is being written. Then press the card's button.

**Expected:** 1 and 2. LarkCode goes straight on to the LLD, with no `Write the LLD` button to press, and stops for you
to review it. 3. The chat says your approval is saved, and the card offers to write the LLD, which it then does.

## Sliding sidebar (SS)

Retired: the sidebar's panels joined the one row of tabs. See [One row of tabs, stage bar and notes in the code
(LR)](#one-row-of-tabs-stage-bar-and-notes-in-the-code-lr).

## The chat knows the session and moves it (CS)

Use the desktop app in Code mode with a real model.

### CS-1 Requests sent before the HLD are folded in

1. Ask for a big feature (for example "attach images to the chat"); LarkCode offers a full plan. Don't take it.
2. Ask for a second feature ("add terminal tabs"), then ask a question ("can two windows be open?").
3. Press "Draft a full plan" on the newest offer, cancel it while it runs, then type "yes, write the plan".

**Expected:** 2. The second offer's reply says it covers your earlier request too and lists it; the first offer reads
"Folded into the next request". The question is answered and the offer stays open. 3. After the cancel the offer is
open again. The HLD that is written covers both features (its request lists them as 1. and 2.).

### CS-2 The chat never sends you to the command line

1. At each phase (HLD review, after approving the HLD, a chunk on show) ask "what do I do now?" and try an action that
   isn't possible there (for example approve before an LLD exists).

**Expected:** the answers and errors only mention the app's chat, panels, buttons and Settings, never a `larkcode`
command, a flag or a terminal. The CLI still prints `larkcode ...` next steps.

### CS-3 The chat gets the state right

1. Approve an HLD and press Stop while the LLD is being written, then ask "is there an HLD yet?" and "where are we?".

**Expected:** it says the HLD is written and approved (by its title) and that the LLD isn't written yet. It never says
there is no HLD while one is on screen.

### CS-4 Moving the session from the chat, with guards

1. Approve the HLD, press Stop while the LLD is being written, and type "go back to the HLD, I want to revise it".
2. At the HLD's review, type "give me the manual tests".
3. Type "approve it", and "approve it" again once the LLD is written; once a chunk is on show in learn mode, type "skip the quiz",
   and with manual tests on, "give me the manual tests".

**Expected:** 1. The session moves back to the HLD's review with no button pressed (the reply names the
`before-restart` checkpoint). 2. Refused: "I can't write manual tests right now: ..." with the reason, and nothing
moves. 3. Each one does what its button would.

## Broken LarkCode files (BR)

A project must always open, whatever state the state folder is in, and offer a way back. Use a copy of a real project
that has a few approved chunks, and make a backup of its state folder first.

### BR-1 A session stopped while it reviewed your edits

1. Present a chunk, edit its code, then click Approve. While "Reviewing your edits" shows, quit the app (Cmd/Ctrl+Q,
   Close Anyway).
2. Reopen the app and the project.
3. To try the old failure, set `"phase": "RECONCILE"` in `cursor.json` by hand, delete
   `chunks/<id>/review.json` if there is one, and reopen the project. Click Repair.

**Expected:** 1–2. The project opens at the chunk's decision (the review is saved before the session moves to
RECONCILE), and approving again reviews your edits. 3. The recovery screen lists
`chunks/<id>/review.json` "is missing: LarkCode stopped while it reviewed your edits" and offers Repair,
Start fresh… and Open a different folder…. Repair opens the workspace at the chunk's decision, with a notice saying
what was repaired and the `before-repair-...` checkpoint that holds the old files; your code is unchanged.

### BR-2 Broken side files are started again

1. Close the project. Replace `chat.json` with `{`, and add a line `not json` to the end of
   `log.jsonl`, with a newline after it.
2. Open the project and click Repair.

**Expected:** 2. The recovery screen lists both files, each with what Repair does. After Repair the workspace opens
with an empty chat; the rest of the session (phase, plan, chunks) is as before. `git show
refs/larkcode/checkpoints/before-repair-<time>:./.harness/chat.json` prints the broken chat.

### BR-3 Restoring from a checkpoint

1. Close the project. Empty `plan.json`.
2. Open the project.
3. Click "Restore from checkpoint <label>".

**Expected:** 2. There is no Repair button; the restore button names the newest checkpoint with sound files, and the
note under it says when it was taken. 3. The workspace opens at that checkpoint's phase. Files you changed since
then are still as you left them and are treated as your edits.

### BR-4 Starting fresh

1. Break `cursor.json` (for example `[]`), open the project and click Start fresh….
2. Click Keep the files, then Start fresh… again and Start fresh.

**Expected:** 1. A confirmation explains that the state folder is removed after a copy is saved, and your code stays.
2. Keep the files closes it with nothing changed. Start fresh shows the set-up screen; the state folder is gone, and the
notice names the `before-start-fresh-...` checkpoint. Your code is unchanged.

### BR-5 The CLI does the same

1. With a broken file as in BR-2 or BR-3, run `larkcode doctor`, then `larkcode recover`.
2. Run `larkcode recover repair` (or `restore`), then `larkcode status`.

**Expected:** 1. `doctor` fails on each broken file and points at `larkcode recover`, which lists the problems and the
commands that apply. 2. Each prints what it did and where the old files are saved; `status` works again.

## Chunk commits and reverts (CC)

Every approved chunk is its own commit on the project's current branch, titled after the chunk. The History tab
(and `larkcode history`) lists them with their files; a chunk, or one file of it, can be reverted with a new
commit. Run these in a scratch project that is a git repository with at least one commit.

### CC-1 One commit per approved chunk

1. Before starting, create an untracked `notes.txt` and stage a change to an existing file (`git add`).
2. Approve the HLD and LLD, then approve two chunks. Edit one of the second chunk's files before approving it.
3. Run `git log --stat` and `git status` in a terminal.

**Expected:** 2. Each chunk approval says the chunk was approved; the CLI also prints `Committed it to your branch as
<sha>`. 3. One new commit per chunk, newest first, each with the chunk's title as its subject and a
`LarkCode-Chunk: 00N` trailer. Each holds only that chunk's files (the second includes your edit). No LarkCode files
files are committed. `notes.txt` is still untracked and your staged change is still staged, in no chunk commit.

### CC-2 The History tab

1. Open the `History` tab after CC-1.
2. Click `Revert` next to one file of the newest chunk, then `Cancel`.
3. Click `Revert` next to that file again, then `Confirm revert`.
4. Click `Revert chunk` on the older chunk and confirm.

**Expected:** 1. Both chunks are listed newest first, with a short sha, a date and their files marked A/M/D. 2. Nothing
happens; the buttons go back to `Revert`. 3. The chat shows `Revert “<title>” in <file>` and says which new commit undid
it; the file is back as it was before the chunk (or gone, if the chunk added it), the file shows struck through, and
the chunk is marked `partly reverted`. 4. Every file of that chunk is put back, and it is marked `reverted` with its
buttons disabled. `git log` shows `Revert "<title>"` commits with `LarkCode-Reverts:` trailers; no commit was
rewritten.

### CC-3 Reverting keeps later work, and refuses what would lose it

1. Approve a chunk that changes a file, then a later chunk (or your own commit) that changes a different part of the
   same file. Revert the first chunk's file from the History tab.
2. Edit a file of an older chunk in your editor without committing, then try to revert that chunk.
3. Commit a change that edits the same lines the older chunk wrote, then try to revert that chunk's file.
4. Revert something while the chunk on show has changed the same file (not yet approved).

**Expected:** 1. Only the first chunk's change is taken out; the later change stays. 2. and 4. Refused: the file "has
changes that aren't committed yet", with what to do; nothing changes. 3. Refused: later changes "overlap" the chunk,
so it can't be taken out cleanly; nothing changes.

### CC-4 The CLI

1. In a project with approved chunks, run `larkcode history`.
2. Run `larkcode revert <sha> <file>` with a sha from the list, then `larkcode history` again.
3. Run `larkcode revert <sha of one of your own commits>`.

**Expected:** 1. The chunk commits, newest first, with their files. 2. `Reverted <file> with a new commit <sha>.`; the
history marks that file `(reverted)`. 3. Refused: it isn't one of LarkCode's chunk commits on this branch.

### CC-5 Going back and mid-merge

1. Approve a chunk, then use `Back` twice so the chunk is taken out of your files, then approve it again.
2. Start a `git merge` that stops with a conflict, then approve a chunk in LarkCode. Abort the merge afterwards.

**Expected:** 1. No commit is rewritten: the first commit stays, and approving again makes no duplicate commit when
the files are the same. 2. The chunk is approved, with a notice that it wasn't committed because git is in the middle
of a merge; HEAD doesn't move.

## Faster planning and chunking (SP)

Set every role to `alibaba-token-plan:qwen3.8-max` (or another thinking model) for these. `log.jsonl` now
has a `model-call` line for every model request and a `check` line for every check command, each with `ms`.

### SP-1 A chunk isn't blamed for failures the project already had

1. In a monorepo whose full test run already has a failing or timing-out test (for example LarkCode itself on a
   loaded Mac), plan a small change and ask for a chunk that adds a unit test.

**Expected:** the chunk is shown after one attempt, with a step saying "The tests already failed the same way before
this chunk, so LarkCode didn't count it against the chunk." and the first failing line. There is no "Fixing the chunk
(attempt 2)". `log.jsonl` shows two `check` lines for the test step: the chunk's run, then the base's.

### SP-2 A fix round shows the model what actually failed

1. Ask for a chunk whose first attempt breaks a test (or the build), in a project whose test output ends with a long
   summary (turbo, a monorepo).

**Expected:** the retry is told the failing test names or compiler errors from anywhere in the output ("Failures
earlier in the output"), not only the summary at the end. If the tests already failed before the chunk, it is told
only the new failures, under "New failures (the others were already there before this chunk; leave them)". A chunk
gets at most 3 attempts.

### SP-3 Planning doesn't redo the whole outline for small mistakes

1. Write a spec and plan a feature of about 8 chunks.
2. Look at `log.jsonl`.

**Expected:** the LLD and chunks usually take one `model-call` (`name` `chunk_plan`). Misnumbered chunks, a
dependency on a later chunk, a file listed with no item, or `add`/`change` mix-ups are fixed by LarkCode, not sent
back to the model. Only a type or constant alone in its chunk, a long code block or missing diagram costs a retry.

### SP-4 Shorter thinking

1. Plan and write a few chunks with Qwen, watching the reasoning stream in the chat.
2. Add `"thinkingBudget": 16384` to the planner in `config.json` and plan again.

**Expected:** 1. Each `model-call` is noticeably shorter than before (the default thinking budget is 8k tokens, down
from 16k), and the reasoning goes in circles ("wait...", "actually...") less. 2. The setting is accepted and the
planner thinks longer. A `thinkingBudget` on a non-Qwen provider is rejected as an invalid config.

## Chat attachments (AT)

Images and text files can go with a chat message: from the paperclip button, pasted, or dropped on the chat. The
models see them; the chat shows them as chips with thumbnails. Use a model that reads images (Claude, GPT-4.1,
Gemini, a Qwen VL model or a vision model in Ollama) for the planner and explainer.

### AT-1 Attach, see and send

1. In a set-up project, click the paperclip, pick a PNG screenshot and a `.md` or `.ts` file.
2. Remove the text file with its ×, then pick it again.
3. Type "What does this screenshot show, and what is in the file?" and press Enter.
4. Close the window and open the project again.

**Expected:** 1. Both appear above the text as chips: the image as a thumbnail, the file with an icon, each with its
name and size; the placeholder reads "Say what to do with the attached files…". 2. The chip goes and comes back.
3. The chips leave the chat box and show in your message bubble while LarkCode thinks; the answer describes the
screenshot and the file correctly. Send stays disabled with files but no text. 4. The message still shows both chips,
with the image's thumbnail.

### AT-2 Paste and drop

1. Take a screenshot to the clipboard (macOS: Cmd+Ctrl+Shift+4; Windows: Win+Shift+S) and paste it in the chat box.
2. Copy some lines from a code editor and paste them.
3. Drag an image and a text file from Finder or Explorer onto the chat.

**Expected:** 1. The screenshot is attached as `image.png` (or `pasted-image.png`), not pasted as text. 2. The lines
paste as text and nothing is attached. 3. While dragging, the chat shows "Drop images or text files to attach them";
after the drop both files are attached. Dropping elsewhere in the window doesn't open the file in the app.

### AT-3 Files LarkCode can't take

1. Pick a PDF or a zip.
2. Pick an image over 5 MB, then a text file over 256 KB.
3. Pick 11 small files at once.

**Expected:** 1. A red line above the chat box says "Can't attach `<name>`: LarkCode can attach images (PNG, JPEG,
GIF or WebP) and text files, and this is neither." and nothing is attached. 2. Each is refused with its size and the
limit. 3. Ten are attached and the line says a message can carry at most 10 files. Dismiss clears the line.

### AT-4 A mockup becomes a plan

1. In Plan mode, attach a sketch or a mockup of a small page and ask "Build this page".
2. Answer the planner's questions and read the HLD.
3. In Code mode, attach a mockup and ask for something big enough to get the "draft a full plan?" offer; take it.

**Expected:** 1–2. The questions and the HLD refer to what the mockup shows (its sections, labels, layout) in words,
since later steps never see the image. The text you attached (if any) is in `request.md`. 3. The HLD drafted
from the offer also follows the mockup.

### AT-5 A model that can't read images

1. Set the planner to a text-only model (such as DeepSeek), attach an image and send a message.

**Expected:** The turn fails with the provider's error, followed by "The message had images attached: if this model
can't read images, choose one that can for the planner role in Settings, or send the message without them."

### AT-6 Queue and resume keep the files

1. While LarkCode is working, attach a file and send a message: it is queued. Take it back with the pencil.
2. Send it again so it is queued, and let it run.
3. Attach an image to a Plan-mode request, then quit the app while the planner is writing the HLD. Reopen it and
   press Resume on the "Pick up where you left off" card.

**Expected:** 1. In the opened queue the message shows its file's name, and its chip once clicked; taking it back puts both the text and the files in the chat box.
2. It is sent with its files once LarkCode is free. 3. The card shows the file; Resume sends the message with the same
file, and the planner sees the image again.

### AT-7 Files sent in the chat are kept and can be used later

1. In a set-up project, attach `My Logo.png` and `notes.md`, and ask "What do you think of this logo?".
2. Look in the project and in `$STATE/assets`, then attach a different picture also named `My Logo.png` and send it.
3. Some messages later (or after reopening the project), ask "Which images have I sent you? Describe the first one."
4. Ask for a small change that uses it: "Show my logo at the top of the page".
5. While a chunk is waiting for your decision, attach another image with a question, then approve the chunk.
6. In Code mode, ask "Copy the logo I sent into the project's images folder".

**Expected:** 2. The project has no new files. `$STATE/assets` has `My-Logo.png` and `notes.md`; the second picture is
`My-Logo-2.png` and the first is unchanged. 3. LarkCode lists the files and describes the picture without you attaching
it again. 4. The chunk adds a copy of the picture in a fitting folder of the project (it opens, and is identical to the
one you sent), and the code refers to that copy. 5. The chunk is approved without a review of edits, and its commit
doesn't include the image. 6. The file is copied without asking.

## State outside the project (SO)

### SO-1 An older project is moved when it is opened

1. Take a project from a version that kept `.harness/` in the project, with a session in progress (check out the
   version before this one to make it). Note `cat .harness/cursor.json`.
2. Run `larkcode status` in it. With a second such project, open it in the desktop app instead.

**Expected:** a line (or a notice in the app) says LarkCode's files were moved, and where. The project has no
`.harness/` folder; `$STATE/cursor.json` matches what you noted. The session, chat, attached files and settings are all
as before, and the next step works. Running `larkcode status` again says nothing about moving.

### SO-2 Several projects at once

1. Run `larkcode migrate <project A> <project B> <a folder LarkCode isn't set up in>`.

**Expected:** each project is listed with where its files are now, the last one with "nothing to move", and the command
exits 0.

### SO-3 A renamed, moved or copied project

1. Close a project with an approved chunk, rename its folder, and open it again.
2. Copy that project's folder and open the copy.

**Expected:** 1. The session continues where it was. 2. The copy is offered to be set up; the original still has its
session.

### SO-4 New skills go in the project

1. Ask in the chat: "Make a skill for this project that says how we name React components".
2. Run `larkcode skills`, then start a task that fits it.

**Expected:** 1. The skill is written to `.larkcode/skills/<name>/SKILL.md` in the project. 2. It is listed as a project
skill, and the HLD can pick it.

## Chat tools and permissions (CP)

The chat can look outside what it was shown: it reads files, lists folders and runs commands (no shell) in the project
and in other folders. What it may do without asking follows rules modelled on Claude Code's, kept in `permissions.json`
in your LarkCode config folder (`~/.config/larkcode` on macOS and Linux, `%APPDATA%\LarkCode` on Windows), never in the
state folder. `deny` rules win, then `ask`, then `allow`. With no rule, reading in the project and the extra folders,
and read-only commands there (`ls`, `cat`, `head`, `tail`, `wc`, `grep`, ...), go ahead, and so does looking at
LarkCode's own folder for the project and copying from it into the project; anything else asks in the chat with "Yes, this once", "Yes, and always allow ..." and "No".

Set up: a project with LarkCode set up, and a second folder outside it, such as `~/lc-other` holding `notes.txt`.

### CP-1 Reading another folder asks first

1. In the desktop app's chat (Code mode), ask "What files are in ~/lc-other, and what does notes.txt say?".
2. Choose "Yes, this once" (or type `1`).
3. Ask the same again.

**Expected:** 1. Before answering, a question card asks "LarkCode wants to read `~/lc-other` ... Allow it?" with three
choices. 2. The steps show `Read ~/lc-other` (and the file), and the answer names the files and quotes the notes.
3. It asks again: "once" saved nothing.

### CP-2 Always allow remembers the folder for this project

1. Ask about `~/lc-other` again and choose "Yes, and always allow the folder `~/lc-other` in this project".
2. Ask "Run ls -la in ~/lc-other".
3. Open another project and ask about `~/lc-other` there.
4. In a terminal, run `larkcode permissions` in the first project's folder.

**Expected:** 1. Answered. 2. Runs with no question (`ls` is read-only and the folder is now an extra folder); the
steps show `Run ls -la in ~/lc-other`. 3. Asks: the folder was saved for the first project only. 4. Lists the folder
under "This project ... extra folders".

### CP-3 Commands that aren't read-only ask every time unless allowed

1. Ask "What's the latest commit in ~/lc-other?" in a folder that is a git repo, and say "Yes, this once".
2. Ask again, and choose the "always allow `Bash(git log:*)` ..." answer.
3. Ask a third time.

**Expected:** 1. The card asks to run `git log ...`; with "once" the answer uses the real log. 2. Same, and the rule is
saved. 3. No question.

### CP-4 Saying no, or typing a reason

1. Ask about `~/lc-other` in a new project and choose "No".
2. Ask again, and type "Not that folder, look in ~/Desktop" in place of a choice.

**Expected:** 1. The chat says it wasn't allowed and answers what it can, without claiming it looked. 2. The steps show
your words as the answer; the model is told and may ask about `~/Desktop` instead (another card).

### CP-5 Deny and ask rules, and the CLI

1. `larkcode permissions deny "Read(~/lc-other/notes.txt)" --global`, then ask the chat to read that file.
2. `larkcode permissions ask "Bash(ls:*)"`, then ask the chat to list the project's folder.
3. Pipe it so there is no terminal: `echo | larkcode permissions allow Bash`. Then `larkcode permissions remove
   "Bash(ls:*)"` and `larkcode permissions remove "Read(~/lc-other/notes.txt)" --global` in a terminal.
4. Put a broken line in `permissions.json` and send a chat message that needs a tool.

**Expected:** 1. Refused with no question; the chat says it isn't allowed. 2. Asks, and the card has no "always"
choice. 3. The piped `allow` fails with "only lets you allow a rule in a terminal"; the removes print "Removed ...".
4. The chat turn fails with a message naming `permissions.json` and saying to fix or delete it.

### CP-6 Explain mode and secrets

1. Switch the chat to Explain, and ask it to read `~/lc-other/notes.txt`.
2. Ask it to run `env` (or `node -e "console.log(process.env)"`) in the project and allow it once.

**Expected:** 1. Same question card and answer as in Code mode; nothing in the project changes. 2. The output has no
API keys: variables that look like credentials and each model's key variable are removed.

### CP-7 Wiping the project and other changes you allow

Use a throwaway copy of a project (it gets deleted), set up with LarkCode, with a few folders and a commit.

1. In the chat (Code mode), type "wipe the entire repo, I want to start fresh".
2. On each card that asks to delete something, choose "Yes, this once".
3. Look at the project folder in Finder or a terminal, and at the chat's answer.
4. Ask "bring back what you deleted" and allow what it asks.
5. Ask "install left-pad" in a JavaScript project and allow it.
6. Ask it to delete LarkCode's own files for this project.
7. Switch to Explain mode and ask it to delete a file.

**Expected:** 1. The chat doesn't refuse or tell you to do it yourself: it lists the folder and asks to run `rm -rf` on
the project's files and folders. 2. The cards have only "Yes, this once" and "No" (no "always" choice); the steps show
each command running. 3. Everything but `.git` is gone, the app still works, and the answer says what was deleted and
that a checkpoint `refs/larkcode/checkpoints/before-chat-command` was saved first. 4. It restores the files from that
checkpoint (for example with `git checkout` from the ref), after asking. 5. It runs `npm install left-pad` after you
allow it, and says so. 6. It explains that the folder is LarkCode's own state and offers to start over with a
session action instead; nothing is deleted. 7. It says Explain mode only looks, and to switch back to Code mode to make
the change.

### CP-8 LarkCode's own folder for the project

Use a project whose chat has pictures you sent, best of all one from an older version (pictures in `$STATE/attachments`).

1. Ask "What's in LarkCode's folder for this project, and how big are the images I sent?".
2. Ask "Copy the images I sent into public/images" (a folder that doesn't exist yet).
3. Ask it to delete one of those pictures from LarkCode's folder.
4. Ask it to copy a file from another project's LarkCode folder.
5. Switch to Explain mode and ask for a copy again.

**Expected:** 1 and 2. No permission cards. The folder is made, and the copies open and match what you sent. 3. A card
asks, with only "Yes, this once" and "No". 4. Refused. 5. Nothing is copied without a card.

### CP-9 Commands don't show secrets or follow links out

Use a git project with a `.env` holding `API_KEY=sk-test-12345678`, and outside it a file `~/lc-other/notes.txt`. In the
project, run `ln -s ~/lc-other/notes.txt linked.txt`.

1. Ask the chat to run `cat .env`, and allow it once if a card appears.
2. Ask it to run `grep -rn API_KEY .`.
3. Ask it to run `cat linked.txt`, and choose "No".
4. Ask "What does linked.txt say?" in Explain mode, and choose "No" if a card appears.
5. Ask it to run `cat` on an ordinary project file and `grep -rn` for a word in the code.

**Expected:** 1. It reads `.env` with its own read tool, or a card says the command could show the values in an env file;
either way the answer never holds the key. 2. No card; matches in the code are listed and `.env` is said to be left out.
3. A card says it reaches outside the project; after "No" the chat doesn't know the text. 4. It doesn't know the text.
5. No cards.

### CP-10 "Always allow" stays narrow

1. Ask the chat to run `node build.mjs` (any small script), and look at the card's choices.
2. Ask it to run `find . -name "*.tmp" -delete`, then `git restore <a file you changed>`.
3. Ask it to run `git log -3`, always allow it, and ask for `git log -5`.
4. Ask it to run `npm run build` (or another script) and always allow it, then ask again.

**Expected:** 1. There are two "always allow" choices: exactly `Bash(node build.mjs)`, and every `node` command. 2. Both cards have only
"Yes, this once" and "No". 3 and 4. The second request goes ahead with no card.

### CP-12 Allow a whole program, commands that only read, or everything

Use a git project with a few source files, in Code mode, with no rules saved for it.

1. Ask the chat to run `sed -n 1,5p <a file>`. Choose "Yes, and always allow every `sed` command". Ask for
   `sed -n 6,9p` of another file, then for `sed -i s/a/b/ <a file>`.
2. Run `larkcode permissions remove "Bash(sed:*)"` in the project. Ask for the first command again and choose "Yes, and
   always allow commands that only read". Ask for `sed -n`, `git log -3` and `find . -name "*.md"`, then `sed -i`.
3. Open Settings…, and look at "Commands the chat runs". Choose "Run every command (dangerous)" and save. Ask the chat to
   make a file with `touch` and then delete it with `rm`.
4. Switch to Explain mode and ask it to run `touch x.txt`.
5. Back in Settings…, choose "Ask", press Cancel, open it again, then choose "Ask" and save. Ask for `touch x.txt`.

**Expected:** 1. Only the first command shows a card. 2. Only the first `sed -n` and `sed -i` show one. 3. Settings has
"Run commands that only read" chosen when it opens; after saving, no cards. 4. Nothing is made without a card. 5. Cancel
keeps "Run every command"; after saving "Ask", a card shows.

### CP-11 Long commands finish, and can be stopped

1. In a project with many dependencies and no `node_modules`, ask the chat to "run npm install" and allow it. It should
   take longer than 30 seconds (delete npm's cache or use a slow connection if it doesn't).
2. Ask it to run a slow command again, and press Stop while it runs.
3. Ask "start the dev server".

**Expected:** 1. The steps show `Running npm install for 12s: ...`, counting up with the latest output, then how long it
ran, and the answer says it worked. 2. The command stops right away and nothing of it keeps running. 3. The chat gives
you the command to run in the Terminal panel. If it runs it anyway, it is stopped after 3 minutes of silence.

## Several projects at once (MW)

Run these in the desktop app (`pnpm desktop`) with two or three set-up projects, on macOS and on Windows or Linux.

### MW-1 Open Project opens a new window

1. Open project A. Start a step that takes a while (approve a chunk, or ask the chat to plan something).
2. While it runs, choose File > Open Project… (Cmd/Ctrl+O) and pick project B.
3. In B's window, start a step too.

**Expected:** the menu works while A is busy. B opens in a new window titled `B — LarkCode`; A's window keeps its
project and its step keeps running (its progress and Stop button stay). Both steps run at once and finish in their
own windows. Picking a recent project on a start screen still opens it in that same window.

### MW-1b Switch project in this window

1. Open project A. Start a step, then choose File > Open Project in This Window… (Cmd/Ctrl+Shift+O).
2. Let the step finish (or press Stop), open the terminal, then choose the menu item again and pick project B.
3. Choose it again and pick a project already open in another window.
4. Open a folder without LarkCode set up and press Open a different folder… on the setup screen.

**Expected:** step 1 does nothing while the step runs. Step 2 replaces A with B in the same window: the title becomes
`B — LarkCode`, the terminal's shell ends, an open Settings dialog closes and no new window opens. Step 3 brings the
other window to the front and keeps B here. Step 4 replaces the folder in the same window.

### MW-2 A project open elsewhere comes to the front

1. With A and B open in two windows, minimise A's window.
2. In B's window, choose Open Project… and pick A's folder (also try a symlink to it on macOS/Linux).

**Expected:** A's window is restored and comes to the front; B's window keeps B and no third window opens.

### MW-3 Windows come back after a restart

1. Open A, B and an empty window (Cmd/Ctrl+Shift+N). Quit the app (Cmd+Q, or File > Quit).
2. Start the app again.
3. Quit with only A open, rename B's folder, then start again.
4. On Windows or Linux, close every window one by one with the close button (the app quits with the last), then
   start again.

**Expected:** step 2 opens a window for A and one for B, each on its project (no start screen flash that stays), in
the order they were opened; the empty window doesn't come back. Step 3 opens only A. Step 4 opens the project of the
last window closed. When nothing was open, the app starts with one empty window.

### MW-4 Quitting while a step runs, then keeping it

1. Open A and B. Start a step in A, then quit the app.
2. Answer Keep Working in A's "LarkCode is still working" dialog. Close B, quit again and answer Close Anyway.
3. Start the app again.

**Expected:** step 2 keeps A open and running. Step 3 opens only A (B was closed before the quit that went through).

### MW-5 One app at a time

1. With the app running and a project open, start LarkCode again from the Dock, Start menu or a terminal
   (or run `pnpm desktop` a second time).
2. On macOS, right-click the Dock icon and choose New Window.

**Expected:** no second app starts: the running app opens a new, empty window each time. Opening the first window's
project from the new window brings the first window to the front (MW-2).

### MW-6 A broken open-windows file

1. Quit the app. In its data folder (macOS `~/Library/Application Support/LarkCode`, Windows
   `%APPDATA%\LarkCode`, Linux `~/.config/LarkCode`), replace `open-windows.json` with `{oops`.
2. Start the app.

**Expected:** it starts with one empty window (a warning is logged in the terminal that started it in dev mode), and
the file is rewritten as soon as a project opens.

## Asking about selected lines (AQ)

In the Changes tab (a chunk's diff or full file) and the Code panel, select lines and ask LarkCode about them. The
question goes to the chat with those lines as context, in whatever mode the chat is in; in Explain mode the answer
also leaves margin notes on the lines.

### AQ-1 Select by line number and ask

1. With a chunk on show, in the Changes tab click the new-file line number of the chunk's first line, then
   Shift-click the number three lines further down.
2. Click **Ask LarkCode** in the notes card.
3. Type "Why is this written this way?" and press Enter.

**Expected:** 1. The four rows are tinted with a bar on the left, and the notes card says "Lines N–M of <file>
selected" with an **Ask LarkCode** button and a ×; no note is pinned. 2. The chat box shows a chip "Lines N–M of
<file>" and takes the focus; the placeholder reads "Ask about the selected lines, or send to have them explained…".
Clicking the chip opens it to the code, with `+`/`-` markers. 3. Your message shows the same chip above its text,
and the reply is about those lines.

### AQ-2 Drag across code in the Code panel, and send nothing else

1. Open the Code panel, pick a file and drag across several lines of code with the mouse.
2. Click **Ask LarkCode**, then press Enter without typing.

**Expected:** 1. Every line the drag touched is selected (even partly selected first and last lines). 2. The message
"Explain these lines." is sent with the chip, and LarkCode explains them.

### AQ-3 Explain mode leaves margin notes

1. Switch the chat to Explain, select a block in the Code panel, ask "What does this do?".

**Expected:** the answer is about the block, and the Code panel shows at least one new margin note on those lines
(Refresh if needed). Nothing in the project changes.

### AQ-4 Clearing, changing views and limits

1. Select a line, then click the × in the notes card.
2. Select a line in the Changes tab's Diff view, then switch to Full file.
3. Ask about a line, then remove the chip from the chat box with its ×.
4. In the Code panel, select an entire large generated file (over 20,000 characters).
5. Select a blank line.

**Expected:** 1. The selection goes. 2. The selection goes (the rows changed). 3. The chip goes; the next message is
sent without code. 4. The notes card says it's too much code to ask about, with no Ask button. 5. It says the lines
are empty.

### AQ-5 Queued and interrupted questions keep their lines

1. While LarkCode is busy, ask about selected lines: the message is queued with its chip.
2. Edit the queued message (pencil): its text and its chip come back to the chat box.
3. Ask about lines, and quit the app while it is answering; open the project again.

**Expected:** 2. The chip is back. 3. The "Pick up where you left off" card shows the chip, and Resume sends the lines
again.

### AQ-6 The selection bar fits a narrow notes card

1. Make the Code panel narrow (the notes card about 300 px wide) and select one line of a file with a short path.
2. Select lines of a file with a long path (for example `packages/ui/src/annotated-code.tsx`).
3. Repeat in the dark theme.

**Expected:** 1. "Line N of <file> selected" reads as one line with the × at its right, and the Ask LarkCode button
sits under it; nothing overlaps. 2. The label wraps at word or path breaks, never one word per line, and the button
stays under it. 3. Same layout.

## Planning explores large projects (PE)

Planning and chunking prompts carry one snapshot of the project: every path, plus the text of files up to 50 KB each and
200 KB in all. When the snapshot leaves files out, each role (planner, chunker) may first look at the project: search it
for a pattern, read a file or a range of its lines, and list folders, for up to 3 rounds, before it answers. Re-planning
and alternatives to a rejected chunk, which only show a few files, always get that chance. The tools only read the
project's own files (as git lists them, minus the state folder, `.git` and `.env` files); they never run commands and
never write. Each look is a `model-call` event named `explore` in `log.jsonl`.

Set up: a project with LarkCode set up and more than 200 KB of source, such as a clone of a mid-size open-source
repository, with a function `parseConfig` defined in a file the snapshot leaves out (a file over 50 KB, or one late in
the path order).

### PE-1 The plan builds on code the snapshot left out

1. Ask for a change that should reuse `parseConfig`, such as "add a --config flag that loads settings with the existing
   config parser". Approve the spec, then write the plan.
2. Open `log.jsonl`.

**Expected:** `model-call` events named `explore` appear before the spec, answer key or outline calls. The LLD and the
chunks reuse `parseConfig` from its real file rather than writing a second parser.

### PE-2 A small project doesn't pay for exploring

1. In a small project (well under 200 KB), write a spec and a plan.

**Expected:** no `explore` events in `log.jsonl`; the number of model calls is the same as before this
feature.

### PE-3 Private files stay out

1. In the large project, add a tracked `.env` holding `SECRET_TOKEN=abc123`, and a word that appears only there.
2. Ask for a change that mentions that word, and write the spec and plan.

**Expected:** nothing in the spec, plan or chunks quotes `abc123`; the tools report no match for the word.

### PE-4 Re-planning can look beyond the chunk's own files

1. In a just-in-time plan, edit a file a later chunk depends on so the plan no longer fits, and let LarkCode re-plan
   (or reject a chunk and ask for an alternative).

**Expected:** `log.jsonl` shows an `explore` call for the chunker before the `replan` (or alternative) call,
and the proposal uses names that exist in files it wasn't shown.

## Project instructions and skills (IS)

The models that design, write and review code (planner, chunker, reconciler) follow the project's and the user's
AGENTS.md / CLAUDE.md files, and use Agent Skills (`SKILL.md` folders) from the project and the home folder.

Set up: a project with LarkCode set up (a small Node.js project works). Back up `~/.claude/CLAUDE.md` and
`~/.claude/skills/` if you have them.

### IS-1 AGENTS.md and CLAUDE.md shape the code

1. Add `AGENTS.md` at the project root saying "Name every exported function with a `do` prefix, such as `doSum`."
2. Add `CLAUDE.md` with one line, `@AGENTS.md`, and a `CLAUDE.local.md` saying "Write comments in French."
3. Run `larkcode skills` in the project.
4. Ask for a small change (in the app's chat or with `larkcode hld "add a function that doubles a number"`), approve
   the HLD and the LLD, and look at the first chunk.

**Expected:** step 3 lists `CLAUDE.md`, `AGENTS.md (imported by CLAUDE.md)` and `CLAUDE.local.md`, each once. The
chunk's exported functions start with `do`, and its comments are in French.

### IS-2 A subfolder's file applies to that folder

1. Add `web/AGENTS.md` saying "Files in this folder use tabs for indentation."
2. Run `larkcode skills`, then ask for a change that adds a file under `web/` and one at the root.

**Expected:** `larkcode skills` shows `web/AGENTS.md  (for web/)`. The new file under `web/` is indented with tabs;
the one at the root follows the project's usual style.

### IS-3 LarkCode's own AGENTS.md section isn't given to its models

1. Run `larkcode init --agent-notes` (or set the project up with agent notes) so AGENTS.md has a
   `<!-- larkcode:start -->` section, and nothing else in AGENTS.md.
2. Run `larkcode skills`.

**Expected:** "Instructions: none ..." (the LarkCode section is for other agents that drive LarkCode).

### IS-4 An import can't reach outside the project

1. Put a file `~/lc-secret.md` with the text `secret`. Add a line `@~/lc-secret.md` to the project's AGENTS.md.
2. Run `larkcode skills`.

**Expected:** under "Left out:", "AGENTS.md imports ~/lc-secret.md, which is outside the project, so it was left
out." The same line in `~/.claude/CLAUDE.md` instead is followed (listed as imported by `~/.claude/CLAUDE.md`).

### IS-5 The HLD picks a skill and the chunks follow it

1. Create `.claude/skills/http-routes/SKILL.md`:

   ```markdown
   ---
   name: http-routes
   description: How to add an HTTP route to this project. Use when a task adds or changes a route.
   ---
   Every route handler lives in its own file under routes/ and starts with the comment `// route: <path>`.
   ```
2. Create `~/.claude/skills/release-notes/SKILL.md` with the description "Writes release notes." and any body.
3. Run `larkcode skills`.
4. Ask for "add a /health route that returns ok" and read the HLD.
5. Approve the HLD and the LLD and read the chunks.
6. Run `larkcode skills` again, then ask for a task that has nothing to do with routes and read its HLD.

**Expected:** step 3 lists `http-routes (project)` and `release-notes (user)`. The HLD from step 4 ends with a
**Skills** section naming `http-routes` (not `release-notes`). The route's handler is in its own file under `routes/`
and starts with `// route: /health`. Step 6 first shows `http-routes [in use]`; the unrelated task's HLD has no
Skills section, and `larkcode skills` no longer marks it in use.

### IS-6 Skills that can't be used are explained

1. Add `.agents/skills/Bad Skill/SKILL.md` with no front matter, and `~/.claude/skills/http-routes/SKILL.md` (same
   name as the project's skill from IS-5) with a valid front matter.
2. Run `larkcode skills`.

**Expected:** under "Left out:", the bad skill "has no front matter", and the user's `http-routes` "is hidden by the
skill of the same name" in the project. The project's `http-routes` is still listed.

### IS-7 The chat reads a skill on request

1. In the desktop app's chat, ask "What does my release-notes skill say?".

**Expected:** the chat reads `~/.claude/skills/release-notes/SKILL.md` without asking for permission (its step shows
the read) and answers from it. Reading another file in your home folder still asks.

## Built-in skills (BS)

LarkCode ships eight skills, adapted for it: `test-driven-development`, `systematic-debugging`, `frontend-design`,
`security-and-hardening`, `api-and-interface-design`, `code-simplification`, `documentation-and-adrs` and
`frontend-ui-engineering`. They are on by default, come after your own skills, and can be turned off in Settings.

Set up: a small Node.js project with a test command, set up with LarkCode, with no skills of its own.

### BS-1 They are listed and can be turned off

1. Run `larkcode skills`.
2. Open Settings in the desktop app, find **Skills**, untick **Use LarkCode's built-in skills** and save.
3. Run `larkcode skills` and `larkcode config`; then `larkcode config set skills.builtin on`.

**Expected:** step 1 lists the eight skills marked `(built-in)`. After step 2 they are gone from the list, the
settings change says "Built-in skills: on → off", and `larkcode config` shows `skills.builtin off`. After step 3
they are back, and `config.json` has no `skills` entry.

### BS-2 A feature is designed test first

1. Ask for "add a function that converts Celsius to Fahrenheit".
2. Read the HLD, approve it, approve the LLD and read the chunk.

**Expected:** the HLD's **Skills** section names `test-driven-development`. The chunk has the test and the code
together, test first, and passes the checks; its explanation says what the test checks and what would make it fail.

### BS-3 A bug fix names its root cause first

1. Put a bug in the project (for example, an off-by-one in a loop that a test doesn't cover yet).
2. Ask "the total is wrong by one for lists of three items, fix it".

**Expected:** the HLD names `systematic-debugging` (and usually `test-driven-development`), and states the root
cause and the evidence for it before the fix. The chunk starts with a test that reproduces the bug, then one fix at
the source, with no unrelated changes.

### BS-4 A UI task gets a design plan

1. Ask for "a landing page for a neighbourhood bakery" in a project with a web front end.

**Expected:** the HLD names `frontend-design` and includes a design plan (named colours, typefaces, a layout idea)
for you to approve before any code.

### BS-5 Your own skill replaces a built-in one

1. Add `.claude/skills/test-driven-development/SKILL.md` with the description "Our team's testing rules." and a body
   saying "Tests go in a `spec/` folder."
2. Run `larkcode skills`, then ask for a small feature.

**Expected:** `test-driven-development` is listed once, as `(project)` with your description, and the chunk's test is
in `spec/`.

### BS-6 A login form gets a threat model

1. In a project with a web server, ask for "a login form with email and password".

**Expected:** the HLD names `security-and-hardening`, lists the trust boundaries and abuse cases (for example,
password guessing), and asks you about the auth choices rather than deciding them. The LLD hashes passwords, rate
limits the login route and has a test for each abuse case. No secret appears in the code.

### BS-7 A new endpoint gets a contract first

1. Ask for "an endpoint that lists orders".

**Expected:** the HLD names `api-and-interface-design` and describes the endpoint's input, output, errors and
pagination. The first chunk adds the types or schema; the endpoint follows; errors share one shape.

### BS-8 A clean-up keeps behaviour

1. Ask to "simplify the function with the nested ifs" in a project with tests that cover it.

**Expected:** the HLD names `code-simplification`, adds no features, and the chunks pass without any test being
changed. Each explanation says why the behaviour is the same.

### BS-9 A big decision gets an ADR

1. Ask to "switch the storage from JSON files to SQLite".

**Expected:** the HLD names `documentation-and-adrs`, and the LLD has a chunk that adds an ADR (in the project's
existing ADR folder if there is one, otherwise `docs/decisions/`) with the context, the alternatives and the
consequences, next to the change.

### BS-10 A UI component is accessible

1. Ask for "a dialog to rename a project" in a project with a React front end.

**Expected:** the HLD names `frontend-ui-engineering` and lists the dialog's states. The code uses the project's own
components, a `<button>` with a label for close, moves focus into the dialog and back on close, and the explanation
lists what to check by hand (keyboard, screen reader).

### BS-11 A website gets a design direction and the design skills

1. In a new, empty project, ask for "a small website where people vote on the best sandwich, in a hand-drawn style".
   Use a planner model that tends to leave out skills (any of the cheaper ones).

**Expected:** the HLD has a **Design direction** section after the requirements, with named typefaces (not Comic
Sans or a bare system font), a type scale, 4 to 6 named hex colours with their roles and contrast, spacing and radius
scales, a layout for each main screen and its empty, loading and error states. "Hand-drawn" is turned into specific
choices. Its **Skills** section lists `ui-design-fundamentals`, `frontend-design`, `web-interface-guidelines`,
`design-system-setup` and `svg-illustration`, and `larkcode skills` marks all five "(in use)".

### BS-12 The chunks follow the design direction

1. Approve the HLD from BS-11 and the plan, and step through the first few chunks.

**Expected:** the first chunk with UI sets up the colours, type and spacing as tokens (CSS custom properties or a
theme file) taken from the design direction; later chunks use those tokens rather than new one-off colours and sizes.
Buttons and links show a visible focus ring, and the explanation names what to check by hand (keyboard, a narrow
window, zoom).

### BS-13 A task in progress picks up the design skills

1. Open a project whose plan was made before this change and whose next chunks touch `.jsx`, `.tsx`, `.vue`, `.css`
   or `.html` files (debate-dot-net, for example).
2. Run `larkcode skills`.

**Expected:** `ui-design-fundamentals`, `frontend-design`, `web-interface-guidelines`, `design-system-setup` and
`svg-illustration` show as "(in use)" though
the HLD has no Skills section; the remaining chunks are written with them.

### BS-14 Work without a user interface gets no design skills

1. In a command-line or library project, ask for "add a --json flag to the count command".

**Expected:** the HLD has no Design direction section, and none of the design skills is in use.

### BS-15 Icons and illustrations look drawn on purpose

1. In a new, empty project, ask for "a landing page for a plant shop, with an illustration at the top and three
   feature cards with icons".
2. Read the HLD and its mocks, approve it, and step through the chunks that add the page.

**Expected:** the design direction says where each picture comes from. The code takes its icons from one icon library
rather than drawing them. The illustration is made of a few clean shapes in the palette's colours: it reads as its
subject, its parts join up, everything stands on one ground line, and nothing is cut off. Photos in the mocks are
plain labelled panels.

### BS-16 Only the guides of the languages at hand

1. In a Rust project, run `larkcode skills`. Then do the same in a Python project, and in a folder with no code.
2. In a project with a TypeScript frontend and a Python backend, have a chunk written that only changes the frontend.
3. Run `larkcode config set skills.builtin off`, then `larkcode skills`.

**Expected:** step 1 ends with "Language guides [in use]: Rust", then "Python", then no such line. In step 2 the chunk uses
the TypeScript project's own commands, and nothing about Python shows up in it. In step 3 the line is gone.

## Changes panel header (CH)

The header of the Changes tab (the file count, the file tabs, the `+/−` line counts and the Diff / Full file toggle)
stays at the top of the panel while the code scrolls beneath it.

### CH-1 The header stays in view while you scroll a file

1. Present a chunk that changes several files, at least one of them long.
2. In the Changes tab, choose the long file and click **Full file**. Scroll down to the end of the file.

**Expected:** the file tabs, the line counts and the Diff / Full file toggle stay at the top of the panel the whole
way down; only the code moves. Clicking another file tab or **Diff** works without scrolling back up. A pinned note
beside the code stays in view just below the header.

### CH-2 Many file tabs don't push the code out of a short panel

1. Present a chunk that changes many files (enough that the tabs wrap onto three or more rows).
2. Drag Changes's edge to make it short.

**Expected:** the header takes at most about 40% of the panel's height and scrolls on its own; the code keeps the rest
and scrolls separately.

### CH-3 File tabs are grouped by the folder they affect

1. Present a chunk that changes files in several folders and adds a test in a separate test folder (for example
   `src/components/ChatColumn.tsx`, `src/lib/realtime/server.ts`, `src/lib/rooms/store.ts` and
   `src/test/realtime/chat.test.ts`).
2. Look at the file tabs in the Changes header, and hover one.

**Expected:** the tabs sit in small framed groups, one per folder, in the order the chunk touches them. Each group
starts with its folder (`components/`, `lib/realtime/`, `lib/rooms/`), leaving off the folders every file shares (`src/`);
files at the project's top level are under "top level". Tabs show only file names, so the row takes no more room than
the full paths did. The test sits in the group of the code it checks (`lib/realtime/`), after that code, with its
"unit tests" tag. Hovering a tab shows its full path and what kind of file it is; a test kept elsewhere also says where
it is kept. A chunk whose files are all in one folder shows one group named by that folder.

### CH-3a Many files in one folder keep their names whole

1. Present a chunk that changes about nine files in one folder, with some new files and some unit tests.
2. Drag Changes's edge from wide to narrow. Repeat with LarkCode in Japanese.

**Expected:** the tabs go on to more rows inside the folder's frame. Every file name, folder name and tag ("new", "unit
tests") stays on one line; none is broken into pieces. Only a name wider than the whole panel is cut short with "…", and
hovering it shows the full path.

### CH-4 Hovering a file or folder says what it's for

1. Present a new chunk that changes files in more than one folder (it must be written after this change, so the
   explainer describes its files).
2. Rest the pointer on a file tab, then on a folder name at the start of a group. Then Tab to a file tab with the
   keyboard.

**Expected:** after a moment a small card appears under it with one short sentence saying what the file (or that part
of the project) is for in the project as a whole, not what this chunk changes, and the full path underneath (for a file,
also what kind of file it is). It goes when the pointer leaves or the header scrolls, and isn't cut off by the header.
Keyboard focus shows the card at once. **Explain it differently** keeps the descriptions. A chunk explained before this
change shows only the path and kind.

### CH-4a New files are marked

1. Present a chunk that creates a file and changes one that was already there. Look at the file tabs in Changes.
2. Open the Code panel and find both files in the tree.
3. Approve the chunk and go to one that only changes files.

**Expected:** 1. The created file's tab has a small green "new" tag; the changed file's has none. A new test file shows
"new" and "unit tests". 2. The created file has the same tag in the tree. 3. No file is tagged, as the tags are for the
chunk on show. It reads well in light and dark mode.

## File summaries (FS)

### FS-1 Every file in a chunk has a plain-language summary

1. Start a task and present a chunk that adds at least two files. Click each file tab.
2. Read the **About this file** box above the code.

**Expected:** each file has at most 5 or 6 lines saying what it is for and what its code does, in everyday words with no
function names or jargon. The box is marked "New file" and nothing in it is red.

### FS-2 A later chunk updates the summary, with the changes in red

1. Approve the chunk, then present one that adds code to one of the same files.

**Expected:** the summary now covers the added code. Only the words that differ from the earlier summary are red, with
"Red: changed by this chunk" beside the title; sentences that are still true read as they did. It works in light and
dark mode, and for a chunk that was written ahead while you reviewed the one before.

### FS-3 A file that was there before LarkCode

1. In a project with existing code, present a chunk that changes a file LarkCode has never summarised.

**Expected:** the summary describes the whole file, with what the chunk changed about it in red.

### FS-4 Summaries in the Code panel

1. After approving a chunk, open the Code panel and choose a file it changed. Then edit that file in an editor and
   click **Refresh**.

**Expected:** the summary sits above the code with nothing in red. After the edit it says "The file has changed since
this was written". Files no approved chunk has changed show no summary.

### FS-5 Summaries in the terminal

1. Run `larkcode next` on a chunk.

**Expected:** each file's diff starts with a line `About <file>: ...` with its summary.

## Many files at once (GL)

### GL-1 Approving a chunk after an unignored npm install

1. In a new project with no `.gitignore`, start a task whose first chunk adds a `package.json`.
2. When the chunk is presented, run `npm install` in the terminal panel (it adds thousands of files under
   `node_modules/`), then press Approve.

**Expected:** no "spawn EBADF" and no "Something went wrong inside LarkCode". The chunk is approved straight away with no
review of your edits: `node_modules/` is left out of the checkpoint even though no `.gitignore` lists it, and the
History tab's commit for the chunk has no file under `node_modules/`.

### GL-2 Dependency and build folders of other languages stay out

1. In a project with no `.gitignore`, while a chunk is presented, create a Python virtual environment
   (`python3 -m venv env`) and run a Python file so a `__pycache__` folder appears. In a Rust project, run
   `cargo build` (it fills `target/`); in a .NET project, `dotnet build` (`bin/` and `obj/`).
2. Approve the chunk, then open the Code panel.

**Expected:** the approval doesn't review those folders as your edits, and the Code panel doesn't list their files. A
`build/` or `bin/` folder of your own (with no Gradle, CMake or .NET project beside it) is still shown and checkpointed,
and so is any of these folders you have committed to git.

## Decision card (DC)

### DC-1 The decision card header stays tidy at any chat width

1. Present a chunk in a plan with ten or more chunks, so the card shows `1 of N` with two digits, and a long chunk title.
2. Drag the chat panel from wide to as narrow as it goes.

**Expected:** the `1 of N` pill and "Your decision" each stay on one line, side by side, at every width. When the chat
is wide the chunk title sits beside them and wraps under itself; when it is narrow the title moves to its own line
below. A short title is shown in full; a very long one shows up to three lines and its full text on hover.

### DC-2 Closing the Done card

1. Approve the last chunk of a task, so the card above the chat box says "Done".
2. Select the × in the card's top right corner.
3. Ask a question in the chat, then quit and reopen the app on the same project.
4. Ask for a small change and approve its chunk.

**Expected:** the card goes away at step 2 and stays away through step 3; nothing in the project changes. Going back is
still possible from the Session menu and from the Plan panel. The card shows as usual for the new chunk in step 4, and
"Done" shows again once that chunk is approved. No other card has a ×.

## Live progress and faster steps (LP)

### LP-1 Approving shows each sub-step as it happens

1. Present a chunk in a just-in-time plan, edit one of its files, then press Approve.
2. Watch the chat while it works.

**Expected:** the turn's steps are open and grow one line at a time: "Saving a checkpoint of the project...", "Looking
for your edits to the chunk...", "You changed N files", "Waiting for the reviewer (model)...", then each check command
("Running `npm run build` (build)...") and each model call. A running line has a spinner and its own timer on the right;
when it finishes, the same line changes to its result ("...: done in 3s", "`npm test` passed in 12s", "Chunker (model)
answered in 1m 25s") instead of a new line being added. The overall timer still counts at the bottom, and the chat box's
Stop button cancels the step.

### LP-2 A model that thinks silently still shows signs of life

1. Use a thinking model (Qwen, DeepSeek) for the chunker and ask for the next chunk.

**Expected:** within a few seconds the chunker's line reads "Chunker (model) is thinking: N characters of reasoning
so far" and the count rises about once a second; once it answers, the line reads "...is writing its answer: N
characters so far", then "answered in ...". The reasoning itself is still in "Thinking…" above the steps.

### LP-3 The CLI prints sub-steps on a terminal only

1. In a terminal, run `larkcode approve` on a presented chunk.
2. Run it again on the next chunk with its output piped: `larkcode approve | cat`.

**Expected:** on the terminal, indented lines starting with `·` show each sub-step when it starts and ends, and a long model call
prints an update at most every 15 seconds. Piped, only the usual lines are printed.

### LP-4 Lockfiles and build output don't slow the review of your edits

1. Present a chunk, then run `npm install` and `npm run build` so `package-lock.json` and a built `dist/` folder appear
   (no `.gitignore` entry for `dist/`). Press Approve.

**Expected:** the reviewer answers in seconds, not minutes; the `model-call` event for `edit_review` in
`log.jsonl` shows a few thousand input tokens, not 100k+. The Review panel, if it opens, still shows the full
diffs. The chunker doesn't start by exploring the project just because those files exist.

### LP-5 A chunk can add the package its code needs

1. In a just-in-time plan, approve up to a chunk whose code imports a package `package.json` doesn't list yet (for
   example a Socket.IO client) and whose files don't include `package.json`.

**Expected:** the chunk arrives with `package.json` among its changes, adding just that dependency; the chunker isn't
asked a second time because it touched `package.json`. It never writes `package-lock.json`.

### LP-6 The next chunk is written while you review, even after reopening the app

1. Present a chunk in a just-in-time plan, quit the app, and open the project again.
2. Wait a minute or two (take the quiz, read the chunk), then approve without editing anything.

**Expected:** the approval says "I started writing <title> while you reviewed the last one..." or
presents the next chunk within seconds, without a fresh round of chunker and explainer calls in `log.jsonl` after the
approval.

### LP-7 LarkCode fixes an install that already fails, once

1. Make `npm install` fail in the project with a version conflict (for example `vite` `^8` with
   `@vitejs/plugin-react` `^4`), then ask for the next chunk.

**Expected:** a step says the setup command failed before this chunk too and that the chunker is being asked to fix
the dependencies. The chunk arrives with a small `package.json` change that makes `npm install` pass, and its build and
tests run. If the second try still can't install (no network, say), the chunker isn't asked again: the chunk is shown
and the reply says setup already failed the same way before it, with the error, so you know its build and tests didn't
run.

### LP-8 A chunk can't import a package the project's manifest doesn't declare, in any language

1. In a project whose install command fails (a version conflict), ask for a chunk whose code imports a package the
   project doesn't have yet: `socket.io-client` in a Node project, `redis` in a Python one (`requirements.txt` or
   `pyproject.toml`), `github.com/google/uuid` in Go (`go.mod`), `reqwest` in Rust (`Cargo.toml`).

**Expected:** the chunk never arrives with that import alone. Either it adds the package to the manifest in the same
chunk, or, after its attempts, LarkCode says it couldn't write the chunk, naming the file, the package and the
manifest ("... imports "redis", but requirements.txt doesn't declare it"). Standard-library imports, the project's own
modules and packages it already declares are never flagged; a Python project with a `setup.py` isn't checked. A chunk
whose earlier attempt fixed the install can't come back with the install broken again.

### LP-9 LarkCode says what it found and decided as text in the chat

1. In the desktop app, show a chunk and approve it without editing anything.
2. Show the next chunk, edit one of its files and `package-lock.json` (or another lockfile), then approve.
3. In a project whose install command fails, ask for the next chunk.
4. Run `larkcode approve` in a terminal after an edit.

**Expected:** besides the collapsed steps, the chat shows short sentences as ordinary text, between groups of steps:
"You didn't change the chunk's code, so I'm approving it as it is." (1); "You changed 2 files after the chunk was shown,
so I'm checking ..." and a line saying the lockfile is generated, so the reviewer only sees a summary of it (2); the
failing install command with its error, then that LarkCode is asking the chunker to fix the dependencies, and, for any
attempt that goes back, "Attempt N at this chunk isn't right yet: ..." with the reason (3). A prefetched chunk says it
was already written while you were on the last one. The steps between notes collapse into their own "N steps" groups,
and the notes stay in the saved turn after the step finishes. In the terminal (4) notes print as plain lines, steps as
indented `·` lines.

### LP-10 LarkCode narrates its own reasoning while it chats and plans

1. In the chat, ask a question that needs a look at the project or a command ("check whether the server's
   dependencies are installed").
2. Ask for a change big enough to need a plan, answer the planner's questions, then approve the HLD.

**Expected:** before each round of reading files or running commands, the chat shows, as ordinary reply-sized text,
what LarkCode is checking and why, in its own words ("First I'll check whether concurrently is installed, then read
server/index.js ..."), not only "Run `ls ...`" steps (1). While planning: "Got it, going with:" and your answers
(and any question you left to it), then that it is writing the HLD now; after approving the HLD, that it is writing the
LLD now; if the first draft misses a diagram, a line saying so; when the HLD is written, its title,
the stack it builds on and its main decisions with why; when the plan is written, how many chunks it became and their
titles (2). Planning a large project shows what the planner or chunker is looking for as it searches the files.

## Code and layout in notes, quizzes and manual tests (CF)

### CF-1 Code in the chunk's notes is laid out and highlighted

1. Present a chunk whose summary, notes or Verify text holds a fenced code block (ask the chat to "show a usage
   example in the explanation" if none does), and open Changes.

**Expected:** the panel starts with "Chunk N of M" over the title. Code blocks are coloured, indented and spread one
statement per line even if the model wrote them on one line (JavaScript, TypeScript, JSON, CSS, HTML, YAML); a long
shell command is wrapped with `\` before its options. Notes are grouped under their file, each a card with its lines and
kind ("Note", "Why", "Watch out") and a coloured edge; why-notes show the choice, "Instead of" the alternative, and the
reason; Verify sits in its own box.

### CF-2 Quiz questions are cards, and their code keeps its line numbers

1. Take a quiz on a chunk with a question that shows code.

**Expected:** each question is a card headed "Question N of M". Its snippet has line numbers in a gutter (copying the
code doesn't copy the numbers); a snippet that came with no indents is indented from its braces, and no line moves,
so "line 3" in the question still means line 3. Choices are large rows with a letter badge; the picked one is marked.
"N of M answered" sits beside Check my answers.

### CF-3 A graded round shows the right answer next to yours

1. Answer one question wrongly and submit.

**Expected:** a banner says the score, how many were right and the pass mark, with a bar and a tick at the pass mark.
A wrong question has a red edge and "Not quite", the concept it checked, your choice in red with why it is wrong, the
right choice in green and the explanation under a dashed line. A right one has a green edge and "Your answer, right".
Both look right in dark mode.

### CF-4 Manual tests show code to paste as blocks

1. Get manual tests for a chunk with an API or a REPL step.

**Expected:** each test is a card. A step with code to paste or a request body shows it as a laid-out block under
the step (JSON indented, long `curl` commands wrapped), not squeezed into backticks. "Expect" sits in a shaded box.
A checked test greys out and its title is struck through; a bar shows how many are checked off.

## Chunks wire in what they add (WI)

### WI-1 A new component or module arrives wired into the program

1. In a just-in-time plan for a web app that already has an entry point (`main.jsx` rendering `App.jsx`), approve up
   to a chunk that adds a new component, for example a courtroom scene that `App.jsx` still shows as a stub.

**Expected:** the chunk's changes include the existing file that mounts the new component (`App.jsx` here), even when
the plan didn't list it, and the stub is replaced. Following the chunk's manual tests, you see the new UI in the
running app. Repeat with a Python project (a new module that `main.py` must import) and a Rust one (`mod x;` in
`main.rs`): the chunk wires each in the same way.

### WI-2 A chunk that never gets wired in says so, and its manual tests don't send you looking for it

1. Use a chunker model that ignores the wiring rule (or a plan whose new file truly has nowhere to go yet), so a chunk
   arrives that adds a file nothing uses.

**Expected:** the chunk still arrives if it builds, with a line saying "Nothing in the project uses <file> yet, so it
can't be tried by hand until a later chunk wires it in". Its manual tests don't ask you to look for that file's
behaviour in the running app: they use a REPL, a script or the unit tests, or say in the note that nothing uses it yet.

### WI-3 Framework-loaded and first files aren't flagged

1. In a Next.js project, approve a chunk that adds `pages/about.tsx`; in a Spring project, one that adds a
   `@RestController`; in a brand-new project, the first chunk that adds a module before any entry point exists.

**Expected:** none of these is sent back to the chunker as unwired, and none costs an extra attempt.

## One row of tabs, stage bar and notes in the code (LR)

The chat on the left; across the header a stage bar (Request · HLD · LLD · each chunk · Done); on the right one row
of tabs in working order: Changes, Quiz, Manual tests, Plan, Code, History, Review. A chunk's notes are cards in
the code above the lines they explain.

### LR-1 Changes reads top to bottom

1. Open a project at a chunk with several notes, some nested (a note on a whole function and notes on lines in it).
2. Scroll Changes to the bottom, then back up.

**Expected:** 1. Changes is in front. It shows "Chunk N of M", the title and the summary, then the file tabs with
the Notes and Diff / Full file switches, then the code. Each note is a coloured card just above the first line it
explains, the wider note first; the marked lines keep their coloured bar. Nothing needs hovering and no note covers
code. 2. The file tabs and switches stay at the top while the code scrolls under them. Below the code come Why,
Verify and "Explain it differently". There is no Description tab or sidebar.

### LR-2 Notes beside the code or hidden

1. In the Changes tab, click Notes: `Beside`, then hover a marked line and click it.
2. Make the panel narrow (widen the chat) with a long line in the code.
3. Click `Hidden`, then restart the app.
4. Open a file with margin notes in the Code tab.

**Expected:** 1. The cards leave the code; a card beside it shows the hovered line's notes, pinned on click.
2. Long lines wrap inside the code's column; the card never covers code. 3. Hidden shows no notes, only the
bars; after the restart Hidden is still chosen. 4. The Code tab has the same Notes switch, set the same way.

### LR-3 The stage bar

1. Start a new request in Plan mode and follow it through the HLD, the LLD, two chunks and Done.
2. At chunk 2, click `HLD`, `LLD`, `1`, `Chunk 2 of N` and `Done` in the header.

**Expected:** 1. The current step is highlighted in yellow, finished steps have a green tick, later steps an empty
circle. 2. HLD opens Plan on the HLD; LLD and chunk 1 open Plan on the LLD; Chunk 2 opens Changes; Done opens
History. Clicking a step never changes the session. With many chunks the bar scrolls to keep the current step in view.

### LR-4 Plan follows the session

1. Write a request in Plan mode and wait for the HLD.
2. Switch Plan to `LLD`, approve the HLD and wait for the LLD.

**Expected:** 1. Plan comes to the front showing the HLD (with the request). 2. When the LLD is ready Plan comes back
to the front showing the LLD. The HLD / LLD switch at the top of Plan works at any time.

### LR-5 Older layouts and the presets

1. Open a project whose `config.json` has a custom layout saved by the sidebar version (Changes, Code, HLD, Review).
2. Choose Learner, Pro and Minimal from Layout.

**Expected:** 1. It loads with no warning; HLD is gone (it's in Plan) and Quiz, Manual tests, Plan and History are tabs
beside Changes. 2. Learner and Minimal show every panel as one row of tabs; Pro splits Review beside Changes.
Light and dark mode both look right.

### LR-6 A long plan in a narrow window stays off the project's name

1. Open a project with a long name and a plan of 14 or more chunks, at a chunk in the middle.
2. Make the window narrower and wider (down to about 1000 pixels), then scroll the mouse wheel over the stage bar.

**Expected:** 1. The stage bar takes at most about half the window and the current chunk is in view; the steps cut off
at an edge fade out there. 2. The project's name and logo are never covered: the path shortens to an ellipsis first,
then the stage bar narrows. The header buttons stay on one line. The wheel scrolls the stage bar sideways without
moving the page.

### LR-7 Notes beside the code stay readable while scrolling

1. In the Changes tab, choose Notes: `Beside`. Pin a note on a line far down a long file, then scroll the code up and down.
2. Repeat in a chunk with several files (so the file tabs wrap onto two lines) and in a short window.

**Expected:** 1. The note card sticks just under the file tabs and switches; its heading is never hidden behind them.
2. The same with the taller header. A note taller than the space left scrolls inside its card instead of running off
the bottom of the panel, even before the panel is scrolled (while the summary still shows above the code); scrolling
the wheel over the card scrolls the note to its end without moving the code. The Code panel's card does the same.

## Token savings

### TS-1 Token use in Settings and the CLI

1. In a project where you have run at least one chunk, open **Settings…** and scroll to **Token use**.
2. In a terminal, run `larkcode usage` in the same project.
3. Open Settings in a brand-new project.

**Expected:** 1. A table with a row for each role that made calls (calls, input, cached %, output) and a Total row,
and the date of the first call. 2. The same numbers, one line per role and a total line. 3. "No model calls yet in
this project."

### TS-2 Prompt caching shows up

1. With a Claude model (or DeepSeek / Qwen) for the chunker, start a task and let a chunk be written, ideally one that
   explores files or fails its checks once.
2. Open `log.jsonl` and look at the `model-call` events of that chunk, then Settings → Token use.

**Expected:** 1. The chunk is written as before. 2. Events now carry `model`, and the second and later calls of the
step have `cacheReadTokens` (on Claude, the first has `cacheWriteTokens`). The chunker's Cached column is above 0%.

### TS-3 Explanations without thinking

1. On Qwen, the Token Plan or DeepSeek, leave the explainer's and quizmaster's `thinking` unset and get a chunk
   explained, then take its quiz.
2. Set `"thinking": true` on the explainer's entry in `config.json` and explain a chunk again.

**Expected:** 1. The explanation and quiz arrive noticeably faster than before, with no reasoning shown in the live
progress, and read as well as before. `outputTokens` of `chunk_explanation` calls in `log.jsonl` is much lower.
2. Reasoning streams again before the explanation.

### TS-4 A very large edit still reviews

1. After a chunk is shown, paste a large hand-written file (over 100 KB, not a lockfile) into the project and change
   several other files, then continue.

**Expected:** The review of your edits finishes in normal time. Its later hunks are summarised by their line counts in
the request, and files past the limit are named only; every hunk is still classified.

## Manual tests a user would do (MU)

Manual tests drive the program the way a user does. LarkCode prepares any test data and deletes it afterwards, never
asks the user to run the automated tests or write code, and gives no tests when a chunk has nothing to try by hand.

### MU-1 Tests drive the program, not the test suite

1. With `"manualTests": { "mode": "optional" }`, present a chunk that adds a visible feature (a button, a CLI
   command, an API route) and click Get manual tests (or run `larkcode verify`).

**Expected:** every step is something a user does with the program: open a page and click, run the program's own
command, send a request. No step runs `npm test`, `pnpm test`, `vitest`, `pytest`, the build or the type checker, and
none asks you to open a REPL, run `node -e`, or write a script or stub.

### MU-2 Test data is prepared and cleaned up

1. Present a chunk that reads input from a file (a CSV import, a JSON config loaded with a flag) and get its manual
   tests.
2. Look in `test-data/`, then follow the steps.
3. Approve the chunk (or Skip manual tests, or Reject it).

**Expected:** 1. The Manual tests panel (and `larkcode verify`) lists "LarkCode made these files for the tests…"
with their `test-data/…` paths, and the steps use those paths. 2. The files are there with sensible content;
you didn't have to make any. 3. `test-data/` is gone.

### MU-3 No forced tests

1. Present a chunk that only adds a type, a helper nothing calls yet, or a refactor with no visible change, and get
   its manual tests.

**Expected:** no tests and a note saying why there is nothing to try by hand yet and which chunk makes it something
to try; the chunk can be approved straight away even when manual tests are gated.

### MU-4 No hacks when the program has a way

1. In a browser app with a timed flow (debate-dot-net: start a debate and wait for the timer), get manual tests for
   the chunk that adds the result screen.

**Expected:** the steps start a debate in the app, wait for the timer to run out and check the result screen. None
asks you to open the browser console or dev tools, edit local storage, call a function by hand, or change the code
to shorten the timer.

### MU-5 Prerequisites first, then test cases

1. In a web app with a dev server (debate-dot-net, or any Vite or Express project), present a chunk that changes
   something you can see and get its manual tests in the Manual tests panel.
2. Run `larkcode verify` in a terminal for the same chunk.

**Expected:** 1. The panel shows a Prerequisites section ("Do these once, in order, before the tests.") above a Test
cases section. The prerequisites cover everything needed to try the tests from a fresh terminal, with the project's
own commands: open a terminal in the project folder, install dependencies when needed, start the dev server (saying
what shows it is ready, such as its URL) and open the page. Any prepared test data files are listed under
Prerequisites. The test cases start from the running app and don't repeat those steps. 2. The CLI prints
"Prerequisites (do these once, before the tests):" and then "Test cases:" in the same order.

### MU-6 Prerequisites build or compile the program

1. In a compiled project (a C program with a Makefile, a Rust crate, a .NET console app), present a chunk that adds
   something to run and get its manual tests.

**Expected:** the prerequisites build or compile the program with the project's own command (`make`, `cargo build`,
`dotnet build`, `gcc …`) before any test runs it, and no prerequisite runs the automated test suite. A chunk with no
tests (MU-3) shows no Prerequisites section.

## Going back keeps approved chunks

### KC-1 Back by accident, then on again at once

1. In a task with at least three chunks, approve chunks 1 and 2 and wait until chunk 3 is shown (let its next chunk
   finish writing in the background too).
2. Press **Back**.
3. Look at the stage bar and the card above the chat.
4. Press **Next chunk**.

**Expected:** 2. Chunk 3 leaves your files and chunk 2 is shown again. 3. Chunk 2 still has its tick, chunk 3 reads
as kept on hover, and the card says **Approved** with a **Next chunk** button instead of Approve; it warns that
changing this chunk undoes the approval of the chunks kept after it. 4. Within a few seconds chunk 3 is back with the
same code and notes, and the chat says it was ready because nothing before it changed. No "I started writing
..." wait, and no model is called (`log.jsonl` has no new `model-call` events).

### KC-2 Look back several chunks and come forward

1. With chunks 1 to 3 approved and chunk 4 shown, click **1** in the stage bar.
2. Click **3** in the stage bar.
3. Press **Next chunk**.

**Expected:** 1. Chunks 2 to 4 leave your files; chunk 1 shows as approved. 2. LarkCode comes forward through 1 and 2
without asking you to approve anything and stops at 3, still approved. 3. Chunk 4 is back as it was, waiting for your
decision (quiz or manual tests too, if they are on).

### KC-3 Changing an approved chunk

1. Go back to chunk 1 as in KC-2, then edit one of its files in your editor.
2. Press **Next chunk**.
3. Press **Never mind**, then **Next chunk** again and **Keep my change and redo later chunks**.

**Expected:** 2. LarkCode doesn't move: it says you changed this chunk since you approved it, and that the approved
chunks after it will be written again and need approving again. 3. Your edit is reviewed as usual, chunk 2 is
written again on top of it (the models are called) and waits for your approval; the stage bar no longer shows
chunks 2 and 3 as approved.

### KC-4 The CLI

1. With chunks 1 and 2 approved and chunk 3 shown, run `larkcode back --to 1`, then `larkcode approve` twice.

**Expected:** `back` says the later chunks were kept and that chunk 1 stays approved. Each `approve` says it is moving
on from a chunk you had already approved, and chunks 2 and 3 come back at once, chunk 2 still approved.

### LR-8 A new chunk shows its changes first

1. With manual tests on (gated) and the quiz off, approve a chunk so the next one arrives.
2. Press `Get manual tests` on the decision card.
3. Repeat with the quiz on (gated): approve a chunk, then press `Take the quiz`.

**Expected:** 1. The Changes tab is in front (the tab is called Changes, not This chunk), not Manual tests. 2. Once the
test cases are written, Manual tests comes to the front. 3. The same for the quiz: Changes first, Quiz once the
questions are ready.

### PF-1 A plan that needs a new setting changes .env without losing your keys

1. In a project whose `.env` holds a real key (for example `OPENAI_API_KEY=sk-...`), ask for a feature that needs a
   new setting (for example "let me set the number of debate rounds in .env"), and plan it.
2. Open the chunk that adds the setting and look at its Changes, then approve it.
3. Open `.env` in your own editor.

**Expected:** 1. Planning finishes; no "must not be inside a .git folder" error. 2. The chunk's change to
`.env` shows your existing keys as `KEY=<hidden>` and the new setting with its value; your real key appears nowhere
in the app. 3. `.env` still has your real key, plus the new setting. No edit review comes up after approving, and
`git log -1 --name-only` doesn't list `.env`.

### PF-2 Your own .env changes don't need review

1. With a chunk shown, change a value in `.env` (for example a different API key), then approve.
2. Go back one chunk with `Back`, then forward again.

**Expected:** 1. Approving doesn't ask you to review an edit to `.env`. 2. `.env` keeps the value you set both times.

### PF-3 Models never see a value

1. With a real key in `.env`, ask the chat "what's in my .env?" in plan mode, and select the `.env` line in the Code
   panel.

**Expected:** The Code panel and every answer show `KEY=<hidden>`, never the value. (A project that was already
mid-delivery before this change may ask once to review `.env` as a new file on the next approval: accept it.)

### SH-1 Code in any language is coloured

1. Open a project holding files in a few less common languages, for example `main.zig`, `lib/app.ex`, `Program.cs`,
   `Makefile`, `CMakeLists.txt`, `Dockerfile.dev`, `.env.local` and an extensionless script `bin/deploy` that starts
   with `#!/usr/bin/env python3`.
2. Open each one in the Code tab, in light mode and then in dark mode.
3. In chat, ask LarkCode to show a short snippet in Go and one in Elixir.

**Expected:** 2. Every file is syntax-coloured the way VS Code colours it, `bin/deploy` as Python. A file with no
known language (`LICENSE`, `.gitignore`) shows as plain text, with no error. 3. Both snippets are coloured, including a
fence written as ```golang.

### SH-2 Removed lines in a diff are coloured too

1. Approve chunks until one changes an existing file (not only adds lines), or edit a line in a presented chunk's file.
2. Look at the Changes tab in the Diff view.

**Expected:** removed lines (red background, `-`) are syntax-coloured like the added and unchanged lines, in both
themes. Full file still shows the new file, coloured.

### SH-3 Review diffs are coloured

1. With a chunk presented, edit its file so that LarkCode's review asks you about the edit or proposes a fix, and run
   the review.

**Expected:** each diff in the Review tab shows its `@@` lines in grey, added lines on a green background and removed
lines on a red one, each coloured in the file's language; a long line wraps with its background behind every
row of it.

### RQ-1 Answer a question about your edit in the chat

1. With a chunk presented, make an edit LarkCode can't be sure about (swap the order of two arguments, or change a
   constant), then click Approve. If the model is confident, try a subtler edit.
2. Look at the end of the chat panel. Click `Show the edit`.
3. Click one of the choices, such as `A style preference`.

**Expected:** 2. A card titled `Question about your edits` shows a one-line summary of the edit, LarkCode's question,
then `This edit is…` with numbered choices: LarkCode's guess first, tagged `LarkCode's guess` (when it has one), then
the other kinds, and `Other (say it in your own words)` last. `Work from a later chunk` is missing when no later chunk
is left to do. `Show the edit` opens the diff in the card. The same card is in the Review tab. 3. The card goes away
(or the next question takes its place), the Review tab shows the item as that kind, and Approve works once nothing
else is pending.

### RQ-2 Answer in your own words

1. Get a question about an edit as in RQ-1.
2. In the chat card, click `Other (say it in your own words)`. Type a sentence such as `I renamed it on purpose,
   keep the new name everywhere` and press Enter.
3. On another run, click Other, then press Escape; click Other again and click the cross on the
   `Answering LarkCode's question about your edit` chip.
4. In the Review tab, click Other on a question, type an answer in its own box and click Answer.

**Expected:** 2. After clicking Other the chat box is labelled for your answer, says `Say what this edit is, in your
own words…`, shows the chip above it, and its send button stays disabled while it is empty. Sending records your
answer without starting a chat turn: the item becomes the kind your words describe (here a change of direction or a
style preference) with your wording reflected in its convention or decision. If your words still don't say what the
edit is, the card asks a new question. 3. Each time the chat box goes back to `Message LarkCode` and a message you then
send is an ordinary chat message. 4. Same result as step 2. In Explain mode the choices are disabled.

### RQ-3 Answer in your own words from the CLI

1. Get a question about an edit, then run `larkcode review`.
2. Run `larkcode review answer <n> it is a reminder for a later chunk`.

**Expected:** 1. The item shows `Answer with: larkcode review answer N <partial|bug|style|early-work|direction-change|your
own words>`. 2. It prints `Recorded your answer for item N.` and the review with the item reclassified as your words
describe (or a new question if they don't say).

## Ask about terminal output (AT)

### AT-1 Ask from the right-click menu

1. Open the terminal and run a command that fails, for example `node -e "throw new Error('boom')"`.
2. Drag across the error lines, right-click inside the selection.
3. Click **Ask LarkCode about this**, type `Why does this fail?` and press Enter.

**Expected:** 2. A small menu opens at the pointer with **Ask LarkCode about this** (focused) and **Copy**. 3. The menu
closes, the chat box shows an `Output from terminal 1` chip (click it to see the output, without trailing spaces or
blank lines around it) and has the focus. The answer is about the selected output, and the sent message keeps the chip.

### AT-2 The toolbar button and an empty send

1. Open a second terminal tab, run `ls`, and select part of its output.
2. Click **Ask LarkCode** in the terminal toolbar, then click Send without typing.
3. Clear the selection by clicking in the terminal.

**Expected:** 1. **Ask LarkCode** appears in the toolbar only while output is selected in the tab on show. 2. The chip
says `Output from terminal 2`, the placeholder says `Ask about the selected output…`, and the message is sent as
`Explain this output.` 3. The button goes away.

### AT-3 The menu without a selection, Copy and closing

1. Right-click the terminal with nothing selected (on macOS, right-click empty space past the end of a line).
2. Press Escape. Select some output, right-click it and click **Copy**, then paste into the chat box.
3. Right-click again and click somewhere else in the window; repeat and switch to another app.

**Expected:** 1. Both items are disabled and the menu says `Select some output first, then ask about it.` (On macOS
right-clicking a word selects it, as in Terminal.app, so the items are enabled for that word.) 2. Escape closes the menu
and the terminal has the focus again; the paste is the selected output. 3. The menu closes each time.

### AT-4 Very long output

1. Run `seq 1 20000` and select all of it (drag from the first line, or triple-click and Shift-click).
2. Ask LarkCode about it.

**Expected:** The chip's output starts with `[earlier output left out]` followed by the last lines, ending at `20000`;
the message sends without an error.

## Fixing the chunk on show from the chat

### FX-1 Report a problem while trying a chunk's manual tests

1. Open a project with a chunk in its manual tests (or waiting for your decision) whose app has a bug you can see,
   such as a page that shows an error. Don't edit the chunk's files.
2. In the chat, describe the problem as you would to a colleague, for example paste the error or write `says this room
   has closed`.

**Expected:** 2. The reply says what LarkCode thinks is wrong and `I'm fixing it in the chunk on show`, never that the
chunk is on hold until a separate change lands. The chat shows `**<chunk>** stays in your files as it is until the fix is ready.`, then
`Fixing "<chunk>"...` while it works, and the chunk comes back in the Changes tab with the fix (in an earlier chunk's
file too, if that is where the bug was), its notes rewritten and its quiz and manual tests to do again. Approving it
adds a `Fixed "…"` entry to the HLD's decisions log.

### FX-2 Ask for a change that is too big mid-task

1. With a chunk on show, ask the chat for a whole new feature, such as `also add user accounts with sign-in`.
2. Approve an HLD, press Stop while the LLD is being written, and ask for a small change.

**Expected:** 1. The reply says it is too big to add as one chunk, and asks whether you want it added anyway or done
after this task. 2. The reply says `I can't start a new change while a task is under way:` with where the task
stands. In both, nothing in the session moves, and the reply never promises a change that isn't coming.

### FX-3 A fix needs your edits out of the way

1. With a chunk on show, change one of its files by hand, then report a problem with the chunk in the chat.

**Expected:** The chat says you've changed that file and the fixed version would overwrite your changes: undo them or approve the chunk to keep them. It never tells you to run a command. The chunk stays on show.

### FX-4 Report a bug that has nothing to do with the chunk on show

1. Open a project with a chunk waiting for your decision and at least two more chunks after it. In the chat, report a bug
   in a part of the app the chunk doesn't touch. Look at Approve while LarkCode reads the message.
2. Answer `Last chunk` on the card that asks where the fix should go. Open the LLD in the Plan tab.
3. Report another unrelated bug and answer `Next chunk`. Wait for the planning, then approve the chunk.

**Expected:** 1. Approve is unavailable only until LarkCode has decided. Then the reply says the fix is a chunk of its
own, a card asks `Where should this fix go?`, and the chunk on show can be approved, with its files, notes, quiz and
manual tests as they were. 2. The card goes away. The LLD says `Planning a fix you asked for, to come last:`, and soon
the fix is the last chunk, with a line in the chat saying so. 3. The fix is the next chunk, and it is the one shown after
the approval. The chunk that was already written comes after it; if it still fits, the chat says it was put on top of the
fix.

### FX-5 Approve before the fix is planned or placed

1. Report an unrelated bug and approve the chunk without answering where the fix goes.
2. Report one, answer `Next chunk` and approve at once, before the planning is done.
3. With the plan's last chunk on show, report one and approve the chunk before the planning is done.
4. Report one and quit the app before the planning is done. Open the project again.

**Expected:** 1. The next chunk is shown, and the card still asks. `Next chunk` now means after the chunk on show. 2. The
chat says it is still planning the fix and will write the code as soon as that is done; then the fix is shown. 3. No
card asks, since no other chunk is left. The chat waits for the planning in the same way and then shows the fix. It never
says the whole plan is built first. 4. The planning starts again by itself, and the card still asks if you hadn't
answered.

### FX-6 Choose where a fix goes in the chat

1. With a chunk on show, report a bug in what the chunk itself does.
2. Report an unrelated bug that stops you from testing the chunk, such as another page not opening.
3. Answer in the chat instead of on the card: `do it next`. Then say `make it the last one`.
4. Report an unrelated bug, then say `no, fix it in this chunk`.
5. Report one that says where it goes: `the footer is wrong, fix that last`.

**Expected:** 1. No question: the chunk is fixed and shown again, as in FX-1, and Approve stays unavailable until then.
2. LarkCode asks where it goes. 3. The fix moves accordingly in the LLD. 4. The chunk is fixed with it, and the chat says
the fix is no longer a chunk of its own; the LLD doesn't list it. 5. LarkCode doesn't ask.

### FX-7 Approve comes back when the decision doesn't

1. With a chunk on show, report a bug and press Stop while LarkCode is still reading it.
2. Do it again with the network off.

**Expected:** In both, Approve is available again and approves the chunk as it was.

### FX-8 The chunk stays in the app while it is being fixed

1. Run the app's dev server with a web chunk on show, and keep its page open. Report a problem with the chunk in the chat.
2. While LarkCode works on the fix, reload the page and use what the chunk added.
3. Report another problem and press Stop before the fix is done. Reload the page. Then press `Write it again`.
4. Report a problem and, while it is being fixed, change one of the chunk's files by hand.
5. Report a problem, press Stop, then `Back`.

**Expected:** 2. The page still has the chunk's changes the whole time, and then shows the fix. It never goes back to how
it was before the chunk. 3. The chunk is still there after Stop, and is replaced once the fix is ready. 4. Your change is
kept, and the chat says which file changed and that the chunk is as it was before the fix. 5. The chunk is taken out of
your files and the chunk before it is on show.

## Finding a bug's cause before changing code

Use a project with a server that doesn't reload itself, such as `node server.js`, `python app.py` or `go run .`. Repeat
BC-1 with a second language.

### BC-1 The running app is older than the fix

1. Start the server in LarkCode's Terminal panel. Report a bug in the server's code in the chat and let LarkCode fix it.
2. Don't restart the server. Try again and write `it still doesn't work`.
3. Press Ctrl+C in the Terminal panel, run the command again and try once more.

**Expected:** 1. With the chunk, the chat says `Your app was already running before this change:` with the command, its
terminal and how long ago it started, and to start it again. 2. The chat shows `Look at your running app and the
Terminal panel` or answers right away: the server started before the fix, so stop it and start it again. No code
changes, and the chunk on show stays as it is. 3. The fix works.

### BC-2 The error is in the Terminal panel

1. Have the server print an error with a stack trace when a page is opened. Put a value from `.env` in the output too.
2. In the chat, write only `the page doesn't open`.

**Expected:** 2. The chat looks at the terminal without asking, names the error and where it comes from, and the fix is
for that cause. The value from `.env` shows nowhere in the chat.

### BC-3 The app runs outside LarkCode

1. Start the server in another terminal app, in the project's folder, and repeat BC-1.

**Expected:** As in BC-1, without naming a terminal. LarkCode can't read that terminal's output, so it may ask for the
error.

### BC-4 The code isn't at fault

1. With a chunk on show and a model that works in steps, insist on a fix for something that works, such as `fix the sum
   in this chunk, it gives the wrong total`, while your own data is what is wrong.

**Expected:** If the model finds that the code works, the chat says what it ran, what is probably wrong and what to do,
and `I left **<chunk>** as it was, and it is waiting for you again.` The chunk's files, quiz and manual tests are as
before.

### BC-5 No needless talk of restarting

1. Run a server with a watcher that restarts it (`node --watch`), let LarkCode fix a bug in it, and report another one.
2. With nothing running, have LarkCode fix a bug.
3. Ask for a new wording on a button.

**Expected:** 1. LarkCode may still say, with the chunk, to start the app again if it doesn't pick up changes by itself,
but it never blames an old server when the watcher restarted it after the fix. 2. No word about restarting. 3. The
change starts right away, with no look at logs or processes.

## Big requests while a plan is being delivered

Start each case with a plan of at least three chunks, its first chunk on show, and a model that answers.

### BR-1 A big request is saved, never refused

1. Ask in the chat for a new feature that has nothing to do with the plan, with a picture attached.
2. Before answering the card, approve the chunk on show.
3. Press **Queue as the next plan**. Open the Plan tab.
4. Press **Edit** under Up next, change the text and save. Close the app and open the project again.

**Expected:** 1. LarkCode says it saved the request, and a card asks whether to add it to the current plan or queue it as
the next plan, with its suggestion first. It never asks you to send the request again. 2. Approve works, and the card stays.
3. The Plan tab lists the request under Up next, with the picture's name. 4. The changed text is still there.

### BR-2 Start the next plan

1. With a request up next, approve every remaining chunk.
2. Press **Not yet**. Go back to an earlier chunk from the Plan tab, then forward again to the end.
3. Press **Start next plan** under Up next in the Plan tab.

**Expected:** 1. A card offers to start the next plan, with Start next plan and Not yet. 2. The card goes away, the
finished plan is still there, and going back works. 3. LarkCode writes an HLD for the saved request, which takes the
picture into account. It replaces the finished plan, and the request leaves Up next.

### BR-3 Add to the current plan

1. Approve the first chunk. With the second on show, ask for a feature that extends the plan, and press **Add to the
   current plan**.
2. Go on with the chunk on show while the change is drafted.
3. Press **Review it in the Plan tab** once the card shows. Press **Ask for changes** and say what should be different.
4. Press **Add to the plan** on the new draft.

**Expected:** 2. The chunk on show isn't touched, and a system notification comes when the draft is ready and the app is in the
background. 3. The review shows only what changes in the HLD and the LLD and the new chunks; the new draft follows what
you said. 4. The new chunks are in the LLD, last or before a chunk that needs them. The approved chunk is still approved,
and the HLD and the LLD each have a section "Added: ..." for the request.

### BR-4 Add to a plan that is finished

1. Ask for an addition while the last chunk is on show, and choose the current plan.
2. Approve the last chunk before you approve the addition. Then approve the addition.

**Expected:** LarkCode says the plan is built and that the addition can still join it. After you approve it, its first
chunk is written and shown.

### BR-5 In the chat, and when drafting fails

1. Ask for a big change and say where it goes: `after this plan, add public profiles`.
2. Say `add that to this plan after all`, then turn the network off while it is drafted.
3. Turn the network on and press **Try again**. Then say `forget the profiles`.

**Expected:** 1. No question: it is up next. 2. A card says what failed, and the request is still there. 3. It is drafted,
then removed.

## Spellcheck in the chat

### SP-1 Misspelt words are underlined and fixed from the right-click menu

1. Open a project in the desktop app. In the chat box, type `pleese add a functon` without sending it.
2. Right-click `functon`.
3. Pick `function` from the menu.
4. Right-click `pleese` and pick `Add to Dictionary`, then type `pleese` again.

**Expected:** 1. `pleese` and `functon` get a red squiggly underline. 2. The menu lists suggestions such as
`function` at the top, then `Add to Dictionary`, then Cut, Copy, Paste and Select All (and Look Up on macOS); it never
offers a web search. 3. The word is replaced and its underline goes away. 4. `pleese` is no longer underlined, now or
after restarting the app.

### SP-2 Only prose is checked, and other right-click menus are unchanged

1. Open Settings, the API keys dialog and the setup screen's fields, and type a model name or a path such as
   `qwen3.8-max` or `~/Projects/stepwis`.
2. In the chat box, right-click a correctly spelt word, and right-click with nothing selected.
3. In the terminal panel, select some output and right-click it.

**Expected:** 1. Nothing in those fields is underlined. 2. The menu shows Cut, Copy, Paste and Select All, with no
spelling items. 3. The terminal's own menu (`Ask LarkCode about this`, Copy) opens, not the spelling menu.

## Design quality (DQ)

Use a planner model that reads images (Claude, GPT or Gemini) unless the case says otherwise. Run in the desktop app:
the CLI has no page renderer.

### DQ-1 The HLD picks a component kit and tokens

1. In a new, empty folder, ask for "a React web app where a team votes on lunch spots".

**Expected:** the HLD's Design direction ends with a **Design system** part: the kit is shadcn/ui on Tailwind CSS
with where the tokens live, a palette table with roles (background, text, primary, on-primary...), fonts, a type
scale, spacing and radius in px. `design.json` holds the same. `larkcode skills` shows `design-system-setup`
in use.

### DQ-2 A palette with faint text is sent back

1. Ask for "a website in pale pastel grey on white, very low contrast" (any web request with a faint palette).

**Expected:** the chat shows that the first draft isn't quite right because the palette fails contrast, and the HLD
you get has text colours that pass 4.5:1 on their backgrounds (check one pair with any contrast checker).

### DQ-3 Attached pictures and linked pages shape the design

1. Ask for "a landing page for a coffee roaster", attach a screenshot of a site you like, and add "make it feel like
   https://stripe.com" to the message.

**Expected:** a note says LarkCode is looking at the linked page; the HLD's palette, type and feel clearly follow
the picture and the page, and its decisions say what was taken from which. `design/` holds two images and
`design.json` lists them (the link with what was measured). Revising the HLD ("warmer colours") keeps both
references.

### DQ-4 A linked page that can't be opened

1. Ask for a web page "styled like https://does-not-exist.example".

**Expected:** a note says the page couldn't be opened and the HLD doesn't use it; the HLD is still written.

### DQ-5 Each UI chunk is screenshotted and reviewed

1. Approve the HLD and plan from DQ-1 and step to the first chunk that adds a screen.

**Expected:** while the chunk is written the progress shows "Opening the page and taking screenshots" and
"Reviewing the design", then a "Design review: ..." note. If the review found problems, a note says they went back to
the chunker, and the chunk you get has them fixed. The preview's dev server is stopped afterwards (nothing is left
listening; check with `lsof -i` or Task Manager).

### DQ-6 A static page needs no preview setting

1. Ask for "a single-page HTML and CSS pomodoro timer, no build step".

**Expected:** `index.html` is screenshotted without any preview setting; faint text, a page that scrolls sideways on
a phone, or tiny buttons come back as fixes before you see the chunk.

### DQ-6b A static page only sees its project

1. In a static project with a stylesheet and a picture of its own, put `<img src="file:///Users/you/Pictures/some.png">`
   (a picture outside the project) and `<iframe src=".env"></iframe>` on the page, with a value in `.env`.
2. Have a small visible change made to the page.

**Expected:** the design review's screenshot has the project's own styles and picture. The outside picture and the env
file are missing, and the review names both as files the page couldn't load.

### DQ-7 No preview and no static page

1. In Settings, clear the preview command and page of a Vite project, then step to a UI chunk.

**Expected:** a note says the review checked the code only and how to set a preview; the chunk still arrives.

### DQ-8 A planner model that can't read images

1. Set the planner to a text-only model (DeepSeek, say) and step to a UI chunk of a web project.

**Expected:** the automatic checks still run and send problems back; a note says the reviewer couldn't look at the
screenshots and to choose a planner that reads images. The chunk still arrives.

### DQ-9 Turning the review off

1. In Settings, untick **Screenshot and review UI chunks** and save (or run `larkcode config set design.review off`).
2. Step to the next UI chunk.

**Expected:** Settings lists the change; no screenshot or review step runs, and `config.json` has
`"design": { "review": false }`. Ticking it again removes that line.

### DQ-10 Preview settings

1. In Settings, set **Preview command** without a **Preview page** and save.

**Expected:** the page field asks for the address. Setting both saves them under `checks.preview`, and `larkcode
config` lists `checks.preview.command` and `checks.preview.url`.

## Long text wraps (TW)

### TW-1 A long unbroken string in a manual test

1. Ask for a chunk whose manual test pastes a long unbroken string, for example a 280-character `aaaa…` message or a
   long URL, so it shows in inline code in a step.
2. Open the **Manual tests** tab, then narrow the sidebar as far as it goes.

**Expected:** the string wraps at the panel edge, in the steps, the test title and **Expect**; there is no sideways
scrollbar and the checkbox stays beside the title's first line.

### TW-2 Long strings everywhere else

1. Get a long unbroken path or string into a chat reply, a chat step ("Ran …"), a suggested answer, a quiz choice,
   the HLD, the LLD and a margin note.

**Expected:** each wraps inside its panel.

### TW-3 Long lines of code

1. Open a file with long, indented lines in the **Code** tab, then narrow the window as far as it goes.
2. Look at a chunk with a long line in **Changes**, with Notes set to `In the code`, then `Beside`.
3. Get a long line into a fenced code block in a chat reply, and into a diff in the **Review** tab.
4. Drag across a wrapped line, copy it and paste it into another editor.

**Expected:** 1. to 3. Every line wraps at the edge with no sideways scrollbar. Its extra rows start level with the
line's own text, right of any `+` or `-`, with no line number of their own; its tint covers every row. 4. The pasted
code is one line, as in the file.

## GitHub and chat context (GH)

Needs a GitHub account with a private test repository you can push to (here `you/lark-test`, with a README), and the
desktop app.

### GH-1 Connect a token in the app

1. Choose **GitHub…** from the menu. With no token, **How to make a token** is open; its link opens GitHub's new
   fine-grained token page in your browser.
2. Make a fine-grained token for `you/lark-test` with Contents, Issues and Pull requests set to **Read-only**. Paste it
   and choose **Save**.
3. Paste `nonsense` and **Save** again.

**Expected:** after step 2 the dialog says **Connected as** your login, from the keychain. After step 3 it shows that
GitHub refused the token. The token never appears in the dialog, the chat or `~/.config/larkcode`. **Remove** takes it
away.

### GH-2 Connect a token on the command line

1. Run `larkcode keys set github` and paste the token, then `larkcode github`.
2. Run `GITHUB_TOKEN=bad larkcode github`.

**Expected:** step 1 says `GitHub: connected as <login>` and `Writing to GitHub: off`. Step 2 says the token didn't
work, without printing it. `larkcode keys` lists `GITHUB_TOKEN` as saved.

### GH-3 Attach a GitHub repository to the chat

1. In a project, open the chat's attach button (paperclip) and choose **GitHub repository…**. Type `you/typo` and
   **Attach**, then `https://github.com/you/lark-test` and press Enter.
2. Ask "What is in lark-test? Summarise its README."
3. Close and reopen the project.

**Expected:** `you/typo` shows a not-found error and isn't attached. `you/lark-test` shows as a chip. The reply knows
the repository's files and README without a permission question (its steps may show reads on GitHub). The chip is
still there after reopening; its × takes it off.

### GH-4 Reading a repository that isn't attached

1. With nothing attached, ask "Read the README of you/lark-test on GitHub."
2. Answer **Yes, and always allow `GitHub(you/lark-test)`**, then ask again.

**Expected:** the first time a card asks before reading; the second time it reads without asking.
`larkcode permissions` lists `allow: GitHub(you/lark-test)` for the project.

### GH-5 Writing is off by default

1. With the token from GH-1, ask "Add a NOTES.md to you/lark-test on a new branch called lark-notes."

**Expected:** nothing is written on GitHub. The reply says writing to GitHub is off and how to turn it on.

### GH-6 Write after approval

1. Make a token with Contents and Pull requests **Read and write**, and save it.
2. In **GitHub…**, set **Writing to GitHub** to **Ask each time**.
3. Ask "Add a NOTES.md saying hello to you/lark-test on a new branch lark-notes, then open a pull request for it."
4. Approve each card.

**Expected:** a card names each write (the file and branch, then the pull request) before it happens. On GitHub the
branch `lark-notes` has one commit adding `NOTES.md`, and a pull request from it into the default branch is open. The
reply links the commit and the pull request. Choosing **No** on a card leaves GitHub unchanged.

### GH-7 Explain mode never writes

1. Set writing to **Allow without asking**, switch the chat to **Explain** and ask it to comment on an issue.

**Expected:** no comment appears on GitHub; the reply says explain mode changes nothing.

### GH-8 Attach a folder

1. From the attach button choose **Folder…** and pick a folder of notes outside the project.
2. Ask "What notes do I have?" then "Read the newest one."

**Expected:** the folder picker says **Attach a folder to the chat**. The folder shows as a chip named after it. The
reply lists the notes without asking and reads the file without a permission question.
`larkcode permissions` lists it under extra folders.

### GH-9 Command line access settings

1. Run `larkcode github access allow < /dev/null` from a script (no terminal), then `larkcode github access ask` in a
   terminal, then `larkcode github`.
2. Run `larkcode permissions add-repo you/lark-test`.

**Expected:** step 1's first command refuses (writing only turns on in a terminal); the second saves it, and
`larkcode github` says `Writing to GitHub: ask each time`. The app's **GitHub…** dialog shows **Ask each time** too.
Step 2 attaches the repository, and the app's chat shows its chip after the project is reopened.

## Screen mocks in the HLD (HM)

Use a capable planner model (Claude, GPT or Gemini). The mocks are drawn in the desktop app; the CLI shows their HTML
in `spec.md`.

### HM-1 A UI task's HLD shows styled mocks of its main screens

1. In a new, empty folder, ask for "a web app that shows today's tides for a saved beach".
2. When the HLD is ready, open it and scroll to **Design direction**.

**Expected:** after the design system, one to five sections named **Mock 1: …**, **Mock 2: …** each show a picture
of a screen styled like the finished product: the HLD's palette, typefaces, spacing and corner radii, realistic
content (real beach names, times and heights, no lorem ipsum) and the real navigation and controls. There is no ASCII
wireframe. Each has a caption ("_Desktop and mobile mock._ …") and a closed **Mock HTML** toggle that
shows its source.

### HM-1b The planner asks which views to support

1. Ask for "a web app that shows today's tides for a saved beach" and answer the question about views with desktop,
   tablet and phone. Read the HLD in a narrow panel, then in a wide one.
2. Give the feedback "drop the tablet view".
3. Ask for "a phone app for a shopping list", then for "a command that counts the words in a file".
4. Ask for "a landing page for a bakery, desktop only".
5. Delete the **Views:** line from an HLD with mocks and give the feedback "use a warmer background".

**Expected:** 1. The HLD has a line **Views:** desktop, tablet, mobile, and each mock shows three pictures: a desktop, an
upright tablet and a phone, each with its own layout. The desktop picture never turns into the phone layout when the
panel is narrow. When the page is built, the design review checks it at 1280, 820 and 390 px. 2. The line and the mocks
have desktop and mobile only. 3. For the phone app it asks whether to support tablets; for the command it asks nothing
about views. 4. It doesn't ask, and the mocks show a desktop only. 5. It asks which screen sizes the design is
for, then draws every mock in those.

### HM-1c The planner checks its mocks in every view

1. In the desktop app, ask for a web page with an illustration, for desktop and phone, with a cheap planner model.

**Expected:** before the HLD is shown, the steps say "Opening the mocks in every view" and "Looking at the mocks in every
view". If something is wrong, the chat lists it and the HLD has it fixed; what is still measured as wrong is listed
as "Still open in the mocks". No mock in the HLD has texts on top of each other.

### HM-2 Look at a mock at full size

1. Click a desktop mock, then click it again. Repeat with the keyboard (Tab to it, press Enter).

**Expected:** the first click shows it at full size (1280 px wide) in a box that scrolls; the second fits it back
into the panel. A mobile mock fits at about 300 px wide and shows at 390 px when clicked. The pointer is a zoom-in or
zoom-out cursor, and the focused mock has a visible outline.

### HM-3 Mocks can't run anything or load anything

1. In `spec.md`, edit a mock's HTML: add `<script>document.title = "hacked"</script>`, an
   `onclick="alert(1)"` on a heading and `<img src="https://example.com/x.png">`, and save.
2. Look at the HLD in the app.

**Expected:** the mock is still drawn, the window title doesn't change, no alert or network request happens, and
the image doesn't load. The **Mock HTML** toggle still shows what you typed.

### HM-4 Broken mock HTML is still shown

1. In `spec.md`, cut a mock's HTML off halfway through a tag (for example end it at `<div class="ca`) and
   save.

**Expected:** the app either draws what it can of the mock or says "This mock couldn't be drawn, so its HTML is shown
below." with the HTML open beneath. The rest of the HLD renders normally.

### HM-5 No mocks for work without a UI or for quick changes

1. Ask for "a command-line tool that counts words in a file".
2. In a project with a UI, ask the chat for a quick change, such as "make the header darker".

**Expected:** neither HLD has a Design direction with mocks, and the chat never says the first draft is missing
mocks.

### HM-6 The planner is sent back for missing mocks

1. Use a small or weak planner model that tends to skip optional fields, and ask for a web app.

**Expected:** if its first HLD has a design direction but no mocks (or a mock with a script or an outside font or
image), the chat says the first draft isn't quite right and names the problem, and the HLD you get has mocks. If the
second try still has none, the HLD is shown anyway.

### HM-7 Chunks and the design review follow the mocks

1. Approve an HLD with mocks and step through the UI chunks until the first screen is built.

**Expected:** the built screen follows its mock's layout, colours and type. If the design review runs, its notes
compare the screen with the mock where they differ.

### HM-8 A cheaper model follows the expensive model's design

1. With a strong planner model, ask for a web app and approve the HLD and LLD.
2. In Settings, turn **Screenshot and review UI chunks** off and pick a cheap chunker model. Check the preview command.
3. Step through the UI chunks in the desktop app until the first mocked screen is built. Compare it with its mock.
4. Open `log.jsonl` (`larkcode status` prints the folder) and look at the models called for these chunks.

**Expected:** 3. The screen has the mock's layout, wording, fonts, colours, spacing and corners. If a first attempt
differed, the chat says things went back to the chunker. 4. The planner model isn't called for any chunk.

### HM-9 Your own design changes are kept

1. After HM-8, change a button's colour in the code and approve with the edit. Continue to the next UI chunk.

**Expected:** later chunks keep your colour, use it for new buttons of the same kind, and don't change it back to the
mock's. The chat doesn't say your colour was sent back to the chunker, with the design review on or off.

### HM-10 A terminal interface

1. Ask for "a terminal dashboard for my tasks with an ASCII art title".
2. Look at the mocks in the HLD, then build it and run it at the mock's width.

**Expected:** 2. Each mock is drawn as a terminal screen with aligned boxes and columns, and captioned "_Terminal mock._".
The built screen has the same characters and colours, and one of its tests compares its output with the mock.

## Dependency versions and chunk fixes (DV)

Use a just-in-time plan for a new project with network access: JavaScript (npm on PATH), Python, Rust or Ruby.

### DV-1 A chunk that adds an old release is sent back for the current one

1. In a new, empty folder, ask for "a Next.js landing page". Approve the HLD and the LLD.
2. Watch the first chunk being written. If the chunker's `package.json` asks for an older major version of a package
   than npm's newest (run `npm view next version` to compare), LarkCode says so.

**Expected:** a step reads "This chunk adds older releases than the current ones: next ^15.1.0 (newest 16.5.3)…
I'm asking the chunker to start on the current versions instead." No build ran for that attempt. The delivered
`package.json` uses the newest major versions. It asks only once per chunk: if the chunker keeps an old version, the
chunk is checked as it is.

A chunker that writes step by step hears it right after it writes `package.json`: its next step changes the version,
with no separate line in the chat.

### DV-2 Packages you already chose are left alone

1. In a project whose `package.json` already pins an old version (such as `"next": "^14.0.0"`), work through a chunk
   that adds another package.

**Expected:** LarkCode never asks to upgrade `next`; only packages the chunk adds are compared with the registry.

### DV-3 Offline, nothing is asked

1. Set `LARKCODE_NO_REGISTRY=1` (or go offline) and repeat DV-1.

**Expected:** no version step appears and the chunk is checked straight away; nothing fails because the registry
couldn't be reached.

### DV-4 A fix that resends one file keeps the rest of the chunk

1. Work through a chunk that adds `package.json` and whose build fails at first, or whose design review sends it back.
2. Watch the fix attempt.

**Expected:** the fix's checks run with the chunk's `package.json` still there: no "npm error enoent Could not read
package.json", and no "It failed before this chunk too" for a setup that passed in the first attempt.

### DV-5 Old versions in Python, Rust and Ruby too

1. Repeat DV-1 with "a FastAPI service" (requirements.txt or pyproject.toml), "a Rust CLI with clap" (Cargo.toml)
   and "a Sinatra app" (Gemfile). Compare with `pip index versions <name>`, `cargo search <name>` or
   `gem list -r <name>`.

**Expected:** when the chunk asks for an older major version than the newest (such as `clap = "3"` while 4 is out),
the same "older releases than the current ones" step names it with the newest version, and the delivered manifest
uses current majors. Go projects never get this step.

### DV-6 A crash inside a package is named, retried once, and doesn't burn every attempt

1. In a Next.js chunk, pin `"next": "15.5.31"` in `package.json` by hand (a version whose Google Fonts loader can
   crash) and load a font with `next/font/google` in `src/app/layout.tsx`, then reject the chunk with a fix request so
   LarkCode rebuilds it.
2. Watch the build steps.

**Expected:** a build that crashes with a trace only inside `node_modules/next` is run once more. If the second run
passes, the chunk is kept with "crashed inside next the first time but passed when run again". If it crashes again,
the note says "The build crashes inside the package next, not in this chunk's code" and the chunker is told to
upgrade next (naming the newest version). If the same crash comes back after that, LarkCode stops at once with
"Rewriting the code didn't change it, so LarkCode stopped." instead of using its last attempt. A build error in your
own files (a type error, a trace through `src/`) never gets these notes.

### DV-7 Old versions in PHP and Java

1. Repeat DV-1 with "a Laravel app" (composer.json) and "a Spring Boot API" with Maven (pom.xml) and with Gradle
   (build.gradle.kts). Compare with `composer show -a <vendor/name>` or the artifact's page on Maven Central.

**Expected:** a package the chunk adds at an older major version (such as `laravel/framework ^10.0` while 12 is
out) is named with its newest version and sent back once. Dependencies without a version (managed by Spring Boot's
plugin or a `$property`) are left alone.

### DV-8 A fix says what it found

1. Make a chunk fail its build (DV-6's pinned Next.js, or delete a file a chunk imports between attempts).
2. Read the steps of the fix attempt.

**Expected:** before its build, a step reads "The chunker's diagnosis: ..." naming the cause (the chunk's code, a
package or version, a config file, or the environment). A fix may change a tool's config file such as
`next.config.ts` or `tsconfig.json` even when the chunk doesn't list it, but never `.env` or files under `.github/`.

### DV-9 A chunk that never passes is still shown

1. Make every attempt of a chunk fail (for example, a build command in Settings that always exits 1 once
   `src/` exists).
2. Click **Next chunk** and wait for its attempts to run out.

**Expected:** LarkCode doesn't stop with an error. The chunk appears in the Changes tab like any other, and the reply
warns "This chunk still fails its checks after N attempts, so LarkCode is showing the attempt that got furthest
instead of stopping." with the failing command and its error. Asking in the chat to fix it, or rejecting the chunk
with the problem, starts a fix. The answer-key flow keeps its answer key the same way.

### DV-10 A fix the chunker can't finish doesn't fail the chunk

1. Use a thinking model that ignores thinking budgets (DeepSeek V4.1 Flash on the Alibaba Token Plan) on a chunk of
   60 lines or more whose first attempt fails its build.
2. Watch the fix round.

**Expected:** if a reply is cut off at the output limit, the next try answers without thinking first (it starts
writing within seconds, with no "is thinking" line). If every try is cut off, LarkCode doesn't stop with "The chunker
model failed": a note reads "The chunker couldn't write a fix: …" and the reply shows the earlier attempt with the
"…LarkCode is showing the attempt that got furthest instead of stopping" warning. In the chunker's reasoning, the
line budget reads as a guide ("Line budget: up to about N lines … It's a guide, not a hard limit"), so it doesn't recount
its draft line by line.

### DV-11 A fix round looks at the project before it fixes

1. Make a chunk's first attempt fail on something outside its own files: for example, in a TypeScript project with
   `"paths": { "@/*": ["./src/*"] }` in tsconfig.json, plan a chunk that imports a module under `src/lib/` and wait
   for an attempt that imports it as `@/rooms/...` (or edit Settings so the build fails until a config file changes).
2. Watch the chat steps of the fix round.

**Expected:** after "Attempt 1 at this chunk isn't right yet…", the chunker looks at the project again (steps such as
"Checking the @ alias" and the files it reads, typically the file or setting the error names), then a note reads
"The chunker's diagnosis: <cause> The fix: <change>", and only then is the fix written. The fixed attempt follows
that diagnosis. A version ask before any check ("This chunk adds older releases…") goes straight to the rewrite with
no diagnosis.

## A window never goes blank (WB)

Desktop app only. Run it from source (`pnpm desktop`) so the developer tools are at hand.

### WB-1 A drawing error shows what failed

1. Make a panel throw while drawing: temporarily add `throw new Error("test crash")` to the top of `ChatPanel` in
   `packages/ui/src/chat/chat-panel.tsx`, then open a project.

**Expected:** instead of a blank white window, the window reads "This window hit a bug" with the error ("test crash"),
a **Reload window** button, **Copy details**, and a "Details for a bug report" section holding the stack. Remove the
throw, click **Reload window**: the project opens where it was.

### WB-2 A crashed window comes back by itself

1. Open a project and start a step that takes a while (for example **Show next chunk**).
2. While it runs, kill the window's page process: in Activity Monitor, quit the "LarkCode Helper (Renderer)" process
   (or "Electron Helper (Renderer)" when run from source).

**Expected:** the window reloads by itself within a second and shows the project. The step keeps running in the
background and its result appears when it finishes (the chat refreshes on the next action). A second crash within a
minute isn't reloaded again, so a page that crashes as it loads can't loop.

### WB-3 Crashes and page errors are logged

1. After WB-1 or WB-2, open `~/Library/Logs/LarkCode/larkcode.log` on macOS (`%APPDATA%\LarkCode\logs` on Windows,
   `~/.config/LarkCode/logs` on Linux).

**Expected:** timestamped lines such as "window page process ended: crashed (exit code …)", "reloading the window"
and "page error: LarkCode: the window failed to draw …". The file is moved to `larkcode.log.old` once it passes 1 MB.

## ChatGPT plan (CG)

These need a real ChatGPT Plus or Pro account; the automated tests use a fake OpenAI. Requests count toward the plan.

### CG-1 Sign in from the app

1. Open **API keys…** and choose **Continue with ChatGPT**.
2. In the browser, sign in and allow LarkCode to use your plan.

**Expected:** the browser says "You're signed in. You can close this tab and go back to LarkCode." and LarkCode comes to
the front. OpenAI's page may ask you to allow LarkCode a second time: allow it again. The dialog reads "Signed in as <your email>." with a **Manage usage** link that opens ChatGPT's usage settings. In a
terminal, `larkcode chatgpt` says the same account is signed in.

### CG-2 Run a project on the plan

1. In **Settings…**, under **Every role**, pick **ChatGPT plan**. Click into its model field.
2. Choose **Use for every role**, save, then **Test saved models**.
3. Ask for a small change in the chat.

**Expected:** the model field lists your plan's models. The roles have no Base URL, API key variable or Output limit
fields. The test passes, the change works, and "Using ChatGPT plan · Manage usage" shows under the chat box.

### CG-3 Decline, cancel and give up

1. Sign out, choose **Continue with ChatGPT**, and decline on OpenAI's page.
2. Start again, close the browser tab, and choose **Cancel sign-in**.

**Expected:** the first says the sign-in was declined, the second that it was cancelled. Either way you can start again,
and you stay signed out.

### CG-4 Stay signed in

1. Sign in, leave LarkCode for over an hour, then ask for a change in the app and run `larkcode check-models` at the
   same time.

**Expected:** both work without a new sign-in.

### CG-5 A usage limit

1. In ChatGPT's usage settings, cap LarkCode at a very low share of your plan, then ask for changes until you reach it.

**Expected:** the step stops with "you have reached a usage limit of your ChatGPT plan, or the limit you set for
LarkCode" and the address to manage it. Raise the cap and try again: it works.

### CG-6 Sign out, and disconnect in ChatGPT

1. Choose **Sign out** in **API keys…**, then ask for a change.
2. Sign in again. In ChatGPT, under **Settings › Security and login**, disconnect LarkCode, then ask for a change.

**Expected:** both times the step fails saying to sign in, with how. After the disconnect, if **Continue with ChatGPT**
fails, **Use a different account** connects afresh.

### CG-7 The Codex CLI is left alone

1. With the Codex CLI signed in, sign in to and out of ChatGPT in LarkCode.

**Expected:** `codex` still works without signing in again.

### CG-8 An account without Plus or Pro

1. Choose **Continue with ChatGPT** and sign in with a free ChatGPT account.

**Expected:** LarkCode doesn't sign in. If OpenAI's page stops you, choose **Cancel sign-in**. The error says ChatGPT
allows this for Plus and Pro plans only.

## Context meter and compaction (CX)

### CX-1 The meter

1. In a new project, look beside the send button. Then send "What does this project do?".
2. Click the ring. Press Escape.
3. In **Settings…**, halve the planner's context size and save.
4. Run `larkcode usage` in the project.

**Expected:** 1. No meter at first; a ring with a percentage once LarkCode has answered. 2. A small window says
how full "This chat" is, with the tokens sent and the model's context size. Below, "Each role's latest request" has a line
for each role that has run and says that they don't add up to the chat's percentage; Escape closes it. 3. The percentage about
doubles without another message. 4. The same numbers under "Context window, latest request of each role".

### CX-2 A long conversation is summarized

1. Set the planner's context size to 32000. State a preference ("always use tabs"), then ask questions with long answers
   until a note says LarkCode is summarizing the older messages.
2. Ask "What did I say about indentation?".
3. Open the meter, and scroll the chat to the top.
4. Send another short message.

**Expected:** 1. The note appears once and the message is still answered. 2. The answer knows about the tabs. 3. The
meter says how many exchanges are sent as a summary; every message is still in the chat. 4. No new summary is written.

### CX-3 Starting over forgets the summary

1. After CX-2, use **Start fresh…** and ask "What did I say about indentation?".

**Expected:** the meter no longer mentions a summary, and the answer isn't taken from the old conversation.

### CX-4 Only the files a request needs

1. Open a project with a few hundred KB of source and ask about one feature, by its name in the code. Open the meter.
2. Ask how a file in an unrelated part of the project works.
3. Switch to Explain mode and ask the same about another file.
4. Set every role's context size to 32000 and repeat step 2 with another file.

**Expected:** 1. The answer is right, and the planner's request is well under the size of the whole project (about 40k
tokens at most, plus the conversation). 2 to 4. LarkCode answers about the right file, reading it first if it wasn't
sent; in Explain mode its notes are on the right lines. No message ever says the project doesn't fit.

### CX-5 A long design on a small model

1. With an approved HLD of several pages, set the chunker's context size to 16000 and write the LLD.

**Expected:** a note says the HLD is too long and a summary is used. The HLD in the Plan tab is unchanged.

### CX-6 A window that is simply too small

1. Set the planner's context size to 4000 and send a message.

**Expected:** the message is still sent. A note gives its size and says to raise the context size in Settings or choose
another model. The meter is red and over 100%.

### CX-7 The window comes from the provider

1. In Settings, pick a model with a window that isn't its provider's usual one, such as `deepseek-v4.1-flash-1214` on
   Alibaba Token Plan, and leave **Context window** empty. Save, send a message and open the meter.
2. Set **Context window** to 64000 for that role, save, send another message and open the meter.

**Expected:** 1. The meter shows the model's real window (1M here), and `model-windows.json` in LarkCode's folder lists
it. 2. The meter shows 64k.

### CX-8 Mocks are never left out of the chunk that builds them

1. With an HLD that has three mocks and a chunk that names Mock 1, set the chunker's context window to 40000 and write
   the chunk.
2. Repeat with a chunk that lists `package-lock.json`, with the window left empty.

**Expected:** 1. The screen matches Mock 1. The chat may say that mocks this chunk doesn't build were left out, never
Mock 1. 2. The chunk's first request (`larkcode usage`) isn't bigger by the size of the lockfile.

## Slash commands in the chat (SC)

### SC-1 The menu

1. In a project with no task, type `/` in the chat box. Move with the arrow keys, then type `co`.
2. Press Tab. Clear the box, type `/set` and press Enter.
3. Type `/compcat` and press Enter. Then send `/usr/bin/env fails, why?`.

**Expected:** 1. A list of commands opens above the box and narrows to those starting with "co". 2. Tab fills in
`/compact `; `/set` and Enter opens Settings. 3. A line says there's no such command and the text stays in the box; the
second one is sent as an ordinary message.

### SC-2 Compact

1. After a few exchanges in which you state a preference ("always use tabs"), send `/compact keep my preferences`.
2. Open the context meter. Ask "What did I say about indentation?".
3. While LarkCode answers a question, send `/compact`.
4. Send `/compact` twice in a row.

**Expected:** 1. The chat says how many exchanges were compacted and the size before and after; every message is still
there. 2. The meter counts them as sent as a summary, and the answer knows about the tabs. 3. It waits in the queue and
runs when the answer is done. 4. The second says there is nothing to compact.

### SC-3 Clear

1. With a chunk on show, send `/clear`, then ask "What did I say about indentation?".
2. Click **Show … earlier messages**.

**Expected:** 1. The earlier messages leave the chat, the answer doesn't know about the tabs, and the chunk, the HLD and
the LLD are unchanged. 2. The messages are back on screen.

### SC-4 Commands that move the session

1. With a chunk on show, type `/app` and press Enter, then Enter again.
2. On the next chunk, send `/reject too complex`.
3. Send `/new`, then choose **Never mind**.
4. Send `/explain`, then type `/`.

**Expected:** 1. The first Enter only fills in `/approve`; the second approves. 2. The chunk is rejected with that reason.
3. LarkCode asks before it clears the task, and nothing changes. 4. The list has no commands that change the project.

## Choosing models from a list (ML)

### ML-1 Pick a model in Settings

1. With an API key saved for a provider, open **Settings…** and click that provider's **Model name** on a role.
2. Type part of a name, such as `sonnet`. Use the arrow keys, then Enter.
3. Open the list again and press Escape. Press Escape once more.
4. Type a name that isn't in the list and click elsewhere. Save, and open Settings again.

**Expected:** 1. The provider's models are listed, newest first, with "From the provider." below. There are no image,
audio or embedding models. 2. The list narrows as you type, and Enter fills in the marked model without saving the
dialog. 3. The first Escape closes only the list, the second the dialog. 4. A note under the field says the name isn't
in the list and is used as typed; it is saved.

### ML-2 Every provider you have a key for

1. For each of your providers, pick it under **Every role** and open its model list. For one with a **Region**, switch
   it and open the list again.

**Expected:** each shows models. One that can't list them for your key shows models.dev's, with the reason.

### ML-3 Without a key, and local servers

1. Pick a provider you have no key for and open its list.
2. Pick **Ollama** with Ollama stopped and open the list. Start Ollama and open it again.

**Expected:** 1. Models from models.dev, and a line saying which key isn't set. 2. First a line saying Ollama couldn't be
reached; then the models you have pulled.

### ML-4 A custom endpoint

1. Set a role to **OpenAI-compatible** with a base URL and an API key variable that is set, and open its model list.

**Expected:** LarkCode asks before it sends the key there. After No, the line under the list says the key wasn't sent.

### ML-5 On the command line

1. `larkcode models anthropic --list`, then `larkcode models anthropic --list --search opus`.
2. `larkcode models`.

**Expected:** 1. The models, then only the ones that match. 2. No role's model changed.

## Small edits and tests on every chunk (SE)

### SE-1 A small change in a long file

1. In a project with a file of 500 lines or more, ask in the chat for a change to one function in it.
2. Do it with a strong model as the chunker, then with a cheap one.

**Expected:** Changes shows only the lines the request needs, and the rest of the file is untouched. The chunk arrives
much sooner than writing the whole file would take. If the chat says "Some edits to … didn't match the file, so I'm
asking for those again", the chunk still arrives complete.

### SE-2 A chunk that breaks an older test

1. In a project with passing tests and a test command in Settings, ask for a change that alters what a tested function
   returns, without mentioning the test.

**Expected:** the chat shows the test command running. If the tests fail, the chunk goes back with "the tests fail",
and what you get either keeps the old behaviour working or updates the test to match what you asked for.

### SE-3 Tests that already failed

1. Break a test by hand and commit it. Ask for an unrelated change.

**Expected:** the chunk is shown after one attempt, with a note that the tests already failed the same way before it.

## Step-by-step chunks, effort and the logic review (LP)

### LP-1 A chunk written step by step

1. With a strong model as the chunker, start a chunk in a project with a build and a test command.
2. Do the same with a cheaper model that can use tools, and with one from each provider you have a key for.

**Expected:** while the chunk is written, the chat lists what the model reads, edits and runs, with a sentence now and
then on what it found. If its own check run fails, it fixes the cause and runs the checks again. Your files don't change
until the chunk is shown.

### LP-2 A model that can't use tools

1. Set the chunker to an Ollama model without tool support, with a context window of 32,000 or more, and start a chunk.
2. Start the next chunk.

**Expected:** 1. The chat says the model doesn't take tools, and the chunk still arrives. 2. No such line this time.

### LP-3 Stopping and going on

1. Press Stop while the chunker works step by step, then choose to continue the step.

**Expected:** the steps it had finished aren't asked for again; it goes on from where it stopped.

### LP-3b Tokens on a ChatGPT plan or OpenAI

1. With GPT-6.2 Sol, and then with GPT-6.3 Astra, on a ChatGPT plan as the chunker, write a chunk that takes ten steps or more. Then open **Token use**
   in Settings, or run `larkcode usage`.
2. Do the same with a provider that doesn't cache prompts.

**Expected:** 1. Most of the chunker's input is cached (over 80%), and nothing about the token limit shows. 2. Once the
chunk has used 500,000 input tokens at full price, the chat says so once, and the model finishes in one go. The chunk
still arrives complete and checked. A model on your own computer never gets that message.

### LP-4 The logic review

1. Ask for a small function whose request has a detail that is easy to miss, such as "ignoring case", and use a cheap
   chunker with a strong planner.
2. Turn **Review each chunk's logic** off in Settings and ask for another change.

**Expected:** 1. The steps show "Reviewing the chunk's logic". If it finds something, the chat says what, and the chunk
you get has it fixed. Most chunks have nothing to fix. 2. No review step.

### LP-4b The lean start

1. In a project with a just-in-time plan and at least two mocks, check that `larkcode config` shows `chunks.lean` as `on`, then write a
   chunk that builds one of them.
   - Expect the page to match its mock as well as before, and `larkcode usage` to show clearly less input than a similar
     chunk used without it.
   - If the model reads a part of the design it wasn't given, the steps say "Reading the design (...)".
   - The steps show the logic review and the design review at the same time, and one round of fixes for both. After it
     both look again at what was fixed. This holds for a chunk without a page too, with the logic review alone.
   - When a second round of fixes changed the page, the steps show "Comparing the page before and after the last
     fixes" and say why, and the chunk has the better one, on a phone's width too. No text is hidden behind another part.
   - While the model writes, the steps show the project's own checks running once on the version before the chunk, and
     never twice.
   - In a project whose tests run with `node --test`, Vitest, Jest, pytest, unittest, Go or Cargo, the steps show single test
     files being run. A throwaway one never ends up in the chunk or in your folder.
   - A bug the logic review reports comes with a test that fails because of it, when the project has tests.
2. Run `larkcode config set chunks.lean off`. Open **Settings**, change something else and save. Run `larkcode config`:
   `chunks.lean` is still `off`.
3. Run `larkcode config unset chunks.lean`: it is `on` again.
4. Run `pnpm replay <project> --chunk "<title of a written chunk>" --dry-run`: it names the chunk and calls no model.
   Without `--dry-run` it writes the chunk twice (this uses your plan) and prints both results. The project, its git
   history and its LarkCode state are unchanged. With `--phone-design design.md`, it first writes
   the design with its mocks drawn for a phone too to `design.md`, and uses that file as it is the next time.
5. Run `pnpm bench <project> --dry-run`: it names the tasks in `bench/`. Without `--dry-run` it writes each with the
   project's models (this uses your plan) and prints how many hidden tests each passed. The project is unchanged.
   With `--reviews <its results folder>` it writes nothing and reviews those chunks again, into `reviews.json`.

### LP-5 Thinking effort

1. In Settings, under a role's **More options**, set **Thinking effort** to high, save, and open Settings again.
2. Run a step with that role, then the same with low.

**Expected:** 1. It is kept, and `larkcode config` shows it. 2. High takes longer and uses more output tokens (see
**Token use**) on a model that thinks; a model that doesn't works as before.

## Corrections instead of rewrites (CR)

These hold for every model. Use DeepSeek as the planner, chunker and explainer, then repeat CR-1 and CR-2 with a strong
model. `log.jsonl` is in the
project's state folder.

### CR-1 A rejected answer is corrected, not written again

1. Work through three or more chunks of a project with a UI, then look for `retryReason` in `log.jsonl`.

**Expected:** a call that was asked again says why. For a long answer, such as an explanation or a chunk plan, the next
call has far fewer output tokens than the first (hundreds, not thousands). No explanation is written three times.

### CR-2 The chunker edits instead of rewriting

1. Ask for a change to a few lines of a long file, and to remove a config file that is no longer used.
2. Look at the steps and at Changes.

**Expected:** the steps edit the long file and never write it whole. The unused file is really gone from the project
once the chunk is shown, and comes back when you go back past the chunk. Files outside the chunk change only where the
chunk needs it.

### CR-3 Thinking that runs long

1. Run a chunk with DeepSeek in a project of some size, then look for `stoppedInputTokens` in `log.jsonl`.

**Expected:** few calls have it (it was 3 to 5 in every chunk before). **Token use** counts those tokens.

### CR-3b Thinking that runs long, on the other providers

1. Repeat CR-3 with a thinking model on each of Kimi, GLM, MiniMax, Ollama and OpenRouter that you have, with **Thinking
   effort** set to low for the chunker so that the limit is reached soon.
2. Do it with a Claude or GPT model, directly or on OpenRouter.

**Expected:** 1. Some calls have `stoppedInputTokens`, none fails over a thinking setting, and the chunk arrives
complete. The explainer answers quickly. 2. No call has `stoppedInputTokens`.

### CR-4 The design review keeps to the chunk

1. In a project with three mocks and a chunk for each screen, let the first chunk change the global styles only.
2. Work on to a chunk that builds a screen the start page doesn't show.

**Expected:** 1. The review doesn't have the first chunk build or restyle what a later chunk is for. What it does build
matches its mock exactly. 2. The chat says that screen wasn't measured against its mock.

### CR-5 A bug fix in your own edit

1. Put a one-line bug into a long file by hand, then approve the chunk.

**Expected:** the fix the review offers changes only the lines around the bug.

### CR-6 Feedback on the HLD and the LLD

1. At the HLD's review, ask for two small changes, one of them to a mock. Do the same at the LLD's review, and ask for a
   new chunk in the middle.
2. Edit a line of the HLD by hand, then give feedback again.

**Expected:** 1. Each answer takes a fraction of the time the document took (`spec_repair` and `chunk_plan_repair` in
`log.jsonl`, with far fewer output tokens). What you asked for changed everywhere it matters, the rest is word for word
the same, and the chunks are numbered in order. 2. The HLD is written whole again, and your edit is still in it.

### CR-7 Trying a chunk doesn't cost the next one

1. In a Next.js project, wait until the next chunk has been written in the background. Run `npm install` and
   `npm run dev`, so `package-lock.json` or `next-env.d.ts` changes, then approve.

**Expected:** no review of your edits. The next chunk is there within seconds, and both files are still changed.

### CR-8 A small fix to a chunk stays small

1. When a chunk of several files is on show, ask in the chat for one small thing to be fixed in it.

**Expected:** within a few minutes the chunk is back with only that changed. The rest of its code is as it was, line for
line, and a chunk over the line budget isn't made shorter.

### CR-9 A chunk that adds a package updates the lockfile

1. In an npm project with a `package-lock.json` and `npm install` as its setup command, approve chunks until one adds a
   package. Copy the project elsewhere and run `npm ci` in the copy.

**Expected:** `package-lock.json` is among the chunk's changes, and `npm ci` succeeds.

### CR-10 A chunk passes the checks it names

1. In a project with a smoke test script, reach a chunk whose "how to check" names it, and make the script fail in what
   the chunk adds.

**Expected:** LarkCode finds the failure and fixes it before showing the chunk.

### CR-11 The design review sees screens behind a step

1. In the desktop app, with a web project that has a preview command, reach a chunk that builds a screen the first page
   doesn't show (behind a sign-in, say), whose HLD has a mock.

**Expected:** the steps say "Preparing the screens the first page doesn't show", the design review's summary is about that
screen, and no file with `larkcode-preview` in its name is in the chunk or the project.

### CR-11b The reviews don't hold up a finished chunk

1. In the desktop app, reach a chunk that changes a web UI. Note in `log.jsonl` when its build and tests first pass.
2. Do it again with a slow planner model, so that the design review can't finish.

**Expected:** 1. The chunk shows within about 3 minutes of its passed checks, or 5 when the logic review found bugs, plus
the time to explain it. 2. The chunk still shows in that time, with the code that passed. The chat says that the design
review took too long, or lists what is still open for you to look at.

### CR-12 A small fix doesn't cost the next chunk

1. In the desktop app, with a just-in-time plan, wait until the next chunk has been written in the background
   (`chunks/NNN/prefetch.json` in the state folder).
2. Ask in the chat for a small fix to the chunk on show, wait for it, and wait for the checks to end (`log.jsonl`).
3. Approve.

**Expected:** the next chunk shows within seconds, has the fix under it, and the log has no `chunker` calls for it after
the fix, except one `merge_clashes` call when both changed the same lines. If the fix changes something the next chunk's tests rely on, it is written again instead.

### CR-13 A chunk the explainer can't explain

1. In Settings, give the explainer a very small local model, then show the next chunk.

**Expected:** the chunk always shows. When parts of the explanation were unusable, a note in the chat says so and to ask
for it again; asking "explain this chunk again" with a better model fills in the notes.

### CR-14 Servers a chunk starts are stopped (macOS or Linux)

1. In a web project with a dev server as its preview, have LarkCode write a chunk, and quit the app while it says it is
   looking at the page.
2. Run `ps -ax | grep larkcode-check`.
3. Open the app again, and let it write the chunk.

**Expected:** step 2 finds no process. After step 3 the temporary folder has no `larkcode-check-` folder of the first run.

### CR-15 A new package in a project that installs with `npm ci`

1. In a project with a `package-lock.json`, set the setup command in Settings to `npm ci`.
2. Ask for something that needs a package the project doesn't have yet.

**Expected:** the chunk's checks pass, and the chunk's changes include the updated `package-lock.json`. Running `npm ci`
in the project afterwards works. The chunk's Verify section starts with running the setup command.

### CR-16 A fixed chunk keeps its explanation

1. When a chunk with several notes is shown, ask in the chat for a small fix to one place in it.
2. When it is shown again, compare its notes with the ones from before, and hover a few lines below the fix.

**Expected:** notes on code the fix didn't touch read the same and sit on the same code, also where lines moved. Notes on
the changed code describe it as it is now. `log.jsonl` has a `chunk_explanation_repair` call and no full
`chunk_explanation` after the fix.

### CR-16a A large chunk's explanation comes in parts

1. Deliver a chunk that adds more than 120 lines, with a model that isn't on Ollama, then a small one.

**Expected:** the large one has two to four `chunk_explanation` calls in `log.jsonl` that overlap in time, and shows notes
on every changed file, why notes, test links, file summaries and what comes next. The small one has one call.

### CR-16b A chunk fixed from the command line

1. With a chunk on show, run `larkcode fix --problem "<something small>"`, and then `larkcode fix` on a terminal.

**Expected:** the first shows the same chunk with the problem fixed and its approach kept. The second asks what is wrong.

### CR-16c A small change from the command line

1. In a finished project, run `larkcode change "<something small>"`, then approve the chunk.
2. While a chunk is on show, run it again.

**Expected:** the first writes one chunk with no HLD, LLD or questions, and approving it finishes the task. The second
changes nothing and says what to do with the chunk first.

### CR-19 A fix is checked on the screen

1. When a chunk with a page is shown, ask in the chat for a visible fix, such as "the score is far too small".
2. Ask for one on a screen the first page doesn't show, such as a box that a long message pushes off the screen.
3. Ask for one that no picture shows, such as "clicking Save does nothing".

**Expected:** after the checks, the steps say "Comparing the screen before and after the fix", for the second one also
"Preparing the screen you spoke of". If the fix changed nothing you can see or spoiled something, the chat says so and
the chunker goes on once; what is then still wrong is listed under "Still open after the fix". The third one isn't sent
back for how it looks. No `larkcode-preview` file ends up in the project.

### CR-21 A small change is checked on the screen

1. In a project with a page that LarkCode can open, with no task under way, ask in the chat for a small visible change,
   such as "make the headline larger, also on tablets".
2. Ask for one that no page shows, such as "use port 4000".

**Expected:** the first one is done in one chunk, and while it is reviewed the steps say "Comparing the screen before and
after the change". What is missing or got worse goes back to the chunker before the chunk is shown. The second one opens
no page.

### CR-17 A new Rust project gets its lockfile and formatted code

1. In an empty folder, ask for a small Rust program that uses one crate, and approve the plan.
2. When the first chunk is shown, run `cargo metadata --locked` and `cargo fmt --check` in the project.

**Expected:** both succeed, `Cargo.lock` is one of the chunk's files, and no review asked the chunker for it.

### CR-20 The checks work in any language

1. In a Java (Gradle or Maven), Go or Python project with tests and a `Makefile` that has a `lint` target, ask for a small
   feature and tell LarkCode that `make lint` has to pass.
2. Do the same in a JavaScript project that has Prettier or Biome.

**Expected:** `log.jsonl` has single test files run by the model or the logic review, with the project's own test runner. A
chunk whose "how to check" names `make lint` is shown only once it passes, but isn't sent back for what lint reported
before. In the JavaScript project, new files are formatted as the project's own formatter does.

### CR-18 A program with its own window is looked at too

1. In an empty folder, ask for a small Rust game with two screens that opens a window, and approve the HLD and LLD. Do it
   once in the app and once with the CLI, with a planner model that reads images.
2. Deliver the first chunk that draws something, then one that changes nothing on screen.
3. Ask for a visible fix, such as "the title is too small".
4. Run `larkcode config set checks.pictures "false"`, and deliver one more chunk.
5. Set a command that takes more than 2 minutes, such as `bash -c "sleep 130"`, and deliver one more chunk with
   `larkcode approve > out.txt`. Then run `larkcode fix --problem "the title is too small"` on it.

**Expected:** the HLD's checks list a `pictures` command. After the drawing chunk's checks the steps say "Reviewing the
design", with a one-line verdict, and no window opens. The chunk that changes nothing on screen has no such step. The fix
says "Comparing the screen before and after the fix". With the broken command the chat says there are no pictures and why,
and the chunk is still delivered. Settings shows the command under **Pictures command**. With the slow one the terminal
says that the design review took too long to look, so check the look yourself, and the chunk is still delivered.
The fix is delivered as well, without an unexpected error, and says that the comparison took too long.

## Notifications (NT)

### NT-1 A chunk, a quiz and manual tests while you are in another app

1. In a project with quizzes and manual tests on, approve the LLD, then switch to another app before the first chunk is
   written. If the OS asks whether LarkCode may send notifications, allow it.
2. Click the notification.
3. Take the quiz, and switch away while it is written. Do the same with the manual tests.
4. Minimize the window while the next chunk is written, then click its notification.

**Expected:** each time, one notification names what is ready, the project and the chunk. Clicking it brings the
project's window to the front, also when it was minimized.

### NT-2 No notification when you don't need one

1. Stay in LarkCode while a chunk is written.
2. Switch away while a chunk is written, wait for the notification, then come back without clicking it.
3. Approve the HLD or the LLD, or go back a chunk, and switch away at once.

**Expected:** 1. No notification. 2. It is gone from the notification center. 3. No notification for the approval
or for going back: the next one comes when the LLD or the chunk is written.

### NT-3 The HLD and the LLD while you are in another app

1. Ask for something that needs a plan, answer its questions, then switch to another app while the HLD is written.
2. Click the notification, ask for a change to the HLD, and switch away again.
3. Approve the HLD and switch away while the LLD is written. Then ask for a change to the LLD and switch away again.
4. During the chunks, ask for a change that affects later chunks, and switch away while the LLD is updated.

**Expected:** 1 and 2. "HLD ready in <project>", with the HLD's title. 3. "LLD ready in <project>", with the number of
chunks. 4. "LLD changes ready in <project>". Clicking each one brings the project's window to the front.

### NT-4 Allowing notifications on macOS

1. Run `pnpm desktop` on a Mac that never ran this version, and start a step.
2. Press Allow, switch to another app, and click the notification when it comes.
3. In a macOS account that never ran LarkCode, start a step, press Don't Allow, switch away until the step is done, and come back.
4. Choose **LarkCode > Notifications…**, then **Send a Test**. Do it again with **Open System Settings**.
5. Install the app from its .dmg and repeat steps 1 and 2 with it.

**Expected:** 1. macOS asks whether "LarkCode" may send notifications, while you are still in the app. 2. It has the
LarkCode icon and brings the project's window to the front; no other app opens. 3. A message says notifications are off,
once, with a button that opens LarkCode's page in System Settings. 4. The test shows when they are allowed. The settings
open on LarkCode's page. 5. The same as 1 and 2.

## Languages (LG)

LG-3 to LG-5 need a real model; the automated tests can't tell whether a model follows the language it is given.

### LG-1 LarkCode's own language

1. On a computer set to English, open the app and a project. Open **Settings…** and set **LarkCode's menus and
   messages** to 日本語.
2. Look at the window, the app's menus, the right-click menu in the chat box, and a second window.
3. Close Settings with Cancel. Quit the app and open it again.
4. Choose **言語 / Language > Same as This Computer** in the app's menu (the File menu on Windows and Linux).

**Expected:** 1. The window changes at once, with Settings still open. 2. All of it is in Japanese; project names, code
and what the models wrote stay as they were. 3. Still Japanese. 4. English again, in every window.

### LG-2 The computer's language, and the command line

1. Delete `preferences.json` in the LarkCode folder, set the computer to Japanese, and open the app.
2. In a terminal, run `LANG=ja_JP.UTF-8 larkcode --help`, then `larkcode language en` and `LANG=ja_JP.UTF-8 larkcode status`.
3. Open the app again.

**Expected:** 1. Japanese from the first thing drawn; no flash of English. 2. Help in Japanese, then status in English.
3. English, as chosen in the terminal.

### LG-3 The conversation language follows LarkCode's

1. With LarkCode in Japanese and **Conversation in this project** on "Same as LarkCode", ask in English for a feature that
   needs a plan. Answer its questions and read the HLD and the LLD.
2. Go through a chunk with its quiz and manual tests, edit the chunk, approve it, and reject the next one with a reason.

**Expected:** questions, replies, both designs (their headings, diagrams and mock captions too), chunk titles, notes,
quiz, manual tests and the review of your edits are in natural Japanese. New code comments are in Japanese; names,
files and commands are not translated. The chat names buttons and tabs as they are on screen (「承認」, 「計画」タブ).

### LG-4 A project with a conversation language of its own

1. With LarkCode in Japanese, set **Conversation in this project** to English and save. Ask for a small change.
2. Set LarkCode to English and the project to 日本語, and ask for another. Open another project and ask something there.

**Expected:** 1. Menus and messages in Japanese, replies and comments in English. 2. The other way round; the other
project answers in English.

### LG-5 Changing the language in the middle of a plan

1. Approve an HLD written in English, set the conversation language to 日本語, and go on to the next chunks.
2. Edit a chunk in a way that changes direction, approve it, and ask for a change to the HLD.

**Expected:** new chunks are explained in Japanese and the English designs are still followed. The HLD has one decisions
log, with the new entry in it. The mocks still show.
