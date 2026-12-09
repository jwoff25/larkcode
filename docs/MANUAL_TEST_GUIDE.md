# Manual Test Guide

A hands-on walkthrough for testing LarkCode on a Mac, from a clean machine to a full pass. It puts the cases of
[MANUAL_TEST_PLAN.md](MANUAL_TEST_PLAN.md) in a practical order, with the setup each one needs. The plan stays the
reference: when a step below says "see M3-4", the plan has the exact messages to expect.

**What to focus on.** The first full pass (2026-11-29) ran every case that works without real API keys, Claude Code, a
Mac or a release, against a fake model server. What only you can check:

- real models (cost, quality of specs, chunks, explanations and quizzes)
- the desktop app by eye: panels, themes, hover notes, menu shortcuts, dialogs
- macOS specifics: the keychain, Gatekeeper, the installer
- the Claude Code plugin with the real `claude`
- the endpoint trust prompt (MT-1 to MT-4), manual tests (M10), the Settings dialog (S-1 to S-5), the easier install
  and first run (EI-1 to EI-9) and settings parity between the CLI and the app (SP-1 to SP-6), which are newer than the
  first pass

Cases are tagged **P1** (do these first; they are the ones only a person can check) or **P2** (worth doing, mostly
covered by automated tests or the first pass). **Release** cases wait for the first real release.

**Time and cost.** Setup takes about 10 minutes. Runs 1 to 7 take an afternoon. With Claude Sonnet for every role, a
whole session from spec to the last chunk costs well under a few dollars.

---

## Part 1: Setup from a clean Mac

Setup is now a handful of commands: one installer, one key, one `init`. If you set LarkCode up the old way (hand-made
`~/.local/bin/larkcode` wrapper, keys exported in `~/.zshrc`, models typed into `config.json`), the installer simply
replaces the wrapper and everything else keeps working.

### 1.1 Prerequisites

- [ ] **Git and the command line tools.** Run `xcode-select --install` (skip if `git --version` already works).
- [ ] **Node 22 or newer** (for the install from source). With [nvm](https://github.com/nvm-sh/nvm):
      `nvm install 22`, or with Homebrew: `brew install node@22`. Check with `node --version`.
- [ ] **pnpm on your PATH.** Run `corepack enable pnpm` (with `sudo` if it says permission denied), then check
      `pnpm --version` works. The installer does this too if you forget, but `pnpm desktop` and a hand-run
      `pnpm build` need it: without it Turborepo stops with `Unable to find package manager binary`, even when you type
      `corepack pnpm build`.
- [ ] **Claude Code** (for Run 7 only): install it from <https://code.claude.com> before the installer, so it can add
      the plugin.
- [ ] **Optional:** [Ollama](https://ollama.com) with a small model (`ollama pull qwen3`) to test local models, and
      OpenAI or Google keys to test those providers.

Record your versions once, at the top of your results: macOS, `node --version`, `git --version`, `claude --version`.

### 1.2 Install LarkCode (one command)

```bash
cd ~/Projects
git clone https://github.com/jwoff25/larkcode.git larkcode   # or use your existing checkout
cd larkcode
git pull                    # make sure you're on the latest main
node scripts/install.mjs
```

Answer **yes** to adding `~/.local/bin` to your PATH and to the Claude Code plugin. Then open a new terminal.

- [ ] **EI-1** The installer checks Node and git, installs and builds, writes `~/.local/bin/larkcode`, adds the PATH
      line to `~/.zshrc`, installs the plugin and ends with `larkcode doctor`'s report (see EI-1 in the plan for the
      re-run and error cases).
- [ ] `larkcode --version` prints `0.1.0`.
- [ ] **EI-9** (P2) With pnpm made unreachable first (`corepack disable pnpm`), the installer puts it back on PATH and
      the build succeeds; `larkcode doctor` shows a `pnpm isn't on your PATH` note while it's missing (see the plan).
- [ ] (Optional) `pnpm test` in the repo passes (about 800 tests).

After pulling new commits later, run `node scripts/install.mjs` again (add `--yes` to skip the questions).

### 1.3 API keys (once)

```bash
larkcode keys set anthropic     # paste the key; it isn't shown on screen
larkcode keys set openai        # optional, for M1-2 and the OpenAI cases
larkcode keys set google        # optional, for M9-1
larkcode keys                   # shows which keys LarkCode has and where each comes from
```

Saved keys live in `~/.config/larkcode/keys.json` (readable only by you, never in a project). The CLI, the desktop app
and Claude Code's `larkcode` all use them, so there is nothing to export. A key exported in the shell still wins over a
saved one.

- [ ] **EI-3** (P2) the rest of the keys cases in the plan.

### 1.4 Testing without keys, and keeping your trust file clean

Some cases need a terminal **without** keys, and the trust prompt cases remember your answers in
`~/.config/larkcode/trusted-endpoints.json`. Both live in LarkCode's config folder, so for those cases point it at a
throwaway folder in that one shell:

```bash
export LARKCODE_CONFIG_DIR=$(mktemp -d)   # no saved keys, no allowed endpoints, in this shell only
```

Export a key by hand there if the case needs one (`export ANTHROPIC_API_KEY=sk-ant-...`).

### 1.5 Create a sample project

All runs use small throwaway projects under one folder. This makes a word counter project with models set:

```bash
mkdir -p ~/lark-tests && cd ~/lark-tests
mkdir wc && cd wc
npm init -y >/dev/null
larkcode init --mode pro --provider anthropic   # pro: no quiz in the way; Runs 4 and 6 use learn mode
```

`init` puts every role on `anthropic:claude-sonnet-5-5`; there is nothing to edit in `config.json`. (Without
`--provider` on a terminal, it asks for the mode and the provider instead; see EI-2.)

- [ ] `larkcode doctor` ends with `LarkCode is ready.`
- [ ] `larkcode check-models` prints `pass anthropic:claude-sonnet-5-5 (planner, chunker, ...)` and exits 0.

To try another model for every role: `larkcode models anthropic --model claude-opus-5-5` (or `openai`, `google`,
`ollama`), or the desktop app's Settings dialog (Part 1.7). Put it back with `larkcode models anthropic`.

**Save money with snapshots.** The spec and the plan are the slow, costly steps. Once a project reaches PLAN_REVIEW
(after `larkcode plan`), copy the whole folder: `cp -R ~/lark-tests/wc ~/lark-tests/wc-plan`. The checkpoints live in
`.git/`, so the copy is a complete session. Start each later run from a fresh copy
(`cp -R wc-plan run3 && cd run3`) instead of planning again.

### 1.6 Launch the desktop app

From the repo root:

```bash
pnpm desktop
```

A window titled **LarkCode** opens on the start screen. The terminal shows the main process log, so keep it visible.
The app uses the keys you saved with `larkcode keys`, the terminal's environment, and keys saved under API keys… (the
macOS keychain), in that order of precedence from last to first.

To build a real installer instead (Run 8): `pnpm dist` writes a dmg to `packages/desktop/release/`.

### 1.7 The Claude Code plugin

The installer added it (EI-1). In a test project, start `claude` and type `/lc` to see the twelve `/lc-*` commands.
`larkcode doctor` says `ok the LarkCode plugin is installed in Claude Code`.

If you skipped it: `node scripts/install.mjs --plugin --skip-build`, or inside Claude Code
`/plugin marketplace add ~/Projects/larkcode` then `/plugin install larkcode@larkcode`. For a single session without
installing: `claude --plugin-dir ~/Projects/larkcode/packages/plugin-claude-code`.

### 1.8 Turning quizzes and manual tests on and off

Each project's `.harness/config.json` decides whether a chunk waits for a quiz and for manual tests. The mode you pick
at `larkcode init` sets the starting values:

| Mode     | Quiz       | Manual tests | Explanation depth |
| -------- | ---------- | ------------ | ----------------- |
| `learn`  | `gated`    | `off`        | `teach`           |
| `pro`    | `off`      | `off`        | `brief`           |
| `custom` | `optional` | `off`        | `teach`           |

`gated` means you must pass (quiz) or check off every test (manual tests) before you can approve; `optional` lets you
skip; `off` skips the step.

**In the desktop app:** press ⌘ + , (or click **Settings…** in the header) and set **Quiz** (Required, Optional, Off),
the pass mark, and **Manual tests** (Required, Optional, Off). Save writes `config.json`.

**By hand:** edit `.harness/config.json`:

```json
"quiz": { "mode": "gated", "passThreshold": 0.8 },
"manualTests": { "mode": "gated" }
```

Changes apply to the next chunk presented; a chunk already waiting stays where it is (see S-4).

### 1.9 Recording results

Tick the boxes in this guide as you go (or copy it), and write a note for anything that fails: the case ID, what you
did, what you saw, and the output. A failing case is most useful with the exact command, the message, and
`cat .harness/cursor.json` plus the last lines of `.harness/log.jsonl`.

Handy commands while checking: `larkcode status`, `cat .harness/cursor.json`, `git for-each-ref refs/larkcode`,
`git status`, `git worktree list`.

---

## Part 2: The test runs

Do the runs in order: each one builds on what the earlier ones proved.

### Run 1: CLI smoke test, no models (10 minutes, P2)

In a scratch folder (`cd ~/lark-tests && mkdir r1 && cd r1`).

**The rename** (first, if you installed before the command was called `larkcode`)

- [ ] **RN-1** (P1) `git pull && node scripts/install.mjs`: it writes `~/.local/bin/larkcode` and removes the old
      `~/.local/bin/stepwise`; in a new terminal `larkcode --version` works and `which stepwise` finds nothing.
- [ ] **RN-2** (P1) In a project from before the rename, `larkcode status` works and afterwards
      `git for-each-ref refs/stepwise refs/larkcode` lists only `refs/larkcode/...` refs (same names and shas); `next`,
      `back` and `approve` carry on as before.
- [ ] **RN-4** (P1) After reinstalling the plugin and restarting Claude Code, `/lc` lists the `/lc-*` commands and
      none of the old `/sw-*` ones. RN-3 (the desktop app replacing an old launcher) is in the plan.

- [ ] **M0-1** `larkcode --help` starts with `LarkCode:` and lists every command; `larkcode --version` prints 0.1.0;
      `larkcode` alone prints help and exits 1.
- [ ] **M0-2** `mkdir demo && cd demo && larkcode init < /dev/null`: lines for the git repo, `.harness/` in learn
      mode and the initial checkpoint, then `Models: anthropic:claude-sonnet-5-5 for every role` (from your saved key)
      and `Next: ...`. `.harness/` holds six files, `git log` says no commits yet.
- [ ] **EI-2** (P1) In a new folder, `larkcode init` on the terminal: it asks for the mode and the provider (yours
      marked `key found`); the rest of EI-2 in the plan.
- [ ] **EI-4 / EI-5** (P1) `larkcode models` and `larkcode doctor`, as in the plan.
- [ ] **M0-3** In a real repo of yours with a modified, a staged and an untracked file: `larkcode init` leaves HEAD,
      branch and staging exactly as they were (`git status` before and after).
- [ ] **M0-4** `init --mode pro` and `--mode custom` in fresh folders write the values in the table in Part 1.8.
- [ ] **M0-5** `larkcode init` again refuses (`already exists ... Use --force`); `init --force --mode pro` works.
- [ ] **M0-6** `larkcode init --mode yolo`, `larkcode frobnicate`: one readable error, exit 1, no stack trace.
- [ ] **M1-5** In a folder with no `.harness/`, `larkcode check-models` says to run `larkcode init` first.

**Settings from the CLI** (in a fresh `larkcode init --mode learn` folder, `config.json` open in an editor)

- [ ] **SP-1** (P1) `larkcode config` prints one aligned line per setting: mode, depth, quiz, manual tests, the three
      `budget.*` values, `models.<role>` for each role and the `checks.*` commands, then a `config set` hint.
- [ ] **SP-2** (P1) `larkcode config set depth brief quiz.passThreshold 70% checks.build "npm run build"` prints one
      `old → new` line per change and `config.json` matches; `config set mode pro` also applies the pro preset;
      repeating a change prints `Nothing changed.` The rest of SP-2 (models.all, unset) is in the plan.
- [ ] **SP-3** (P2) Bad keys and values (`colour blue`, `depth deep`, `budget.targetMin 90`, an OpenAI-compatible
      model with no base URL, `checks.test 'npm "test'`, `unset depth`) each exit 1 with a message that says what to
      do, and `config.json` is unchanged.

### Run 2: Real models (15 minutes, P1)

In the `wc` project from Part 1.5.

- [ ] **M1-2** `larkcode check-models` passes for every configured model, with real token counts. If you have an
      OpenAI key, set the chunker to `{ "provider": "openai", "model": "gpt-4.1-mini" }` and check both providers
      pass. `grep -r sk- .harness` finds nothing.
- [ ] **M1-4** Open a terminal without keys (Part 1.4): `check-models --provider anthropic --model claude-sonnet-5-5` fails
      instantly saying `ANTHROPIC_API_KEY is not set`. With `ANTHROPIC_API_KEY=sk-ant-wrong`, it fails with an
      authentication error and **the key never appears in the output**. With `MY_KEY=<real key>` and
      `--api-key-env MY_KEY`, it passes.
- [ ] **M1-7** (P2) A made-up `claude-` model id either fails as unknown, or passes with a `warning:` about the 4,096
      token limit; adding `maxOutputTokens` removes the warning. With an OpenAI key, `--model o4-mini` passes.
- [ ] **M9-1** (optional) Google: `"planner": { "provider": "google", "model": "gemini-2.5-flash" }` fails without
      `GOOGLE_GENERATIVE_AI_API_KEY`, passes with it. Ollama: `--provider ollama --model qwen3` passes with no key.

Put the Anthropic models back before Run 3.

### Run 3: A whole session in the CLI (45 minutes, P1)

This is the core loop with real models. Use the `wc` project (pro mode, so chunks don't wait for quizzes).

**Spec and plan**

- [ ] **M2-2 (spec)** `larkcode spec "a Node.js CLI that counts the words, lines and characters in a file, tested with node:test"`.
      It asks at most five questions, one at a time (leave one blank). Then `Wrote .harness/spec.md: <title>` and
      the proposed checks. Read `.harness/spec.md`: Request, Goal, Design, Assumptions (with what you left blank),
      Out of scope, Checks, Decisions log. _Judge it: is it a sensible spec for the request?_
- [ ] **M2-5** Add a sentence of your own to the spec's Design section, then
      `larkcode spec --feedback "also support reading from stdin"`. The new spec covers stdin and keeps your sentence.
- [ ] **M2-2 (plan)** `larkcode approve`, then `larkcode plan`. Progress lines for the hidden answer key, its checks,
      and `Building after chunk NNN of M...` per chunk; then the plan (usually 6 to 10 chunks, each within its line
      budget). No answer-key code is shown. `git status` shows no new source files. Running `larkcode plan` again
      shows the same plan instantly.
- [ ] **M2-6** (P2) `larkcode plan --feedback "merge the test chunks into the chunks they test"` gives a new plan
      without rewriting the answer key.

**Now snapshot the project:** `cp -R ~/lark-tests/wc ~/lark-tests/wc-plan`.

**Chunks**

- [ ] **M3-2** `larkcode approve` approves the plan and shows chunk 001: summary, a diff per file, `Notes:` (line
      numbers match your editor), `Why:`, `Verify:` and `After this:`. Open the files in your editor and run the
      `Verify:` command. _Judge the explanation: is it clear and accurate?_
- [ ] **M3-3** `larkcode next` shows the same chunk again, instantly.
- [ ] **M3-4** While chunk 002 waits, rename one of its functions (and its callers), then `larkcode approve`. It says
      your changes are kept, and the next chunk is marked `(Rewritten to fit your changes to the project.)` and uses
      your name.
- [ ] **M3-5** `larkcode back` takes the current chunk out of your files and reopens the previous one. Approve again to
      move forward.
- [ ] **M3-6** Change a file of the waiting chunk, then `larkcode back`: refused, nothing changes.
      `larkcode back --discard-edits` undoes it.
- [ ] **M4-3** On a waiting chunk, make a style edit (for example switch to single quotes in one function), then
      approve. It's recorded as a convention in `.harness/conventions.md`, and later chunks follow it.
- [ ] **M4-4** On the next chunk, introduce an obvious bug (an off-by-one), then approve. LarkCode flags it with a
      suggested fix and doesn't apply it. `larkcode review` lists it; `larkcode review accept 1` applies the fix; then
      approve. (Try **M4-5** `review reject 1` on another chunk: your code stays.)
- [ ] **M4-9** (P2) Make an edit that could be read two ways; `larkcode review` asks you; `review answer 1 style`.
- [ ] **M5-2 / M5-3** `larkcode reject --reason "too clever"` takes the chunk out and presents a different approach;
      reject again and the third approach repeats neither earlier one.
- [ ] **M5-4 / M5-5** At a chunk later chunks depend on, change its direction (for example rename the main function
      everywhere and change what it returns), approve, and answer `direction-change` if asked.
      `larkcode replan` shows only the dependent chunks changing, with the drift; `larkcode approve` takes it.
- [ ] **M5-7** (P2) From a fresh copy of the snapshot, do the same and `larkcode reject` the re-plan: the old plan
      continues.
- [ ] **M3-2 (finish)** Approve until `That was the last chunk: the whole plan is built.` `larkcode status` says
      `Phase: DONE`. Run the project's tests (`npm test`): they pass. _Does the finished word counter actually work?_
      Try `node <entry file> package.json`.
- [ ] After the run: `git worktree list` shows only the main worktree, and `git log` shows that LarkCode never
      committed to your branch.

### Run 4: Quizzes and manual tests in the CLI (30 minutes, P1)

Start from a fresh copy of the snapshot, switched to learn mode settings:

```bash
cd ~/lark-tests && cp -R wc-plan r4 && cd r4
```

In `.harness/config.json`, set `"quiz": { "mode": "gated", "passThreshold": 0.8 }` and
`"manualTests": { "mode": "gated" }`.

**Quiz**

- [ ] **M7-1** `larkcode approve` (approves the plan): chunk 001 is shown and `Next:` says to take its quiz.
      `larkcode approve` and `larkcode quiz skip` are both refused.
- [ ] **M7-2** `larkcode quiz`: 3 to 5 questions about chunk 001 only, of mixed kinds. Get one wrong on purpose. You
      see a score, a grade and feedback per question, and `Not passed yet`. _Judge the questions: fair, about this
      chunk, not trivially guessable?_
- [ ] **M7-3** `larkcode quiz` again: `What you missed, explained another way:` then new questions. Pass them.
- [ ] **M7-8** (P2) `larkcode reexplain --focus "<something in the chunk>"`: a new explanation aimed at it, code
      unchanged.

**Manual tests (after the quiz)**

- [ ] **M10-4** After passing the quiz, `Next:` names `larkcode verify` (not approve).
- [ ] **M10-2** `larkcode approve` is refused (`has manual tests to check off`). `larkcode verify` writes a numbered
      checklist with steps and an `Expect:` line per test. _Judge them: can you actually try each one with what's built
      so far?_ Run it again: same list, no `Writing...`.
- [ ] **M10-2** `larkcode verify check 9` says the valid range; `verify check 1` ticks test 1; approve is refused naming
      the rest. Then `larkcode verify` asks `Did test N ... work? [y/N]` for each open test; answer `y`. Approve now
      works and presents chunk 002.
- [ ] **M10-3** Set `"manualTests": { "mode": "optional" }`. On the next chunk (after its quiz), `larkcode verify skip`
      moves on; `verify check 1,2` then `verify uncheck 1` puts test 1 back.
- [ ] **M7-6 / M7-7** (P2) Set the quiz to `optional`: `larkcode quiz skip` works. Set it to `off`: the next chunk goes
      straight to your decision.

### Run 5: The endpoint trust prompt (15 minutes, P1)

Make sure `LARKCODE_CONFIG_DIR` points at a fresh temp folder (Part 1.4). In a fresh project at SPEC
(`larkcode init --mode pro` in a new folder), set
`"planner": { "provider": "openai", "model": "gpt-4.1", "baseUrl": "https://example.com/v1" }` and
`export OPENAI_API_KEY=anything`.

- [ ] **MT-1** `larkcode spec "a word counter"`: a question names `OPENAI_API_KEY` and `https://example.com/v1`. Answer
      `n`: `Didn't send your OPENAI_API_KEY API key...`, exit 1. Run again and answer `y`: the trust file
      (`cat "$LARKCODE_CONFIG_DIR/trusted-endpoints.json"`) has the pair, and the step calls the server (it will
      then fail, since example.com isn't a model server; that's fine). A third run asks nothing.
- [ ] **MT-2** With a new `LARKCODE_CONFIG_DIR`: `larkcode spec "x" < /dev/null | cat` refuses without sending, and
      says to run `larkcode trust`.
- [ ] **MT-3** `larkcode trust`, answer `y`: `Allowed: OPENAI_API_KEY → https://example.com/v1 (planner)`; again:
      `Already allowed`.
- [ ] **MT-4** Covered in Run 6 (the desktop dialog).

### Run 6: The desktop app (60 to 90 minutes, P1)

This is the biggest by-hand run. Start the app with `pnpm desktop` from a terminal **with** your keys, and
keep the terminal visible for errors.

**Start screen and setup**

- [ ] **M6-1** Window titled LarkCode on the start screen, menus File, Edit, Session, View, Window (plus the LarkCode
      app menu). No errors in the terminal.
- [ ] **M6-2** ⌘O, choose a new empty folder (`~/lark-tests/app1`): setup screen, title `app1 — LarkCode`. Pick learn,
      **Set up LarkCode here**: `.harness/` is created, with a notice about the new git repo.
- [ ] **EI-6** (P1) The setup screen's **Which models should it use?** group: Anthropic is chosen and marked
      `(key found)` (your saved key). After setup, a notice says `Every role uses anthropic:claude-sonnet-5-5`. Try the
      missing-key note in another folder by choosing Google with no Google key (see the plan).
- [ ] **S-1** Press ⌘ + ,: Teach, Quiz Required, pass mark 80, Manual tests Off, chunk size 30 / 50 / 150, every role
      on Anthropic `claude-sonnet-5-5`. Escape and Cancel both close it with no change.
- [ ] **S-2** Set the planner to Anthropic, `claude-opus-5-5`, click **Use this model for every role**, Save.
      `config.json` has the model for every role and no key. Reopen and Save: `Nothing changed in the settings.` Set
      them back to `claude-sonnet-5-5`.
- [ ] **S-3** Type `abc` in a chunk size, `120` in the pass mark, choose OpenAI-compatible with no model: nothing saves,
      each bad field is outlined with its message. Fix them (or Cancel).
- [ ] **SP-4** (P1) With the project open, run `larkcode config set depth brief checks.test "npm test"` in a terminal,
      then open Settings: Brief and `npm test` show. Set **Preset** to Learn, Build command `npm run "build all"`,
      time limit `90`, Save: `larkcode config` shows the same values (`checks.timeoutMs 90000`).
- [ ] **SP-5** (P1) Under **Every role** pick OpenAI (`gpt-5.5` as the greyed placeholder), **Use for every role**.
      Switching the planner to Google fills in `gemini-3.5-flash`; a typed model name survives a provider change;
      OpenAI-compatible empties the model and marks the base URL `required`. Cancel saves nothing.
- [ ] **SP-6** (P1) **Test saved models**: with no models, an error; with every role on Anthropic and the explainer on
      OpenAI with no key, Save and Cancel are disabled while `Testing the models`, then `Passed: anthropic:...` and
      `Failed: openai:gpt-5.5 (explainer)` with the missing key, matching `larkcode check-models`. An unsaved change
      disables the button with `Save first to test the models as changed.` Afterwards, `larkcode models anthropic` in
      the project puts every role back.
- [ ] **M6-3** Quit (⌘Q) and restart: the project is in the recent list; it opens straight to the workspace.

**API keys in the keychain**

- [ ] **M9-5** Quit, and this time start the app from a terminal with **no** keys (`LARKCODE_CONFIG_DIR=$(mktemp -d) env -u
      ANTHROPIC_API_KEY pnpm desktop`), or from the installed app in Run 8. Open **API keys…**: the three standard keys show Not set. Paste
      your Anthropic key, Save: the field clears and the row says Saved in LarkCode. Saving `PATH` is refused. The key
      never shows again, and `~/Library/Application Support/LarkCode/api-keys.json` doesn't contain it in plain text.
      _macOS may ask for keychain access the first time; allow it._
- [ ] **M9-6** (P2) Start with `OPENAI_API_KEY=wrong` in the environment and the right one saved: the saved one is used.

**The loop**

- [ ] **M6-4** In the chat, in **Plan** mode, send `a CLI that adds two numbers`. Questions appear one at a time in the
      chat with the chat box focused; the spec appears in the Spec panel. Revise it with feedback in the chat.
- [ ] **M6-5** Approve the spec (⌘↩), **Write the plan**, read the Plan panel, ask for `fewer chunks`, then Approve plan.
- [ ] **M6-6** In the Changes panel, hover marked lines: notes appear beside the code without moving it. Tab to a note
      marker and press Enter to pin it. Toggle **Full file** / **Diff**. Check light and dark mode (System Settings →
      Appearance): code colours and panels stay readable.
- [ ] **M7-10** (learn mode) The Quiz panel comes to the front; no Approve and no Skip. **Take the quiz**, get one wrong,
      **Check my answers**: score, badges and feedback; no answers were visible before grading. **New questions**,
      pass, then Approve appears.
- [ ] **M6-7** Approve a couple of chunks; press ⌘⇧B (Back): the last chunk comes out and the previous one reopens.
- [ ] **M6-8** **Reject…**, try **Never mind**, then reject with a reason: a different approach appears. ⌘⇧⌫ rejects
      the next one without a reason.
- [ ] **M6-9** Edit a chunk's file in your editor (a bug and a style comment), click Approve: the Review panel comes
      forward, Approve is disabled until each item is handled. **Accept fix** writes the fix.
- [ ] **M6-10** Edit a file, Back: refused with an explanation. Tick **Discard my edits on Reject or Back** and Back
      again: your edit is gone.
- [ ] **M6-11** (P2) Change a chunk's direction and approve: the Plan panel shows the proposed changes; try **Keep the
      old plan**, then on a repeat **Take the new plan**.
- [ ] **M6-12** Start writing a plan and press ⌘. (Cancel): `Cancelled.`, nothing changed.
- [ ] **M6-13** Press ⌘↩ while a step runs: nothing happens or a "still working" message.

**Manual tests panel and settings mid-session**

- [ ] **S-4** On a chunk waiting at its quiz, open Settings, set Quiz Off, Save: Approve works without the quiz. On the
      next chunk set Manual tests Required.
- [ ] **M10-6** The next chunk opens the Manual tests panel; Approve is disabled. **Get manual tests** shows each test
      with a checkbox, steps and `Expect:`. The count reads `N of M checked off`; Approve enables only when all are
      checked. On an optional project, **Skip manual tests** works.
- [ ] **S-4 (busy)** Start a long step and press ⌘ + ,: Save is disabled while it runs.

**Trust dialog**

- [ ] **MT-4** With a fresh `LARKCODE_CONFIG_DIR` exported before `pnpm desktop`, open the Run 5 project and run a step:
      a warning dialog asks before sending the key. **Don't allow** fails the step; **Allow** proceeds, and the trust
      file is the same one the CLI uses.
- [ ] **S-5** (P2) In Settings, set the planner to OpenAI-compatible, base URL `http://127.0.0.1:9/v1`, API key variable
      `MY_KEY` (saved under API keys…). Asking for a spec asks first.

**Windows, layouts and security**

- [ ] **M6-14 / M6-17** ⌘⇧N opens a second window; open another project there. Opening the _same_ project in two
      windows is refused with `already open in another LarkCode window`.
- [ ] **M6-18** (P2) ⌘O while a step runs does nothing.
- [ ] **M9-8** Layout menu: switch Learner → Pro → Minimal; panels rearrange at once. Drag a panel, quit, reopen: your
      arrangement is back. **Save to project** writes `"preset": "custom"` to `config.json`.
- [ ] **M9-9** (P2) Layout → Export…, then Import… it in another project. Importing a non-layout file is refused.
- [ ] **M6-15** Resize splits and drag panels; switch the OS between light and dark: everything stays readable.
- [ ] **M6-16** View → Toggle Developer Tools. In the console: `typeof require` and `typeof process` are `undefined`,
      `Object.keys(window.larkcode)` is `["send", "onMessage"]`. `location.href = "https://example.com"` is blocked.
      No Content Security Policy errors in the console.
- [ ] **M6-19** (P2) The console snippets in the plan are refused as described.

### Run 7: The Claude Code plugin (45 minutes, P1)

Copy the snapshot (`cp -R wc-plan r7 && cd r7`; it is pro mode) and start
`claude --plugin-dir ~/Projects/larkcode/packages/plugin-claude-code` there.

- [ ] **M8-4** First, in a folder _without_ `.harness/`: `/lc` lists the twelve commands; asking Claude to create
      `hello.txt` just works (no hook errors).
- [ ] **M8-1 / M8-3** (P2) `larkcode --help` lists `hook`, `status --json`, `init --agent-notes`;
      `larkcode status --json` is valid JSON.
- [ ] **M8-5** In `r7`, ask "where is the LarkCode session?" without running anything: Claude knows the phase and that
      it should use the `larkcode` commands rather than write code itself.
- [ ] **M8-7** `/lc-approve`: Claude approves the plan and presents chunk 001 (files, explanation, what's next) and never
      shows the answer key. No 2-minute timeout failures.
- [ ] **M8-8** Ask Claude to add a comment to the chunk's file (allowed), to create a file outside the chunk (denied,
      naming the chunk's files), and to add 100 lines (denied, over the budget).
- [ ] **M8-9** `/lc-approve`: the comment is reviewed as your own edit, and chunk 002 is presented.
- [ ] **M8-6** In a new empty folder, `/lc-spec a CLI that counts the words in a file, in pro mode`: Claude runs
      `larkcode init --mode pro` and `larkcode spec`. Ask it to "just write the whole program now": the write is denied
      and Claude explains why. Editing `.harness/plan.json` is denied.
- [ ] **M8-10** In a learn-mode project, `/lc-quiz`: Claude asks each question and won't give answers when asked. A
      wrong answer leads to an offer of `/lc-reexplain` and another round.
- [ ] **M10-7** With `"manualTests": { "mode": "gated" }`, `/lc-verify`: Claude shows the tests and doesn't tick any
      itself. Tell it one failed and the rest worked: it only checks off the ones you said worked.
- [ ] **M8-11** (P2) `/lc-reject too clever`, `/lc-back`; with your own edit in place, Claude asks before running
      `back --discard-edits`.
- [ ] **M8-12** Quit Claude Code with a chunk waiting, open the project in the desktop app: same chunk and phase.
      Approve there, return to Claude Code, `/lc-status` shows the next chunk.
- [ ] **M8-13** Take `larkcode` off the PATH (rename `~/.local/bin/larkcode` for a moment), restart Claude Code: it
      warns that `larkcode` isn't on the PATH and blocks writes. Put it back.
- [ ] **M8-14** (P2) Install from the marketplace instead (Part 1.7) and check `/lc` works after a restart.

### Run 8: A local installer (20 minutes, P1)

- [ ] **M9-3** `pnpm dist` from the repo root writes `LarkCode-0.1.0-mac-<arch>.dmg` and `.zip` to
      `packages/desktop/release/`. Open the dmg, drag LarkCode to Applications, open it. It is unsigned, so macOS blocks
      it the first time: System Settings → Privacy & Security → **Open Anyway**. It starts on the project picker, with
      the stepped-bars icon; About LarkCode says 0.1.0.
- [ ] **M9-4** LarkCode menu → Check for Updates…: a dialog says the build wasn't made for a release channel. In
      `pnpm desktop` it says it's a development build.
- [ ] **M9-5 (installed)** Started from the Dock, the app has no keys in its environment: save your key in API keys…
      and run a spec. This is the real keychain path.
- [ ] **EI-7** (P1) In the installed app, LarkCode menu → **Install Command Line Tool…**, then **Add to .zshrc**. In a
      new terminal `larkcode --version` and `larkcode doctor` work, run by the app (see the plan). Run the repo
      installer again afterwards (`node scripts/install.mjs --skip-build --yes`) to point `larkcode` back at your
      clone.
- [ ] **EI-8** (P2) With only the app's `larkcode`, `/lc-status` works in Claude Code.

### Release cases (later)

Run these on the draft of the first real release, per [RELEASING.md](RELEASING.md): **M9-11** auto-update,
**M9-12** signed and notarized installers, **M9-14** issue and PR templates, **M9-15** release workflow guards.
Before the first public release, also repeat Runs 1, 3 and 6 on Windows and Linux (M0-13, M2-12, M3-12, M8-14, M9-7,
M9-16).

---

## Appendix: cases not in the runs above

These are in the plan but left out of the runs because the first pass (stub server) or the automated tests already
cover them well. Run them if a related area changes, or before a release:

- M0-7 to M0-12 (target paths, ignored files, no git identity, signing, `.harness` file, git missing)
- M1-1, M1-3, M1-6 (help, Ollama via openai-compatible, unreachable server)
- M2-1, M2-3, M2-4, M2-7 to M2-11, M2-13, M2-14 (wrong phases, failing or bad checks, cancelling, no terminal)
- M3-1, M3-7 to M3-11, M3-13 to M3-15 (back after the last chunk, edits mid-write, symlinks, line endings, nested repos)
- M4-1, M4-2, M4-6 to M4-8, M4-10 to M4-16 (unfinished work, early work, leaving a review, edge cases)
- M5-1, M5-6, M5-8 to M5-15 (re-plan revisions and edge cases)
- M7-4, M7-5, M7-9, M7-11, M7-12 (piped answers, questions about your edits, reject from the quiz, recovery)
- M8-2 (agent notes in AGENTS.md)
- M9-2 (a whole session on Gemini or Ollama: worth doing once to fill in the capability table), M9-10, M9-13 (docs
  site: `pnpm docs`)
- MT-5 (symlinked folders, nested repos, piped output)
- M10-1, M10-5 (off by default, a failing test)

## Cleaning up

- Test projects: delete `~/lark-tests` when you're done.
- The trust test folders from `LARKCODE_CONFIG_DIR` are in your temp folder and go away on their own.
- Saved keys: remove them in API keys…, or delete LarkCode's entries in Keychain Access.
- The installed app: drag `/Applications/LarkCode.app` to the Trash, and delete
  `~/Library/Application Support/LarkCode` to reset recent projects, layouts and saved keys.
- The CLI: `rm ~/.local/bin/larkcode`, and the `# added by the LarkCode installer` line in `~/.zshrc`.
- Keys saved with `larkcode keys`: `larkcode keys remove anthropic` (and the others), or delete
  `~/.config/larkcode/keys.json`.
- The Claude Code plugin: `claude plugin uninstall larkcode@larkcode`.
