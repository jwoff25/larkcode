# LarkCode — Project Plan

> **LarkCode** (packages `@larkcode/*`, command `larkcode`). A coding harness that does the opposite of "vibe coding": the agent
> designs and writes the whole solution privately, then delivers it to you in
> ~50-line chunks, each with an explanation, a "what's next", and (optionally) a
> quiz you must pass before moving on. You can edit any chunk; the harness
> reconciles your changes with the plan while drifting as little as possible.

## 1. Goals and non-goals

### Goals

- **Understanding over throughput.** Every line of generated code is presented, explained, and approved by a human before the next one is written.
- **Two audiences, one engine.**
  - _Learners_: deep explanations, quiz gating, "predict the next chunk".
  - _Experienced devs_: short "why" notes, a visible plan, fast approval, quizzes off. You always know what the agent is doing and why.
- **The human stays in charge.** User edits always win. The harness fills gaps, flags mistakes (it never fixes them silently), and adapts the plan as little as possible.
- **Open source and model-agnostic.** Bring your own model: Anthropic, OpenAI, Google, local models via Ollama, or anything OpenAI-compatible.
- **Two ways to run it:**
  1. **Agent-tool mode**: file-based state that works from a terminal and in existing agent tools (Claude Code, Cursor,
     etc.).
  2. **LarkCode desktop app** (Electron, macOS/Windows/Linux): a purpose-built UI with a customizable panel layout (annotated code, description, what's next, quiz, plan, history).

### Non-goals (for v1)

- Autonomous, unattended coding. That is the point of the project.
- Hosting or cloud sync. Everything runs locally.
- Its own editor. Users edit in their own editor, and the harness watches the working tree.

## 2. Architecture

```
                         ┌────────────────────────────────────────┐
                         │              @larkcode/core            │
                         │  state machine · state store · git     │
                         │  line budget · diff classifier glue    │
                         │  agent roles (planner, chunker,        │
                         │  explainer, reconciler, quizmaster)    │
                         └───────────────┬────────────────────────┘
                                         │ uses
                         ┌───────────────▼────────────────────────┐
                         │          @larkcode/providers           │
                         │  ModelProvider interface + adapters    │
                         │  (anthropic, openai, google, deepseek, │
                         │   qwen, kimi, glm, minimax, ollama,    │
                         │   openai-compatible)                   │
                         └────────────────────────────────────────┘
          ┌──────────────────────────────┼───────────────────────────────┐
          │ embeds                       │ embeds                        │ reads/writes files
┌─────────▼─────────┐   ┌────────────────▼─────────────────┐   ┌─────────▼───────────┐
│  @larkcode/cli    │   │  @larkcode/desktop  (Electron)   │   │  agent-tool mode    │
│  terminal UX,     │   │  ┌────────────────────────────┐  │   │  (agent-tool        │
│  `larkcode open`  │   │  │ main process: core, git,   │  │   │   integrations:     │
│  launches desktop │   │  │ file watcher, keychain     │  │   │   Claude Code       │
└───────────────────┘   │  └─────────────┬──────────────┘  │   │   plugin, etc.)     │
                        │      typed IPC (preload bridge)  │   └─────────────────────┘
                        │  ┌─────────────▼──────────────┐  │
                        │  │ renderer: React UI,        │  │
                        │  │ dockable panels (sandboxed)│  │
                        │  └────────────────────────────┘  │
                        └──────────────────────────────────┘
```

### Key principles

- **Core is headless.** It has no UI code. It exposes a typed `Session` API plus an event stream, and its RPC protocol works over any transport. The desktop app uses Electron IPC. A WebSocket transport can be added later for a VS Code extension or a browser mode without changing core. The CLI and the desktop app are both thin clients.
- **Electron security baseline:** `contextIsolation` on, a sandboxed renderer with no Node access, and a preload script that exposes only the typed `Session` API. API keys are stored in the OS keychain via Electron `safeStorage`. Only core in the main process makes network calls to model providers.
- **The state folder is the single source of truth on disk.** The app and agent-tool mode read and write the same
  format, so you can switch between them in the middle of a session.
- **The model never writes to the project directly.** Core applies chunks only after validating them (line budget, files are inside the project, the build check passes).
- **Every role has a JSON output schema.** Outputs are validated (zod), and failed validations are retried. That is what makes BYO models workable: weaker models fail loudly instead of drifting quietly.

### Monorepo layout (pnpm + Turborepo, TypeScript)

```
packages/
  core/        # engine, state machine, store, git, roles, prompts
  providers/   # ModelProvider interface + adapters
  i18n/        # the languages of LarkCode's own text, and the Japanese catalogue
  schema/      # zod schemas + JSON Schema export for the state files & RPC
  rpc/         # transport-agnostic RPC protocol (IPC now, WebSocket later)
  cli/         # `larkcode` binary
  ui/          # React renderer (panels, annotation layer) — no Electron imports
  desktop/     # Electron shell: main process, preload, packaging, auto-update
  plugin-claude-code/   # agent-tool integration (slash commands + hooks)
evals/         # scripted scenarios + scoring
docs/
```

### Stack decisions (proposed)

| Concern           | Choice                                                                            | Why                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Language          | TypeScript (Node 20+)                                                             | Shared types across core, server, and UI; largest OSS contributor pool                                |
| Model abstraction | Vercel AI SDK (`ai`) behind our own `ModelProvider` interface                     | Mature multi-provider support and structured output. Our own interface lets us swap it out later.     |
| Validation        | zod → JSON Schema                                                                 | Same schemas validate model output, the state files, and RPC                                          |
| Git               | The system git via `execFile` (argument arrays, timeouts, abort signals)          | Reliable diff, worktree, and commit support                                                           |
| Desktop shell     | Electron, with electron-vite (dev/build) and electron-builder (packaging)         | Core runs directly in the main process with no separate Node runtime; mature cross-platform packaging |
| Auto-update       | electron-updater from GitHub Releases                                             | Free for OSS, no update server to run                                                                 |
| UI                | React + Vite (renderer)                                                           | Kept free of Electron imports so a browser or VS Code version stays possible                          |
| Panel layout      | `dockview`                                                                        | Dockable, tabbable, savable layouts out of the box                                                    |
| Code rendering    | Shiki for highlighting plus a custom annotation layer (Monaco as an option later) | Lightweight, accurate highlighting, full control over hover regions                                   |
| Transport         | JSON-RPC 2.0 messages over Electron IPC (WebSocket adapter later)                 | One protocol shared by every client                                                                   |
| License           | Apache-2.0                                                                        | Explicit patent grant for contributors                                                                |

## 3. Data model (the state folder)

LarkCode keeps a project's state outside it, as Claude Code and Codex do: `<config folder>/projects/<name>-<hash>/`,
where the hash is of the project's real path (`projectStateDir`). The project itself holds only code and the user's own
skills (`.larkcode/skills/`). `openProjectState` runs before any client reads the state: it moves the `.harness/` folder
older versions kept in the project (copied, checked, then removed), and finds the state of a project whose folder was
moved or renamed (`project.json` names a folder that is gone, and the repository has the session's last checkpoint).
Checkpoints still hold a copy of the state, under `.harness/` in their git tree, so `back`, restarts and recovery bring
project and state back together; the working tree never has that folder.

```
<name>-<hash>/
  project.json       # the project folder this state belongs to
  config.json        # models per role, mode, depth, quiz and manual test settings, budgets, check commands
  request.md         # the user's original request
  spec.md            # design spec + decisions log (human-readable)
  plan.json          # ordered chunks (see below)
  cursor.json        # { chunkId, phase, approvedSha, attempt }
  conventions.md     # learned user style
  answer-key.json    # where the hidden reference implementation lives (git commits, see section 4)
  replan.json        # the latest minimal re-plan: what changed, the plan diff and the drift
  chat.json          # the desktop chat: its turns, its mode (code, plan or explain) and a summary of the older turns
  assets/            # the files sent in the chat, under their own names
  attachments/       # files attached before assets/ existed, named <sha256>.<ext>
  margin-notes.json  # saved explanations, each anchored to a hash of the lines it explains
  file-summaries.json # what each file is for in plain language, from the last approved chunk that changed it
  queued-fixes.json  # fixes the user asked for that wait to join the plan
  big-requests.json  # big requests that wait to join the plan, or to become the next one
  resume.json        # what an interrupted step had finished (model replies, check runs, answers), to resume it
  skills.json        # the user's skills the planner chose for the current task (written with the HLD)
  design.json        # the task's design system (kit and tokens) and design references (written with the HLD)
  design-drafts.json # the HLD and LLD as the models returned them, so feedback is answered with corrections
  design/            # the design references' images: attached pictures and screenshots of linked pages
  past-tasks/        # the request, designs and plan of each finished task, copied as the next one starts
  chunks/
    003/
      chunk.json     # code changes + annotations (see below)
      quiz.json      # questions, user answers, scores
      manual-tests.json # manual tests suggested for the chunk and which are checked off
      review.json    # diff classification + reconciliation result
  log.jsonl          # append-only event log (every transition, model call, check run and throwaway test)
```

JSON and text files are written atomically (temp file, flush, rename). A broken state folder never stops a project
opening: `checkHarness` lists each bad file with how it is fixed, and `recoverHarness` repairs it in place (side
files such as the chat or a quiz start again, bad log lines are dropped, a session stopped mid-review goes back to the
chunk's decision), restores the state folder from the newest sound checkpoint, or removes it to set up again. Each backs
the old files up first, in a `before-repair-*`, `before-restore-*` or `before-start-fresh-*` checkpoint.

### `plan.json` chunk entry

```jsonc
{
  "id": "003",
  "title": "Parse CLI flags into a Config object",
  "intent": "Introduce Config type and parseArgs(); no I/O yet",
  "files": ["src/config.ts"], // >1 file is allowed but penalized by the chunker
  "estLines": 45,
  "dependsOn": ["002"],
  "verify": "npm test -- config", // or a plain-language check
  "status": "pending", // pending | presented | approved | partial | skipped | superseded
  "attempts": [], // rejected approaches (so we don't repeat them)
  "boilerplate": false // boilerplate chunks get a bigger budget
}
```

### `chunk.json`: the annotation format (this is what drives hover)

```jsonc
{
  "id": "003",
  "baseSha": "<snapshot of the project just before the chunk>",
  "appliedSha": "<baseSha with the chunk's files written over it>",
  "source": "generated", // generated (just in time) | answer-key | regenerated (rewritten to fit the user's changes) | alternative (after a rejection)
  "changes": [{ "file": "src/config.ts", "patch": "<unified diff from baseSha>" }],
  "summary": "…overall description…",
  "annotations": [
    {
      "file": "src/config.ts",
      "range": { "startLine": 12, "endLine": 18 }, // post-apply line numbers
      "kind": "block", // block | line | why | warning
      "text": "Defaults are applied before flags so…"
    }
  ],
  "fileSummaries": [{ "file": "src/config.ts", "summary": "…what the file is and does…", "before": null }], // before: how it read before the chunk
  "whyNotes": [{ "decision": "Hand-rolled parser", "alternative": "yargs", "reason": "…" }],
  "next": { "title": "…", "summary": "…", "connectsVia": "parseArgs() return value" },
  "verify": "npm test -- config"
}
```
Annotations are anchored to post-apply line ranges, and core re-anchors them if the user edits. The UI only renders this data and never calls models itself.

## 4. Session lifecycle (state machine)

```
INIT → SPEC → SPEC_REVIEW → ANSWER_KEY → PLAN → PLAN_REVIEW
   → loop:
       GENERATE_CHUNK → PRESENT → [QUIZ] → [VERIFY] → AWAIT_DECISION
           approve  → CHECKPOINT → next
           edited   → RECONCILE → (REPLAN_REVIEW?) → CHECKPOINT → next
           reject   → ALTERNATIVE → REPLAN (minimal) → PRESENT
           back     → REWIND to previous checkpoint
   → DONE
```

| Phase          | Role       | Output                                                                                                                                                                       |
| -------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SPEC           | planner    | Asks clarifying questions, then writes `spec.md`. **The user must approve it.**                                                                                              |
| ANSWER_KEY     | planner    | Full implementation, committed under `refs/larkcode/answer-key/`. It must build and pass tests in a temporary worktree.                                                      |
| PLAN           | chunker    | `plan.json`, ordered so that every chunk leaves the project building. Types come before their uses, one concept per chunk, tests next to code, single-file chunks preferred. |
| GENERATE_CHUNK | chunker    | Writes chunk N fresh from the spec, the plan entry, the **current real code**, the conventions, and the matching part of the answer key                                      |
| PRESENT        | explainer  | `chunk.json` annotations, summary, why-notes, next, verify                                                                                                                   |
| QUIZ           | quizmaster | See section 6                                                                                                                                                                |
| VERIFY         | explainer  | Manual tests for the user to try by hand and check off; see "Manual tests (M10)"                                                                                             |
| RECONCILE      | reconciler | See section 5                                                                                                                                                                |
| CHECKPOINT     | core       | Git commit (or a ref under `refs/larkcode/`), then update `cursor.json` and `log.jsonl`                                                                                      |

### From request to plan (M2)

The CLI drives the first phases with `larkcode hld <request>` (or `spec`), `larkcode approve`, `larkcode lld` (or
`plan`) and `larkcode status`.

The user sees two design documents. The spec is the **High Level Design (HLD)**, `spec.md`: title, description,
background, a suggested tech stack (area, choice, reason), user and functional requirements, at most two
architecture diagrams, risks with mitigations, assumptions, out of scope, checks and the decisions log. It names no
code or files: `missingDiagrams` (`spec.ts`) rejects code spans, fenced code and file names in its prose (product
names such as Node.js pass) and asks once more, and its schema refuses flow diagrams. The plan is the **Low Level
Design (LLD)**: for just-in-time chunking the chunker's outline starts with a `design` (`LldDesignSchema`,
`outline-plan.ts`: overview, file structure, diagrams, data schemas) rendered to `lld.md` beside `plan.json`. A new
project's full LLD needs an architecture diagram and a UML flow diagram (`lldIssues`), and no code block in it may run past 15
lines, so it shows parts of important functions or pseudocode, never whole functions. The chunk writer gets `lld.md`
with the HLD, and it is deleted with the plan on a restart from the spec or a new task. Answer-key plans have no
`lld.md`. The app's Plan panel switches between the HLD and the LLD; the LLD shows `lld.md` above the chunks.

In a project that already has a program (`hasProgram`, `changes-only.ts`), both documents describe only what the work
adds or changes: `HLD_CHANGES_RULE` and `LLD_CHANGES_RULE` go with the request. The unchanged stack is one sentence
(`existingStack`) above a tech stack table of only the changes, diagrams show new and changed parts and flows with what
they connect to, mocks show the screens that change, and the file structure lists the files the plan touches. Diagrams
are optional there, since the architecture and the flows may stay as they are. The HLD's design system lists only what
those screens use; `design.json` keeps the whole of it (`continuedDesignSystem`) for the checks and the design review.
Later steps learn the rest of the stack from that sentence and from the project's own files.

- **SPEC.** The planner sees the request and a snapshot of the project (git's file list without ignored files, the state
  folder or `.git/`, plus the project's env files with their values hidden; text contents of the files relevant to the request, see "Context window"). When
  files are left out, the planner and chunker first explore the project on demand (`ProjectExplorer`: search with a
  regular expression, read a file or a range of its lines, list a folder; up to three rounds, read only, the same files
  the snapshot may show), as Claude Code and Codex do, so the plan builds on code the snapshot couldn't hold. Re-plans
  and alternatives, which show only a few files, always may. On a terminal it asks up to five clarifying questions, each
  with up to four suggested answers the user can pick by number or ignore for their own answer (or leave blank to let
  the planner decide); otherwise it records its assumptions instead. The structured spec is rendered into `spec.md`, and
  the request is saved in `request.md`. The user's answers and their feedback on the HLD follow the quoted request word
  for word (`userWords`), since the LLD, the chunks and the reviews read only the HLD, and the LLD's prompt has them
  checked one by one. The spec also proposes the project's `setup`, `build` and `test` commands
  (argument arrays, never shell strings), stored as `checks` in `config.json` where the user can change them.
  `larkcode spec --feedback` revises the spec from the current `spec.md`, including the user's own edits. The HLD's
  Architecture section holds numbered Mermaid figures; the flows (UML sequence, activity or state diagrams, class
  diagrams when types are central) go in the LLD. Core checks each diagram's Mermaid type against its kind, and asks the
  planner once more when a full HLD leaves out the architecture diagram or names code; if that fails too, the HLD is
  kept as it is. Quick changes need no diagrams. The desktop app draws fenced `mermaid` code blocks as images (Mermaid
  loaded on first use, strict security level, SVG text labels), so its images need nothing beyond the renderer's content
  security policy.
- **Writing.** Every prompt whose output a person reads ends with `writingGuide(kind)` (`writing-guide.ts`): shared
  principles distilled from the MIT Mayfield Handbook of Technical & Scientific Writing (purpose and reader;
  accuracy, clarity, conciseness, coherence, appropriateness; paragraphs, sentences, words), then rules for that kind
  of text (spec, questions, plan, explanation, chat, quiz, review, manual tests, code comments).
- **Approval** of the spec takes the `spec` checkpoint. The answer key and every stage build on that commit.
- **Chunking.** `config.json`'s `chunking` picks how a plan's code is written. The default (absent or
  `just-in-time`) skips the answer key: PLAN outlines the chunks and GENERATE_CHUNK writes each one against the real
  project (see "Just-in-time chunks" below). `answer-key` keeps the original flow described in the next two bullets:
  a hidden reference implementation cut into build-checked stages. An answer-key plan takes much longer to write
  (the whole project is generated and rebuilt for every failed round), so it is opt-in.
- **ANSWER_KEY** (answer-key chunking only). The planner writes every file it adds or changes, in full. Core commits
  them on top of the checkpoint with a throwaway index (objects only: the working tree, HEAD and index are untouched)
  and points `refs/larkcode/answer-key/final` at the commit. Instead of a worktree inside the state folder (which git
  would treat as an embedded repository inside checkpoints), checks run in a temporary linked worktree under the system
  temp folder: setup, build and test, with credential-like environment variables removed because the code is
  model-written. A failure goes back to the planner with the command's output, up to three rounds. `answer-key.json`
  records the base, the commit, the files and which checks passed or were skipped (no command configured).
- **PLAN** (answer-key chunking). The chunker splits the answer key into chunks. Where several chunks build up one file, every chunk but
  the last gives that file's full contents after it (`intermediate`); the last one's contents are the answer key's.
  Core rejects plans that don't add up (ids out of order, forward dependencies, files the answer key doesn't change
  or doesn't deliver, missing or extra intermediate contents) inside schema validation, so the model gets the
  problems back. It then commits each chunk's result as a chained stage commit
  (`refs/larkcode/answer-key/stages/NNN`), counts the changed lines per stage (`estLines` is that real count),
  checks the line budget, and runs the build command on every stage in order. Problems go back to the chunker, up
  to three rounds; chunks over the line budget alone don't cost a round (see Line budget). The last stage's tree is the answer key's tree.
- **PLAN_REVIEW.** `larkcode plan` shows the plan; `larkcode plan --feedback` rewrites it (the answer key is kept);
  `larkcode approve` moves to GENERATE_CHUNK at chunk 001, where M3 takes over. The stage commits are the "matching
  part of the answer key" GENERATE_CHUNK uses.

### Just-in-time chunks

The default. A whole-project answer key cost most of the planning time (in one real session, three full generations
and three full re-chunkings with 19 builds took about an hour, and a plan that still didn't build was kept), and
slicing finished code pushed the chunker towards delivering it design-first (all types, then all constants).

- **PLAN.** One chunker call (`writeOutline`, `outline-plan.ts`) and no builds. Each chunk lists, besides title,
  intent, files, dependencies and verify, its `items`: every function, class, component, route, type, constant,
  config value, dependency, script and test it adds or changes, with the file, `add` or `change`, a `detail` (the
  signature, values or behaviour) and, for support items (type, constant, config, dependency), `usedBy`: the item of
  the same chunk that uses it. Together the items must cover the spec, so later chunks stay on target. Core checks
  the outline inside schema validation, so the model gets the problems back (`outlineIssues`): ids in order, no
  forward dependencies, every item in a listed file and every file with an item, nothing added twice or changed
  before it exists, every support item used by another item of its chunk, and no program code (`fileKind` `code`)
  in a chunk marked boilerplate. `estLines` is the chunker's estimate. `answer-key.json` records only the base, with
  `chunking: "just-in-time"`, no files and no stages; any answer-key refs are deleted.
- **GENERATE_CHUNK.** The chunker writes the chunk (`generateChunk`, `chunk-generate.ts`) from the spec (with its
  decisions log), the conventions, the plan entry and its items, the later chunks' items (to leave alone), the check
  commands and a snapshot of the project as it is now. Core commits it on the base checkpoint and checks it: every
  type, interface, enum and SCREAMING_CASE constant the chunk newly exports (TypeScript and JavaScript) must be used
  by the chunk's own non-test code (`unusedSupport`), then setup, build and, when a test changes, the tests. Problems
  go back for up to four rounds. A chunk that never passes is still shown: the attempt that got furthest (past
  setup, then the build, then the tests) is delivered with a `chunk-unchecked` warning naming the failing check and
  its error, for the user to have fixed in the chat or by rejecting it (see "Fix rounds" below). A chunk that builds but keeps adding unused support code is kept after the last round, with a
  `chunk-unused-support` warning.
- **Current dependency versions and fixes** (`dependency-versions.ts`). Models write the package versions they were
  trained on, sometimes a major release behind, and an old release's bugs (Next.js 15's Google Fonts loader crashed
  every build of one real session) can't be fixed in the chunk's code. So before the first check, a chunk, rewrite or
  alternative whose manifest adds a package at an older major version than its registry's newest release is sent
  back once with the newest versions named. Manifests read: `package.json` (npm, asked through the project's own
  `npm view <name> version`, so its `.npmrc` applies), `requirements*.txt` and `pyproject.toml` (PyPI JSON API,
  PEP 621 arrays and Poetry tables), `Cargo.toml` (crates.io), `Gemfile` (RubyGems), `composer.json` (Packagist) and `pom.xml` / `build.gradle(.kts)`
  (Maven Central `maven-metadata.xml`, names `group:artifact`, `${property}` versions filled in). Go modules are left out:
  their major versions live in the import path. Packages the manifest already had are left alone, calendar versions
  (2025.1) aren't majors, a lookup that fails counts as unknown, and `LARKCODE_NO_REGISTRY=1` turns lookups off (the
  test suites set it). A chunk written in a loop hears it right after it writes the manifest instead. The answer key (answer-key chunking) gets the same check. Each fix round's answer is merged over the previous attempt (`withOmittedFiles`), so a fix
  that resends only the file it corrected no longer drops the rest of the chunk.
- **Replies cut off at the output limit.** An explanation that runs past 32,000 tokens is stopped by LarkCode itself
  (`maxReplyTokens`) and asked for again, as one that repeats itself goes on to the model's own limit. The chunk prompts state the line budget as a guide (`lineBudgetLine`:
  "about N lines … don't count lines while you work"): "at most N lines" sent DeepSeek on the Token Plan, which ignores
  the thinking budget, into recounting its draft until all 32k output tokens were reasoning. After a cut-off reply,
  `generateObject` retries with `thinking: false` (reasoning off, or as low as the model goes, for that
  request) and doesn't resend the partial reply. A long one is asked for in full with fewer words
  (`LONG_REPLY_CUT_OFF_FEEDBACK`): "keep every text field short" had shrunk a 34 KB LLD to 4.5 KB. DeepSeek V4 on Model
  Studio gets 128,000 tokens for its reply (`DEEPSEEK_REPLY_TOKENS`), since a 28-chunk LLD needs about 40,000. A fix round the chunker still can't answer (`fixRoundGaveUp`) ends
  the rounds: the attempt that got furthest is shown with the `chunk-unchecked` warning instead of the step failing.
- **Crashes inside a package** (`dependency-crash.ts`). A failed build or test whose trace lies entirely in installed
  packages (node_modules, site-packages, the Cargo registry, the Go module cache, gems, Composer's vendor folder, the
  Maven and Gradle caches, or jars named in Java frames) or the language's runtime,
  never in the project's own files, and that names an error is a crash in that package. The checks run once more
  (uncached, `CheckWorktree.runAgain`) to catch a flake, such as a download inside the package; a pass keeps the
  chunk with a note. Otherwise the chunker hears the package is at fault, with the registry's newest version when the
  manifest or trace is a major release behind, and is told to upgrade it or work around it. The same package crashing
  again ends the step with a plain explanation instead of spending the remaining rounds rewriting code that isn't at
  fault; the attempt is still delivered, marked as failing. The answer key gets the same handling.
- **Chunks written in a loop** (`chunk-loop.ts`, `files-writer.ts`). A chunker whose API takes tools
  (`capabilities.toolCalls`) and whose window is at least 32,000 tokens works on a chunk, a rewrite, an alternative or
  a review's fix step by step: `read_file`, `search`, `list_files`, `edit_file`, `write_file`, `delete_file`,
  `run_checks` and `finish`. `edit_file` makes the edits that fit and asks only for the others. Files outside the
  chunk's own may be edited where the chunk needs it, but not written whole or deleted (tool config files may be). Its changes live in memory and in git objects, and its checks run in the check worktree, so nothing reaches
  the user's folder before LarkCode's own checks have passed on what it hands over (the same budget, path, wiring,
  package and base comparison checks as ever; a check run on the same tree is reused, see `rememberingRuns`). Problems
  LarkCode finds go back into the same conversation, without a separate diagnosis. Limits: 40 requests and 8 check
  runs per stretch, 4 replies in a row that get nowhere, the same call 3 times; a model that goes silent, or whose reply breaks off because its server failed (`hasBrokenOff`), is asked once more, as every role is for an object; older tool output is cleared once the
  conversation takes 75% of the prompt's room. `FilesWriter` falls back to the one-reply way below, for good in that
  chunk, when the API refuses the tools (then also for the model's later chunks, until LarkCode restarts) or the model
  gets nowhere. `chunks.loop` in `config.json` turns loops off. Every step sends the whole conversation again, so
  `LoopSpending` counts the input tokens the provider's prompt cache didn't serve, over the chunk and the fixes for its
  reviews. Past 500,000 the model gets one more step to finish, and everything after that is one reply, without
  look-ups or a separate diagnosis. Models on the user's computer (`capabilities.isLocal`) aren't counted. OpenAI
  requests carry a `prompt_cache_key` per conversation (and on a ChatGPT plan the same value as a session header, which is
  what its cache goes by), so the steps reach the servers that hold its cached prompt. The key covers the system prompt
  and the first 2,000 characters, so other conversations that start with the same design share it. A long explanation's
  notes are asked for 5 seconds after the rest (`NOTES_WAIT_MS`), when the cache has what they start with.
- **Lean start** (`lean-start.ts`, `chunks.lean`, on by default). Most of a loop's input is its first
  request, sent again with every step. With it, a just-in-time chunk's loop starts without the mocks the
  chunk doesn't build, the HLD's background, risks, checks and skills, and the LLD's file
  structure and diagrams. The request names what it leaves out, and `read_design` returns any of it, word for word. The
  mocks the chunk builds stay whole; when its plan entry names none, all of them do. The project takes at most 8,000
  tokens besides the chunk's own files, and a chunk that builds a mock isn't given LarkCode's built-in design skills
  (`TextRequest.omitSkills`). What the logic and design reviews find goes back into the conversation that wrote the
  chunk, unless that conversation went on to a fix that was dropped (`ChunkLoop.holds`). Both reviews read the same
  version at the same time, and what they find is fixed in one go; the logic review gets the designs in full. The design
  review is `thorough`: it compares where things are on the page with the mock (`mock-placement.ts`, no model), sends
  back minor problems too, and has the reviewer look again after the fixes. So does the logic review, for any kind of
  code, and what they still find gets one more fix. As no review follows that one, the reviewer compares the page before
  and after it (`spoiled`). When the page got worse, the chunker tries once more on the version before,
  which is kept when that doesn't help, with what is still open told to the user; or, when the fix also dealt with bugs,
  the chunker puts right what it spoiled, and that is compared as well before it is kept. The page's audit also finds texts that are there but hidden behind something
  else (`covered` in `page-audit.ts`). The logic review is `thorough` too: it lists each requirement
  and traces a tricky input through the code for it, and proves a problem with a test file, which LarkCode runs: one
  whose test passes is dropped. Each problem also names the words of the design it breaks, which the chunker checks
  first: a failing test shows what the code does, not that it is wrong. It asks for little thinking
  before the answer (`TextRequest.effort`), as tracing the requirements in the answer is most of it. The design review compares each width with the
  mock part by part. The chunker can run one test file (`run_test`, `single-test.ts`), also a throwaway one (kept in the log, and on macOS unable to write outside its copy, `write-sandbox.ts`) that never
  enters the chunk, on its changes or on the project before them. It is offered when LarkCode can narrow the project's test command to one file. While the model writes, dependencies are installed and the project
  as it was is checked (`CheckWorktree.runAhead`), to compare a failure with, and the pages before the chunk are opened then too, in a worktree of their own
  (`openEarlierPages`). The explanation is
  written while the reviews run, and corrected when they change the chunk (`explainingAhead`), as it is after a fix the user
  asks for (`explain-fix.ts`). To keep the prompt cache, whatever LarkCode says
  goes into the last tool result, a reply without a tool call counts as `finish` once the checks have passed, and a
  model is stopped at three quarters of its thinking budget and told to act on its thoughts (`TextRequest.keepsCache`),
  as a cached prompt costs little to send again. After such a stop it works without thinking for up to four steps, or until
  it runs a check or a test (`MAX_ACTING_STEPS`): free to think again at once, it used up the limit again for each small edit. A model that
  answers in one reply still gets the designs in full. `pnpm replay <project> --chunk <title>` writes a chunk of a real project again
  both ways, on copies, and reports what each used, its checks, how its page differs from the mock, and its code
  (`packages/desktop/src/replay`). It calls real models. With `--phone-design <file>` the copies get the
  design in that file, which the planner makes the first time: the project's, with its mocks drawn for a phone too. `pnpm bench <project>` does the same with the small projects in
  `bench/` (an API, a bug fix, a refactoring, a command line tool and three harder ones), and scores each chunk with tests the model never
  sees: the chunk's own tests come from its author, so they can't tell what the author missed.
  `pnpm bench <project> --reviews <results folder>` has only the logic review read chunks a bench wrote before
  (`review-bench.ts`), to compare reviews by what they find and what they take.
- **Explanations in parts** (`explain-parts.ts`). From `MIN_LINES_FOR_PARTS` added lines on, the notes on lines are
  written apart from everything else, by up to three requests with different files, all at the same time and with the
  same input; each is checked on its own. A correction, a small chunk and a model on Ollama, which answers one request
  after the other, stay with one. `pnpm bench <project> --explanations <results folder>` compares both ways.
- **Logic review** (`logic-review.ts`). A chunk that passed its checks is read by the planner's model for bugs and for
  things its intent or items ask for that aren't there. A bug must quote code that is really in a changed file, or it is
  dropped. What is left goes to the chunker, which may keep code it finds is right; when no fix passes the checks in 2
  rounds, the chunk stays as it was. A failed review never stops the chunk. `chunks.review` turns it off.
- **Small edits** (`file-edits.ts`). The chunker returns each file it changes in a chunk, a rewrite or an alternative
  as `edits` (`{find, replace}`, applied in order, each `find` exactly once in the file) or, for a new or mostly changed
  file, as whole `content`. `runFilesRole` applies the edits to the previous attempt's version of the file, else the
  one the chunk applies to, so everything after it works on whole files. When an edit doesn't match, the edits that did
  are kept, and the model is shown the file and asked for the failed ones; no check round is spent. The answer key's fix
  rounds and the reconciler's bug fixes work the same way.
- **Corrections instead of rewrites** (`repair.ts` in providers). When a reply of 2,000 characters or more is readable
  but fails its schema, or a prompt asks for an earlier answer to be corrected (`RolePrompt.draftOf`: the HLD draft, the
  chunk plan, a re-plan), the model returns only the changes (`<name>_repair`: JSON Pointer paths to set, insert
  at, remove or replace text in), and the corrected whole is validated as ever. Values written as plain JSON and an entry's fields
  beside its path are read as meant (`readRepair`). Corrections that can't be used are asked for once more, on top of
  those that can; after that the whole value is written again. The explainer's line ranges, file names and coverage are tidied without asking (`tidyExplanation`).
  Feedback on the HLD or the LLD is answered the same way: `design-drafts.json` keeps both as the models returned them,
  and one that still renders to the document on disk is corrected in place. A document the user edited, new files, and
  replies cut off or unreadable are written whole.
- **Thinking limit** (`thinking.ts` in providers). The adapter stops a request that thinks too long and asks again with
  the thoughts so far, once, for every model but those that pace themselves (Anthropic, OpenAI and Google, also behind
  an OpenAI-compatible server: `isSelfPaced`). The second request turns thinking off where the model can (DeepSeek,
  Qwen, Kimi K2.5 and K2.6, GLM up to 5.2, MiniMax M3), else down to low (`quickOptions`); a setting the server refuses
  is dropped for the next. The limit grows with the prompt (`thinkingLimitOf`), since a stop costs that prompt again,
  is higher for makers whose models think hard by default (Kimi, GLM, MiniMax, unknown servers) and lower in a small
  context window. Thinking in `<think>` tags counts too (`InlineThoughts`). A
  model-call log event has `stoppedInputTokens` for such stops and `retryReason` when a reply was asked for again.
  Models also draft a chunk's code in their thoughts and then write it again. Stopping them there, after 20 or 60 lines,
  was measured with `pnpm bench` and taken out: the first step got shorter, the chunk didn't, and the logic review found
  more faults, since drafting is how a model finds the unusual cases.
- **Tests on every chunk** (`smokeSteps`). Once the project has a test file, its test command runs after every chunk,
  so a chunk that breaks an earlier feature is sent back. Tests that failed the same way before it are excused
  (`compareWithBase`, `newTestFailure`), and a chunk meant to change tested behaviour may update that test, wherever it
  is (`EXISTING_TESTS_RULE`).
- **Fix rounds** (`fix-diagnosis.ts`, `RETURN_FIXED_FILES`). A fix round after a failed check works as the chat
  does: it looks first, then diagnoses, then writes. The chunker looks at the project again with the error in hand
  (`ProjectExplorer.lookAgain`, a fresh allowance of 12 tool calls and 60k characters, focused by `FIX_LOOK_FOCUS` on
  the files and settings the error names, such as tsconfig.json path aliases), because its first look came before
  anything failed. Then a separate `fix_diagnosis` call returns `cause` and `fix` (shown to the user as "The
  chunker's diagnosis: …"), and the write call gets that diagnosis as its first problem, so one reply no longer has
  to diagnose, decide and rewrite whole files. A diagnosis the model can't give is skipped; the version ask before
  any check isn't diagnosed. The write call still names the cause where it lies: the chunk's code, a package or its
  version, a tool's configuration, or the environment (a missing program, the network, a flaky download).
  Any chunk may change dependency manifests and tool config files (`isToolConfigFile`: tsconfig.json,
  next.config.ts and the like; never env files, generated files or dot-folders). The failure it gets is the command,
  exit code, failure lines, and the output's last 8,000 characters plus its first 3,000 when it was cut
  (`CommandResult.head`). When no round passes, `writeCheckedChunkFiles` and `writeAlternative` deliver the attempt
  that got furthest with a `chunk-unchecked` warning instead of failing the step; only the design review's fix
  and the logic review's, which have a passing chunk to fall back to, still give up (`keepFailing: false`).
- **Prefetch.** While the user reviews chunk N, the desktop app writes and explains chunk N+1 in the background
  (`prefetchNextChunk`) on chunk N as presented, and saves it as `chunks/NNN/prefetch.json` with its commit under
  `refs/larkcode/prefetch/NNN`. `nextChunk` uses it only when the approved project has exactly the prefetch's base
  files and the plan entry is unchanged; otherwise it writes the chunk afresh. Files a tool rewrites while the user
  tries the chunk (lockfiles, `next-env.d.ts`, build output; `isGeneratedPath`) don't count, here or
  as edits to review. Either way the prefetch is used up. When the user has chunk N fixed instead, N+1 goes on being
  written and is then moved onto the fix (`movedOntoFix`): its changes are merged in and the checks run again. A
  model is asked only for the lines both changed (`settleClashes`) and to explain merged files. If that or a check
  fails, N+1 is written afresh. What its writing says (steps, notes, reasoning) is kept out of the chat while the user
  reviews (`BackgroundOutput`); when they approve before it is done, the approval's turn shows it from the start and
  goes on live.
- **Finding a bug's cause first** (`bug-hunt.ts`, `running-app.ts`). A model that is told "it still doesn't work" tends to
  rewrite working code. So the chat's prompt has it read the evidence first, ask whether the user runs the code it
  reads, and only then route a fix, with the evidence in its brief. Nothing in it is specific to a language.
  - Every chat message comes with what runs from the project: the programs started in the app's terminals or running in
    the project's folder (`ps` with `lsof` or `/proc`; PowerShell on Windows, where only the command line tells), when
    each started, and which project files changed since. The chat's `app` tool adds the end of what the Terminal panel
    printed, with env values hidden. It counts as reading the project, so it doesn't ask.
  - The chunker has to see the problem happen before it fixes it, when a test can show it. In a loop it can finish with
    `notTheCode` instead of a change, once it has run something: a chunk sent back to be fixed is then on show again as
    it was (`NotTheCodeError`, `nextChunk`), a fix or small change of its own is skipped, and the user reads why.
  - After a fix or a small change, `restartNotice` tells the user when their app is older than the change and nothing
    in it has started again since. LarkCode can't know whether an app reloads itself, so it says "if".
- **Unrelated fixes** (`queued-fixes.ts`). When the user reports a problem while a chunk is on show, the chat decides
  whether it belongs to that chunk: it is about what the chunk changes, or the chunk caused it. The user can't approve
  the chunk until that is decided. If it belongs, the chunk is sent back to be fixed (`fix-chunk`). If not, or when it
  can't tell, the fix is queued (`queue-fix`, `queued-fixes.json`), the chunk on show is untouched, and the user is
  asked whether the fix comes next or last (`session.placeFix`, or `fix-next` and `fix-last` in the chat). Nothing waits
  for that answer. With no other chunk left, it isn't asked.
  - The desktop app has the chunker plan the fix in the background with one short call (`planQueuedFix`, `fix-plan.ts`;
    the chat's own read of it is the plan when the model fails) and adds it to the plan, as one chunk for each separate
    problem in the message (`addPlannedFixes`, `addedFix` on the plan entry). Steps read the plan when they start and
    write it when they end, so it is added only between steps, or by the step itself.
  - Approving waits for the planning only when the fix comes next, or when no other chunk is left. A chunk already
    written when a fix is put before it is moved onto the fix (`movedOntoFix`), or written again when it no longer fits.
  - Queued fixes survive a restart of the app, a new LLD and a new task; only starting fresh drops them. Answer-key
    plans can't take a new chunk, so there a small fix still goes into the chunk on show.
- **Big requests** (`big-requests.ts`, `big-requests.json`). A change too big for one chunk, asked for while a task is
  under way, is saved with its files (`queue-plan`), so the user never has to send it again. They say where it goes, on a
  card that holds nothing up (`session.changeRequest`) or in the chat; LarkCode suggests one of the two.
  - _Add to the current plan_: the planner drafts what it changes in the HLD, and the chunker its design and chunks, in
    the background (`draftPlanAddition`). The user reviews only that, in the Plan tab. Once approved, it is added between
    two steps (`addApprovedRequests`): the chunks go last, or before a pending chunk that needs them, never before the
    chunk on show or an approved one, and both designs get an "Added: ..." section. A new LLD drafts it again.
  - _Queue as the next plan_: it waits under Up next in the Plan tab, and can be edited or removed there. Once the last
    chunk is approved, a card offers to start it (`session.startNextPlan`). Its HLD is written only then, from the
    finished code, and until then the finished plan stays open. Starting it replaces that plan, as any new task does.
  - Requests survive a restart, a new task and starting fresh. One that hasn't joined a plan that goes away is up next.
    With no design to add to (a small change, an answer-key plan), a big request is always the next plan.
- **Changes of direction.** There is no planned code to re-plan, so approving a chunk whose edits or alternative
  change direction goes straight to the next chunk; the change goes into the spec's decisions log, which every later
  chunk is written from. Answer-key plans still re-plan (section 5).

- **A broken explanation never costs the chunk** (`explain-fallback.ts`). When the explainer's answers don't fit the
  schema after every retry, the chunk is shown with the parts that did, or with only its intent, and the user is told
  to ask for the explanation again. An API that fails still fails the step.

### Chunk by chunk (M3)

`larkcode approve` on the plan writes and shows chunk 001; after that, each `larkcode approve` approves the current
chunk and shows the next. `larkcode next` shows the waiting chunk again (or retries writing it), and `larkcode back`
undoes one step.

- **Going back keeps the later chunks.** `back` (and `back --to`, or a chunk number in the app's stage bar) saves each
  chunk it takes out of the files as `chunks/NNN/prefetch.json`, like a prefetched chunk: an approved one as approved
  (its `chunk-NNN` checkpoint, edits included) with `approved: true`. An approved chunk it reopens stays approved, so
  `approve` there only moves on (no review, commit or notes again), and the next chunk comes back from what was kept,
  with no model call, while the project before it has exactly the files it was written on and its plan entry is
  unchanged; an approved one comes back approved, at AWAIT_DECISION. Changing an approved chunk (or rejecting it)
  drops what was kept after it, so those chunks are written again and approved again; the app warns first.
  `forwardToChunk` comes forward through approved chunks to a kept one.

- **GENERATE_CHUNK.** Core snapshots the working tree as `refs/larkcode/checkpoints/chunk-NNN-base`. If the project
  (outside the state folder) is exactly what the plan expected before this chunk (the previous stage, or the spec
  checkpoint for chunk 001), the chunk's files come straight from its stage commit: already build-checked, no model
  call. Otherwise the user has changed things, so the chunker rewrites the chunk on top of the real code, given the
  intent, the planned contents and a diff of where the project departs from the plan. The rewrite may only change
  the chunk's files, is held to the line budget and must pass setup and build in a temporary worktree; problems go
  back to the chunker, up to three rounds. Either way the result is a commit on the base snapshot (`appliedSha`),
  objects only.
- **Tests that fail by chance.** When a chunk's tests fail and no failure is in a test the chunk changed, they run once
  more (`rememberingRuns`). If they then pass, the user gets a note, and the model is told to act only if its own changes
  can be the cause.
- **Checks a chunk names.** When a chunk's `verify` names one of the project's check scripts (`npm run smoke`, say), it
  runs after the build and tests (`namedChecks`), so the user isn't handed a chunk that fails its own check list. Only
  tasks called check, e2e, lint, smoke, test, typecheck or verify, of a package.json, composer.json, Makefile or justfile,
  and quoted commands of a language's own tools that only check (`cargo clippy`, `go vet ./...`, `python -m mypy src`). One
  that can't run in the copy is only noted, and one that reported the same before the chunk doesn't count against it.
- **Every kind of project.** What is only true of one language or kind of program is a table entry in code
  (`single-test.ts`, `source-format.ts`, `named-checks.ts`, `dependency-folders.ts`, `dependency-ecosystems.ts`) or text sent
  for that kind only. The shared prompts name no project's parts: what a run on one project teaches is written down as
  the general rule behind it.
- **Lockfiles.** A model never writes one. When a chunk changes a dependency manifest, `withLockfiles` adds the
  lockfiles to its commit as the setup command left them in the check worktree (a frozen install such as `npm ci` that
  refuses the new manifest is run again in its updating form, `lockUpdatingInstall`), so `npm ci` works on the project after
  every chunk. They are left out of what the explanation, quiz and manual tests are written from.
- **PRESENT.** The explainer annotates the chunk (after a fix it corrects the explanation it had, whose notes LarkCode moves
  to where their code is now, `explain-fix.ts`): a summary, hover annotations on line ranges of the changed files
  (checked against the real line counts), why-notes and how the next chunk connects (its title comes from the plan).
  Core saves `chunks/NNN/chunk.json` with per-file diffs, then writes the files into the working tree. A file is only
  overwritten if it still matches the base snapshot; if the user changed it while the chunk was being written, nothing
  is written and the session returns to GENERATE_CHUNK. Paths must be project files (no LarkCode state, `.git/` or
  `..`), and no path may go through a symbolic link. Env files (`.env`, `.env.*` except `.env.example`) are project
  files too, but LarkCode keeps them with the user's values hidden (`KEY=<hidden>`) in prompts, checkpoints and chunk
  commits; writing one fills the user's values back in, values a model wrote stay visible (`env-values.json`), and chunk
  commits on the user's branch leave env files out (core `env-files.ts`). The chat's commands hide the values too
  (`env-output.ts`), and a link that leads out of the project is never read into a prompt (`workingTreeReader`). The session then moves to QUIZ when quizzes
  are on (see "Quiz mode (M7)"), otherwise to AWAIT_DECISION.
- **approve → CHECKPOINT.** Approval snapshots the working tree as it is, user edits included, as
  `refs/larkcode/checkpoints/chunk-NNN`, marks the chunk approved and moves to the next chunk's GENERATE_CHUNK, or to
  DONE after the last one. Edits are kept but not classified yet (M4); the next chunk sees them because it is
  rewritten to fit.
- **Chunk commits.** Once the approval is saved, core also commits the chunk on the user's current branch
  (`commitApprovedChunk`): every project file outside the state folder that differs between the previous approval's
  checkpoint (`cursor.approvedSha`) and this one, with its content from this checkpoint. That is the chunk plus any
  edits since the last approval; other uncommitted or staged work stays out. The commit is built with a throwaway
  index on HEAD, the branch moves with `update-ref` guarded by the old HEAD, and the same entries are staged in the
  real index so `git status` is clean for them. The subject is the chunk's title and a `LarkCode-Chunk: NNN` trailer
  marks it. Nothing is committed when HEAD already has those files (a chunk approved again after `back`), and the
  commit is skipped, with a warning, while git is mid-merge, rebase, cherry-pick, revert or bisect; a failure is a
  warning too, since the approval is already saved. Commits are not signed, like checkpoints. `back`, `restart` and
  jumps never rewrite history: an undone chunk's commit stays, its files show as uncommitted changes, and approving
  again commits only what differs from HEAD.
- **Reverting chunks.** `listChunkCommits` reads the trailers from the branch's last 500 commits;
  `revertChunkCommit` undoes a chunk commit, or some of its files, with a new commit carrying a
  `LarkCode-Reverts: <sha>` trailer (so the History lists those files as reverted), then writes the files back. A file
  still as the chunk left it returns to its parent's version; one changed since gets a three-way `git merge-file` that
  keeps the later changes. It refuses files with uncommitted changes, overlapping later changes, files the commit
  didn't touch, commits that aren't chunk commits on the branch, explain mode, and git mid-merge or similar.
- **back → REWIND.** At AWAIT_DECISION, `back` restores the chunk's files from its base snapshot and reopens the
  previous chunk for a decision (from chunk 001 it returns to PLAN_REVIEW). It refuses if the user has changed the
  chunk's files since it was presented, unless `--discard-edits` is given; other files are never touched. At
  GENERATE_CHUNK it reopens the previous chunk without touching files; at DONE it reopens the last chunk.

Known limit: the rewrite path runs setup in a fresh worktree each time, which can be slow for projects with large
installs.

### Reconciling edits (M4)

`larkcode approve` on a chunk the user has edited (the project differs from the chunk's `appliedSha`) reviews the
edits before approving: AWAIT_DECISION → RECONCILE → CHECKPOINT.

- **Hunks.** Core snapshots the project as `refs/larkcode/checkpoints/chunk-NNN` (the edits snapshot, `editsSha`)
  and splits the diff from the chunk as presented into hunks `h1`, `h2`, ... (each keeps its file header).
- **Classification.** The reconciler groups the hunks into items, each with a category from section 5 and a
  confidence. Its output schema requires every hunk in exactly one item, early work to name a later chunk that isn't
  done, and a bug fix to rewrite only files its hunks touch (never the state folder or `.git/`); problems go back
  to the model through the usual retry. An item below 0.7 confidence becomes a question for the user, with the
  reconciler's guess kept so confirming it costs no model call.
- **Proposals, never silent fixes.** A bug comes with a fix (edits or whole files from the reconciler) and an unfinished change
  (partial) with a completion (the chunker rewrites the chunk on top of the edits, in the user's style, within the
  line budget; a fix gets the chunk's `targetMax` budget too). Both are committed on `editsSha` (objects only) and must pass setup and build in a temporary
  worktree; one that doesn't is not offered, and the item says why. Nothing is written until the user runs
  `larkcode review accept <n>`, and then only where the file still reads as it did in `editsSha`.
- **`chunks/NNN/review.json`** holds the hunks and items. `larkcode review` shows it; `review accept|reject <n>`
  decides a proposal; `review answer <n> <kind>` answers a question (with a kind other than the guess, the reconciler
  redoes that item as the user said), and `review answer <n> <words...>` answers it in the user's own words (the
  reconciler redoes the item as they describe it, and asks again only if the words don't say what the edit is). The
  desktop app asks the same questions in the chat panel and the Review panel: the kinds as choices, the guess first,
  and "Other" to type an answer. When nothing needs the user, the approval finishes straight away.
- **Finishing.** `larkcode approve` at RECONCILE refuses while anything is pending, then: style items add a line to
  `conventions.md` (which every rewritten chunk follows); direction changes add an entry to the spec's decisions log;
  early work marks that later chunk `skipped` (done in full) or `partial`; and the chunk is checkpointed again with
  any accepted proposals and approved. `larkcode back` at RECONCILE returns to the chunk's decision without touching
  files; approving again reviews afresh. If the review itself fails (a model error or Ctrl-C), the session goes
  back to AWAIT_DECISION, so `larkcode approve` simply tries again.
- **Skipping.** GENERATE_CHUNK skips a chunk marked `skipped`, or one whose code the project already has (the stage's
  files change nothing, or the chunker's rewrite changes nothing): it takes the `chunk-NNN` checkpoint and moves on,
  to DONE after the last chunk. `larkcode back` passes over skipped chunks to the nearest presented one and makes them pending again, so the
  reopened chunk's review (or the next `larkcode next`) decides afresh whether the user wrote them.

Known limits in M4: edits made while a review is open are
kept in the checkpoint but not classified. Proposals are each built on `editsSha`, so after accepting one, another
that touches the same file can't be applied (the user is told to make it by hand and reject it). Classification quality is measured by the evals, not by unit tests: the
scripted scenarios in `packages/core/src/reconcile.test.ts` check what LarkCode does with each category.

### Rejecting and re-planning (M5)

`larkcode reject` at a chunk's decision asks for a different approach; a change of direction (in the user's edits, or
an approved alternative) re-plans only the chunks it affects, and the user approves the plan diff.

- **reject → ALTERNATIVE.** `larkcode reject [--reason <why>]` (on a terminal it asks why, and Enter skips) takes the
  chunk out of the working tree, like `back`, refusing where the user has changed its files unless `--discard-edits`.
  The rejected approach goes into the plan entry's `attempts` (the explainer's summary, the reason and the rejected
  commit, which `refs/larkcode/rejected/NNN-k` keeps from being pruned). `larkcode next` (run straight away by
  `reject`) has the chunker write a different approach: it sees every rejected attempt with its reason, the latest
  ones' code, the chunk's files and the chunks still to come. It may change the chunk's title, intent and files; the
  result must change something, differ from every rejected attempt, fit the line budget and pass setup and build, up
  to three rounds. The plan entry is rewritten for the new approach and the chunk is presented with source
  `alternative`. Whenever a chunk is prepared later (after `back`, say) and its planned code would repeat a rejected
  attempt, an alternative is written instead. `back` at ALTERNATIVE reopens the previous chunk.
- **A fix starts from the chunk the user saw** (`chunk-fix.ts`). A problem reported in the chat takes the same way as a
  rejection, but `chunkToFix` puts the chunk's files in place first, so the chunker edits them; the `chunk_fix` prompt
  asks for the smallest change and says nothing about size. It used to get the project from before the chunk and the
  code as a diff, and wrote everything again: 376k output tokens and a lost feature for three small things. Only when
  the project's own copy of those files has changed since is the chunk written again. The chunk stays in the working
  tree meanwhile, so the user can go on trying it: the fix is written on a checkpoint without it (`checkpointWithout`),
  and `nextChunk` then writes only the files the two versions differ in. Stopped or failed, the chunk is still there.
  `back` takes it out.
- **The screen after a fix** (`fix-review.ts`, `writeReviewedFix`). A fix of a chunk with a web UI is looked at once its
  checks pass, under the same settings as the design review: the page is opened at the version the user saw and at the
  fixed one, and the planner (`fix_review`) says whether what they said is gone and what got worse; new measured
  faults count too. When the first page is unchanged or doesn't show the place, a state preview is written for the
  user's words and opened at both. What is found goes back once; a second try that is no better is dropped, and what is
  still open is told. Behaviour a picture can't show is let through. Before this, six faults of fixes passed every test.
  A small change done in one chunk has no design to be reviewed against, so its screen is compared with the one before
  it in the same way (`reviewerOfChange`), next to the logic review, at a tablet's width too when the request names one.
- **Approving a change of direction → REPLAN.** When an approval brings a direction change (from the review) or an
  approved alternative (which also adds a decisions-log entry naming the rejected approach and the new one), and
  chunks remain, the session moves to REPLAN with the change recorded in `replan.json`. The CLI runs the re-plan at
  once; `larkcode replan` retries it.
- **Affected chunks.** The changed area is every file where the approved checkpoint departs from the answer key's
  stage for that chunk (the change itself, but also any other edit the user made). A chunk still to do (pending or
  partial) is affected when it changes a file in that area, depends on the changed chunk, or depends on an affected
  chunk; an affected chunk's files join the area for the chunks after it, since their planned contents were built on
  its old version. Done and skipped chunks are never affected. Intent is not consulted.
- **No affected chunks.** The remaining chunks are re-staged on the approved checkpoint without a model (kept chunks
  write their planned files; skipped ones write nothing) and build-checked. If they build, the re-plan is applied
  without asking (`no-change`): the next chunk comes from its stage with no rewrite. If a kept chunk doesn't build
  (it relies on the change without saying so in `dependsOn`), it counts as affected and the chunker re-plans.
- **REPLAN.** The chunker gets the spec (with the decisions log), what changed, a diff from the planned stage to the
  approved checkpoint, the remaining plan with each chunk marked affected or kept, the affected chunks' planned
  contents and the current contents of the changed files. It returns every chunk after the trigger in order: kept
  chunks as `{"kind":"keep"}` in their original order, regenerated chunks with full contents for their files and a
  reason. A chunk that replaces one affected chunk keeps its id (modified); new work gets a new id after the plan's
  highest (added); an affected chunk can also be listed as removed. The schema refuses re-plans that drop or reorder
  kept chunks, cover an affected chunk other than exactly once, reuse ids, depend forwards, or change a file a later
  kept chunk rewrites. Core then commits the stages on the approved checkpoint, holds new chunks to the line budget
  and builds every stage, sending problems back up to three times.
- **REPLAN_REVIEW.** `replan.json` holds the proposal: the affected chunks, the new remaining chunks and stages, the
  plan diff (added, removed, modified, or unchanged when a regenerated chunk came out identical, each with a reason)
  and the drift (`chunksAdded`, `chunksRemoved`, `chunksModified`, and `answerKeyLines`: lines changed between the old
  answer key and the new one outside the state folder, the triggering change included). `larkcode replan` shows it,
  `larkcode replan --feedback <text>` revises it (same affected chunks), `larkcode approve` takes it and `larkcode
  reject` declines it. `larkcode back` drops it and reopens the approved chunk's decision; later chunks that
  chunk's review marked as already written become pending again, and approving it again doesn't repeat its
  decisions-log entries.
- **Taking it.** The plan keeps every chunk up to the trigger and gets the proposal's chunks after it. In
  `answer-key.json` the trigger's stage becomes the approved checkpoint and the stages after it the new ones; the
  answer key's commit is the last stage, and its refs follow. The session moves to the first chunk after the trigger.
  Declining keeps the old plan and answer key: later chunks are rewritten to fit as in M4. Every outcome is logged in
  `log.jsonl` as a `replan` event with its drift (zero when declined), which is the metric the evals keep low.

Known limits in M5: `back` past a re-plan doesn't restore the old plan (it is recorded in the log and `replan.json`
only keeps the latest re-plan); kept chunks' files are written as planned, so a file a kept chunk deletes can't be
re-staged; a new chunk may not change a file that a later kept chunk changes; and affected chunks are found from
files and `dependsOn`, not from intent.

Check commands run without a shell. On Windows they go through `cross-spawn`, so bare names such as `npm` resolve
through PATHEXT and `.cmd` shims work with each argument escaped. The worktree runs setup on
its own before the first build or test, and again whenever the checked-out commit's dependency manifests or lock files
(`package.json`, `pnpm-lock.yaml`, `requirements.txt`, `go.mod`, ...) differ from the last setup, so a fresh worktree
(such as planning from a kept answer key) or a chunk that adds a package is installed first; a setup asked for with
unchanged manifests is skipped. Known limit: ignored files (installed dependencies, but also build output)
are kept between checkouts, so a build tool that reads stale output from a later stage could pass a stage it
shouldn't. Clean build commands (such as `tsc --noEmit`) avoid this.

**Line budget:** the default target is 100–200 changed lines (pro 150–200), tests not counted; boilerplate chunks may go up to about 300 and are flagged. It was 30–70 until a 27-chunk app came to 158 lines a chunk anyway, with every one planned as about 50: each chunk costs its own reviews and explanation, and one piece of behaviour seldom fits in 50 lines. Core counts the lines. User-authored lines don't count toward the budget. The budget is best effort and never costs a round (retrying for size made planning far too slow): the first plan, re-plan, chunk rewrite or alternative that builds is kept even with chunks over budget; core records the limit on each oversized plan chunk (`overBudget`, internal only) and says nothing to the user: the budget is guidance for the chunker, not something the user needs to know about. Sizes are mentioned to the chunker only when a round is retried for a real problem. Checks never stop a plan from being written either: the answer key and the plan retry real build or test failures up to three times, but a failure that comes from the environment (a missing tool, uninstalled dependencies: "command not found", exit code 127, "node_modules missing") isn't retried, and after the last round LarkCode keeps the last answer key (its failing check marked `failed`) and the plan attempt that builds furthest (stages from the failure on marked `failed` / `unchecked`), with a warning. Only a model that can't answer or a plan whose every attempt has a chunk that changes nothing still fails planning. Re-plans, rewrites and alternatives still fail on a broken build.

**Modes:**

- `learn`: depth=teach, quiz=gated, budget at the low end.
- `pro`: depth=brief, quiz=off, budget at the high end, plan always visible.
- `custom`: set each option individually.

## 5. Reconciliation and re-planning

### User edits during review

Diff the expected state against the working tree, and have the reconciler classify each hunk:

| Category                                      | Action                                                                        | Plan impact |
| --------------------------------------------- | ----------------------------------------------------------------------------- | ----------- |
| Partial work on the current chunk             | Complete it in the user's style                                               | None        |
| Bug                                           | Flag it, propose a fix, and let the user accept or reject it. Never auto-fix. | None        |
| Style difference that doesn't change behavior | Record it in `conventions.md` and apply it to future chunks                   | None        |
| Work from a later chunk done early            | Mark that chunk `partial` or `approved` and shrink it                         | Minimal     |
| Direction change                              | Write a spec change, then do a minimal re-plan                                | Yes         |
| Ambiguous / low confidence                    | **Ask the user**                                                              | —           |

### Rejection (no edits)

1. Optionally ask for a reason ("too complex", "wrong library", free text).
2. Record the rejected approach in `attempts[]` so it isn't proposed again.
3. Generate an alternative approach for this chunk.
4. If the alternative changes interfaces that later chunks depend on, run the minimal re-plan.

### Minimal re-plan algorithm

1. Write the spec change as a decisions-log entry.
2. Mark every remaining chunk whose `files` or `intent` touch the changed area (following `dependsOn`) as _affected_.
3. Regenerate **only the affected chunks**. Unaffected chunks keep their IDs and content.
4. Update the answer key and confirm that it still builds.
5. Show a plan diff (added, removed, or modified chunks, each with a reason) and get the user's approval.
6. Track a drift metric: how many chunks changed and how many lines in the answer key changed. Evals keep it low.

## 6. Quiz mode

- **Settings:** `off` | `optional` (offered but skippable) | `gated` (must pass to continue).
- **Question types:** every question is multiple choice. Questions still cover predicting the output or return value, spotting the bug (in a mutated copy of the chunk), what a line does and "what would break if…", each asked with choices and, where it helps, a code snippet.
- **Sources:** the chunk's annotations, the why-notes, **and the user's own edits** ("you changed X to Y; what does that affect?").
- **Grading:** the quizmaster writes each question with its right answer, why every choice is right or wrong, and an explanation, so answers are checked by code with no model call.
- **Gating:** the default pass threshold is 80%. On a failure, the harness re-explains the missed concepts (with a different explanation) and generates new questions; it never repeats the same ones.
- **Experienced devs** can use `optional` mode as a quick sanity check.
- Results are stored in `chunks/NNN/quiz.json` for progress tracking.

### Quiz mode (M7)

With `quiz.mode` `optional` or `gated` in `config.json` (`learn` mode starts gated, `custom` optional, `pro` off), a
presented chunk waits at QUIZ instead of AWAIT_DECISION. The CLI drives it with `larkcode quiz` (on a terminal it asks
each question and grades the answers), `larkcode quiz answer <answer>...` and `larkcode quiz skip`; the desktop app
with the Quiz panel.

- **Writing a round.** `startQuiz` has the quizmaster write a round from the chunk's files as they read with it
  applied (numbered), its explanation (summary, annotations, why-notes) and the user's edits to it, if any (a diff
  from `appliedSha` to a `chunk-NNN-quiz` snapshot). Learn depth asks 3 to 5 questions, brief 2 or 3, at most 6. Every
  question is multiple choice: a prompt, the concept it checks, an optional `code` snippet (shown numbered), 2 to 6
  `choices` each with `why` it is right or wrong, the index of the `correct` one and an `explanation`. The schema
  refuses a right choice that doesn't exist, repeated choices and any question asked in an earlier round; problems go
  back to the model through the usual retry. Core then shuffles each question's choices (the model tends to put the
  answer first), so prompts tell the model never to write order-dependent choices. While a round waits for answers,
  asking again shows it without a model call. A `quiz.json` from before every question was multiple choice is set
  aside on read (`isLegacyQuiz`) and the chunk gets a new quiz.
- **Grading.** `submitQuiz` takes one answer per question and checks them all before grading anything: a choice by
  letter or 1-based number, stored as the letter. Grading is local, with no model call: a right answer gets the
  explanation as feedback, a wrong one the picked choice's `why`, then the right letter and the explanation. Correct
  is worth 1, incorrect 0; the score is the mean, and the round passes at `passThreshold` or above. The result is
  saved in the round with the threshold used, and a `quiz` event (passed or failed, round, score) goes to the log.
- **Gating.** Passing moves the session to AWAIT_DECISION. After a failure the session stays at QUIZ, and the next
  `startQuiz` writes a new round: it is shown every earlier question (never to be repeated) and the missed ones with
  their concepts, and starts with `reexplanation`, the missed concepts explained another way. `approve` at QUIZ is
  refused while quizzes are gated; where they are optional it skips the quiz (as `skipQuiz` does), logging a `quiz`
  event with outcome `skipped`, and approves the chunk. `reject` and `back` work at QUIZ as at AWAIT_DECISION.
  If a run stopped after a passing round was saved but before the session moved on, `approve` or `skipQuiz` at
  QUIZ just moves on, even when gated (no skip is logged); the Quiz panel offers Go to your decision.
- **`quiz.json`** keeps the rounds for one presentation of a chunk, keyed by its `appliedSha`: when the chunk is
  presented again with other code (after a rejection, say), it starts a new quiz. Every round but the last is graded
  and failed.
- **Re-explain.** `reexplainChunk` (`larkcode reexplain [--focus <what>]`, the Re-explain action, or the Description
  panel's "Explain it differently") has the explainer explain the presented chunk again at QUIZ or AWAIT_DECISION,
  shown the explanation the user already read and asked for another angle, aimed at the focus when given. The new
  summary, annotations and why-notes replace the old ones in `chunk.json`; the code and any open quiz round stay.
- **In the app.** The view carries the quiz with the settings; an open round's questions travel without their
  answers, explanations or the reasons for each choice (choices are plain text; the RPC schema refuses the rest), which arrive once the round is graded. The Quiz
  panel is a tab beside Changes and comes to the front at QUIZ. The actions bar at QUIZ offers Take the
  quiz, Skip the quiz (only when optional), Re-explain, Reject… and Back; Re-explain is also on the chunk's decision
  and in the Session menu (Cmd/Ctrl+Shift+E).

### Manual tests (M10)

Quizzes check that the user understands a chunk; manual tests check that it works. With `manualTests.mode` `optional`
or `gated` in `config.json` (absent means `off`, and every preset starts off), a presented chunk waits at VERIFY after
its quiz (or straight after PRESENT when quizzes are off) instead of going to AWAIT_DECISION. The CLI drives it with
`larkcode verify` (on a terminal it asks whether each open test worked), `larkcode verify check <n>...`,
`verify uncheck <n>...` and `verify skip`; the desktop app with the Manual tests panel; Claude Code with `/lc-verify`.

- **Writing them.** `startManualTests` has the explainer (no new role, so no new model to configure) suggest tests
  from the spec, the project's check commands, the chunks already built, the plan entry's intent and `verify` line,
  the chunk's summary and its files as they read with it applied. Each test has a title, steps (one action each, at
  most 8) and the expected result; teach depth asks for 2 to 4, brief 1 to 3, at most 6. The schema refuses two tests
  with the same title. A chunk that can't be tried by hand yet (a type nothing uses) gets no tests and a `note` saying
  why. Asking again returns the saved tests, with what is checked off, without a model call.
- **Prerequisites first, then test cases.** `prerequisites` (at most 8 steps) is everything the user does once, in
  order, before any test so that every test starts from a running program: open a terminal in the right folder,
  install dependencies (always when the chunk adds one), build or compile the program when it must be built to run
  (`gcc`, `cargo build`, `npm run build`), start each server or process the tests use and say what shows it is ready,
  then open it (the URL, the app). LarkCode checks the code in a copy of the project, so nothing is running in the
  user's own. The explainer sees the project's run files (`run-info.ts`: package.json `scripts`/`bin`/`main`,
  Makefile, README, Cargo.toml, go.mod, pyproject.toml, *.csproj, compose files and the like, two folders deep, 2,000
  characters each) and up to 150 project paths, so it takes commands from the project rather than guessing. The
  draft schema needs prerequisites when there are tests and none when there are not, refuses a test step that
  repeats a prerequisite, and runs the same automated-step, hack and missing-entry-point checks on prerequisites as
  on steps (a build is fine as a prerequisite; running the test suite is not). The panel shows a Prerequisites
  section (with the prepared test data) above the Test cases section, and `larkcode verify` prints them in that
  order. `note` is now only for anything else about the tests, or why there are none. Files written before there
  were prerequisites have none.
- **What a user would do.** Manual tests drive the program as a user does: click through the UI, run its CLI
  command, send a request to its server. They never have the user run the unit or integration tests, the build or
  the type checker (LarkCode runs those itself), and never have them write code, a script or a stub, open a REPL or
  run `node -e`/`python -c`. Nor do they use hacks when the program has a way: the user starts a debate and lets the
  timer run out rather than ending it from the browser console. No browser console, dev tools, local storage, edits
  to the program's data or code, or functions the user can't reach; a state the program can't reach in a few minutes
  is left out and noted. The draft schema refuses such a step (a test runner, the project's own `test` command, a
  REPL or inline script, the browser console, dev tools or storage) with a reason, so the explainer retries. A chunk with nothing a user can see or do gets no
  tests rather than forced ones.
- **Test data.** A test that needs input files lists them in `testData` (at most 6, 20,000 characters each, paths
  inside the folder only). `startManualTests` writes them to `test-data/` before the user starts (and again
  when asked for the saved tests, in case they went), steps name them by that path, and `manual-tests.json` keeps
  them. The folder is deleted when the chunk leaves VERIFY, however it leaves (approve, skip, reject, back), so the
  user neither makes nor cleans up test data. Files a program can only read from a fixed place in the project are out
  of scope: the tests pass the prepared file the way a user would (an argument, a file picker, pasted text).
- **Checking off.** `checkManualTests` checks off (or un-checks) tests by number; a number that isn't a test changes
  nothing. Checking off the last one doesn't move the session: the user approves the chunk.
- **Gating.** `approve` at VERIFY with every test checked off (or none to do) logs a `manual-tests` event with
  outcome `passed` and the count, then approves the chunk as at AWAIT_DECISION (reviewing the user's edits first).
  With tests left, it is refused while manual tests are gated, naming the ones left; where they are optional it skips
  them (as `skipManualTests` does) and logs outcome `skipped`. `approve` at QUIZ is refused when manual tests are
  gated, since they come next and aren't written yet: the user takes or skips the quiz, then does the tests.
  `reject`, `back` and `reexplainChunk` work at VERIFY as at QUIZ, and an agent may edit the chunk's files at VERIFY.
  A failing test is fixed by editing the chunk (reviewed on approve) or by rejecting it with what failed.
- **`manual-tests.json`** keeps the tests for one presentation of a chunk, keyed by its `appliedSha`: a chunk
  presented again (after a rejection, say) gets new tests.
- **In the app.** The view carries `manualTests` (mode, note, prerequisites, tests, whether they are written, the test data paths)
  whenever a chunk is presented; the panel and `larkcode verify` list the prepared files above the tests. The Manual tests panel sits with the Quiz panel and comes to the front at VERIFY; a layout saved before
  it existed gets it beside the Quiz panel. The actions bar at VERIFY offers Get manual tests (until they are
  written), Approve (disabled while gated tests are left), Skip manual tests (only when optional), Re-explain,
  Reject… and Back.
- **Limits.** The tests are written from the chunk as presented, not from the user's edits to it, and LarkCode can't
  see whether a test really passed: checking off is the user's word.

## 7. The LarkCode desktop app

An Electron app for macOS, Windows, and Linux. You can open it from the dock or Start menu, or with `larkcode open [path]` from a terminal. Desktop features:

- a project picker with recent projects, and multiple windows (one project and session per window, all working at
  once; the windows open at quit open again at launch)
- native menus and keyboard shortcuts (approve, reject, re-explain, back)
- OS notifications ("chunk ready", "edits detected") and a dock badge when a chunk is waiting
- an "Open in editor" button that jumps to a file and line in your configured editor (VS Code, Cursor, JetBrains, Zed, …)
- auto-update via GitHub Releases

The workspace: the chat on the left, a **stage bar** across the header (Request · HLD · LLD · each chunk · Done, the
current step highlighted; clicking a step opens the panel that shows it), and the panels on the right as **one row of
tabs in working order** (dockview, so a tab can still be dragged to split):

| Panel            | Contents                                                                                                                                                                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Changes**      | The chunk read top to bottom: eyebrow, title and summary; the diff or full file (Shiki) with its notes as cards in the code, each above the first line it explains; then why-notes, verify step and "explain it differently". |
| **Quiz**         | Questions, answers, results, and the "re-explain" flow                                                                                                                                                                        |
| **Manual tests** | Things to try by hand, to check off                                                                                                                                                                                           |
| **Plan**         | A switch between the HLD (request, `spec.md`) and the LLD (`lld.md`, every chunk with its status, the plan diff after a re-plan, go back). It follows the phase: HLD until the spec is approved, LLD after.                   |
| **Code**         | Every project file, its summary and margin notes                                                                                                                                                                              |
| **History**      | The chunk commits, with revert                                                                                                                                                                                                |
| **Review**       | Diff classification results after edits: flagged bugs with accept/reject buttons, convention updates                                                                                                                          |

- **What comes to the front:** a new chunk always shows Changes first. Quiz comes to the front only once a round of
  questions exists, and Manual tests only once the test cases are written (`focusMomentFor`), so "Take the quiz" and
  "Get manual tests" are pressed from the decision card with the code in view.
- **Notes mode:** a Notes switch above the code (Changes and Code) picks **In the code** (the default: inline
  cards, widest range first, nothing to hover), **Beside** (the older card next to the code for the hovered or pinned
  line; long lines wrap within the code's own column so the card never covers it) or **Hidden** (only the gutter
  tint). Remembered per window in local storage (`larkcode.notesMode`).
- The sidebar of earlier versions (LLD, Description, Quiz, Manual tests, History in a sliding drawer) is gone; its
  panels joined the row of tabs and Description merged into Changes. Saved arrangements drop `spec` and
  `description` and gain the new panels beside Changes; the window's remembered arrangement key moved to
  `larkcode.layout.v3`.
- **Customizable layout:** dockview drag, split, and tab. Layout presets ("Learner", "Pro", "Minimal") are saved to `config.json` and can be exported and shared.
- **Actions bar:** Approve · I've edited · Reject (with a reason) · Re-explain · Back · Pause.
- **The editor stays external:** the app watches the working tree (chokidar) and shows "edits detected".
- **Theming:** light and dark themes, plus an accessible high-contrast option.

### The desktop shell (M6)

M6 drives the whole loop from the app in dev mode (`pnpm desktop`): open a project, set LarkCode up in it, write and
approve the spec, write and approve the plan, then approve, reject or step back through every chunk, answer the
review of your edits and take or decline a re-plan.

- **Packages.** `@larkcode/rpc` holds the JSON-RPC 2.0 protocol: envelope schemas, the method and notification
  contract (zod schemas for every method's params and result, and for `SessionView`, everything a client renders),
  `serveRpc` (validates every request; `LarkCodeError`s go to the client with code -32000 and their message, anything
  else is logged and reported as a generic internal error) and `createRpcClient` (validates every result and
  notification). It has no Node or Electron imports, so the same code runs in the renderer. `@larkcode/ui` is the
  React UI (no Electron imports). `@larkcode/desktop` is the Electron shell.
- **Main process.** One window is one session. `createWindowSession` (Electron-free) answers `app.*` (recent projects,
  the folder picker, opening a project) and forwards `session.*` to `createSessionService`, which runs the same core
  steps as the CLI, and the step that follows them (approving a chunk shows the next one; approving a change of
  direction re-plans; rejecting writes the alternative). A failure in that follow-up step keeps the decision and is
  reported as a notice. One action runs at a time; `session.cancel` aborts it. Progress lines and the planner's
  clarifying questions travel as notifications; the answer comes back as `session.answerQuestion`. Every action returns
  the fresh `SessionView`, read from the state folder and git (the presented chunk's files at its `appliedSha`, and
  which review items still need the user, from core's `pendingItems`).
- **IPC and security.** One channel (`larkcode:rpc`) carries JSON-RPC both ways. The sandboxed, context-isolated
  preload (a CommonJS bundle, as a sandboxed preload must be) exposes only `window.larkcode = { send, onMessage }`; the
  main process accepts messages only from the app's own page and validates each one. No Node integration, a strict
  content security policy (in builds: scripts, styles and connections from the app only, plus `<style>` elements the
  page creates (`style-src-elem`, which the terminal's xterm.js and Mermaid need; they can't run code or load
  anything); dev mode adds inline styles and the local Vite websocket, never inline scripts), new windows denied (https links open in the browser) and
  navigation and redirects away from the app blocked. Shiki uses its JavaScript regex engine, so no `wasm-unsafe-eval`.
  Every renderer is sandboxed (`app.enableSandbox()`), `<webview>` is refused, every permission request (camera,
  notifications...) is denied, and IPC is accepted only from a window's top-level frame. The page can open only a
  folder the user picked: `app.openProject` accepts paths from the recent-projects list, anything else goes through
  the native picker (`app.chooseProject`). A project open in one window can't be opened in another (two sessions
  would both write the state folder): opening it again brings its window to the front (`OpenProjects`, keyed by real
  path). The recent-projects file is shared by all windows with its updates serialised.
- **Several projects at once.** Open Project… in a window that already has a project opens it in a new window, so a
  step running in the first keeps running. File > Open Project in This Window… (Cmd/Ctrl+Shift+O, and the setup
  screen's Open a different folder…) switches the window's project instead (`app.chooseProject` with
  `inThisWindow`), only while it is idle because switching cancels its step; the host opens
  it with `WindowSession.open` and the page finds it with `app.currentProject` (which waits for that open). The app
  is single-instance (`requestSingleInstanceLock`): launching it again opens a new window in the running app, so two
  processes never open one project. The projects open at quit are saved in `open-windows.json` in the app's data
  folder (`OpenWindowsStore`, written whenever a project opens or closes, frozen while quitting or when the last
  window closes on Windows and Linux) and each opens in its own window at the next launch; missing folders are skipped
  and an unreadable file means one empty window. The macOS Dock menu has New Window.
- **A window never goes blank.** The page is drawn inside an `ErrorBoundary` (ui): an error thrown while drawing shows
  "This window hit a bug" with the error, **Reload window**, **Copy details** and the stack, instead of React removing
  the page. If the page process itself dies (`render-process-gone`: a crash, out of memory, killed by the OS) the host
  reloads the window, at most once a minute (`watchRenderer`); the session runs in the main process, so a running
  step carries on and the reloaded page finds the project with `app.currentProject`. Crashes, hangs and every error
  the page logs go to `larkcode.log` in the app's logs folder (`~/Library/Logs/LarkCode` on macOS; `fileLog`, moved to
  `.old` past 1 MB).
- **UI.** A start screen with recent projects and "Open a project folder…"; a setup screen for a folder without
  the state folder (choose the mode); then the workspace: a header, the actions bar (the phase's actions, primary first:
  Approve · Reject… with an optional reason · Back, plus Cancel while something runs and a "discard my edits"
  choice), a status line (progress, what the last action did, errors) and dockview panels: **Changes** (one file at a
  time, diff or full file, Shiki highlighting, a multi-file badge, hover annotations: a marked line shows its notes,
  narrowest first, beside the code; clicking or pressing its marker pins them), **Description**,
  **Plan** (statuses, plan feedback, the proposed re-plan with its diff and drift), **Review** (accept or reject
  proposals, answer questions; Approve waits until nothing is pending) and **Spec** (the request and spec forms). The
  panel that needs the user comes to the front as the phase changes. The layout is remembered in the renderer's
  local storage. Native menus carry the actions with shortcuts (Approve ⌘/Ctrl+Enter, Reject ⌘/Ctrl+Shift+Backspace,
  Back ⌘/Ctrl+Shift+B, Next ⌘/Ctrl+Shift+Enter, Cancel ⌘/Ctrl+., Open Project ⌘/Ctrl+O, New Window ⌘/Ctrl+Shift+N);
  light and dark follow the system, and `prefers-contrast: more` strengthens borders and focus rings.
- **Not yet (later milestones):** the History panel and pause (after M7); `larkcode open`, OS
  notifications, the dock badge, "Open in editor", a working-tree watcher ("edits detected"), API keys in the OS
  keychain (keys still come from the environment the app was started from), layout presets in `config.json`,
  packaging, signing and auto-update (M9).

### Launch: packaging, updates, layouts, keys (M9)

M9 prepares the public v0.1 release. Everything that needs an account or a decision (the GitHub repository, npm names,
Apple and Windows signing) is left to a maintainer and listed in `docs/RELEASING.md`; nothing is pushed or published
by the code.

- **Terminal panel.** A shell in the project folder under the workspace, toggled by the header's Terminal button or
  View > Toggle Terminal (Ctrl+\` on every OS; Cmd+\` switches windows on macOS). The main process runs it in a
  pseudo-terminal with node-pty (`terminal-host.ts`, up to 8 shells per window, one per terminal tab; `pty-loader.ts` loads node-pty on the first
  terminal and makes its macOS `spawn-helper` executable, which node-pty 1.1.0 publishes without the execute bit).
  The shell is `$SHELL` (a login shell on macOS, so a Finder-launched app still gets the profile's PATH) or
  PowerShell on Windows, with the app's environment minus `ELECTRON_*` and never the keys saved in the app. RPC
  `terminal.list` (the running shells, for a reloaded page), `terminal.open` (start a new shell, or reattach to one by
  id with its last 200k characters), `terminal.write`,
  `terminal.resize`, `terminal.kill`; output comes back as `terminal.output` notifications batched every 8 ms, and
  `terminal.exit` (-1 when killed). The renderer draws it with xterm.js (loaded on first open; `connectTerminal`
  holds output that arrives before `terminal.open` answers). Each tab has its own xterm.js screen and connection
  (`terminal-tab.tsx`); New Terminal (+, View > New Terminal, Ctrl+Shift+\`) opens a tab, and closing a tab ends its
  shell. Hiding the panel keeps the shells and scrollback; a shell ends when it exits, is killed or its tab closed, the
  window switches project or closes. It is the user's
  own shell, so explain mode doesn't block it.
- **Packaging.** electron-builder 26 (pinned exactly), configured by `packages/desktop/src/build/builder-config.ts`, a
  tested pure function of the environment that `electron-builder.config.mjs` runs directly (Node's type stripping):
  macOS dmg + zip (arm64, x64; hardened runtime and notarized when Apple credentials are set, ad-hoc signed without them), Windows NSIS (x64,
  arm64; Azure Trusted Signing when configured), Linux AppImage + deb (the deb only when a home page is known, since
  it requires one). electron-vite bundles every dependency into `out/` (`externalizeDeps: false`) except node-pty,
  the terminal's native module: it is the desktop package's only `dependencies` entry, so electron-builder copies it
  into the app's `node_modules` and unpacks it from the asar archive (`asarUnpack`). It ships prebuilt binaries for
  macOS and Windows (both arches) and is compiled at install on Linux (`onlyBuiltDependencies` in
  `pnpm-workspace.yaml`), so a Linux arm64 package built on x64 has no working terminal; the panel says so. App id `dev.larkcode.desktop`,
  executable `larkcode`. `pnpm dist` builds an unsigned installer locally.
- **Auto-update.** electron-updater (pinned exactly) from GitHub Releases. `updatePolicy` decides whether to check:
  only packaged builds with an update feed (`app-update.yml`, written when a release repository is known), not with
  `LARKCODE_DISABLE_UPDATES=1`, not in a macOS app without a developer's signature, and on Linux only the AppImage (a deb updates by installing the next one).
  `startUpdates` checks at launch, downloads in the background, asks before restarting (or installs on quit), only
  logs background failures, and answers Check for Updates… with what it found or why this copy can't update.
- **Release CI.** `.github/workflows/release.yml` on `v*` tags: lint/build/typecheck/test, then builds, signs and
  uploads to a draft release on each OS; signing secrets are optional. Installer names have no version, so
  `releases/latest/download/<name>` always gets the newest. `ci.yml` tests and packages the app unsigned, in one job for
  each OS. `retry.yml` starts jobs again that GitHub cancelled because it had no machine for them.
  CI and the release both start the packaged app (`smoke-packaged.mjs`). The docs site is not published anywhere; `pnpm docs` serves it locally. Hardening (checked by
  `workflows.test.ts`): actions pinned to commit SHAs, checkout without a persisted token, a read-only token for CI,
  releases only from `v*` tags, and signing secrets only on the sign-and-upload step for the OS that uses them.
- **API keys in the OS keychain.** `ApiKeyStore` (desktop main process) saves keys under the environment variable
  they stand in for, encrypted with Electron `safeStorage` (Linux's `basic_text` fallback, or a backend not chosen yet, counts as no keychain; `safeStorageCipher`), in
  `api-keys.json` (mode 0600) in the app's data folder. Only credential-looking names (the `scrubEnv` pattern) can be
  saved, so check commands never see a saved key. The session reads the environment afresh for each action, with
  saved keys over the process's own. RPC: `app.listApiKeys` (names, whether saved, whether set in the environment;
  never values), `app.saveApiKey`, `app.removeApiKey`; the UI's API keys dialog (start screen, header, LarkCode/File
  menu) uses them.
- **Layout presets.** `config.json` gains an optional `layout`: `{ preset: "learner" | "pro" | "minimal" }` or
  `{ preset: "custom", dock }` (the dockview arrangement, kept opaque by the schema). Without one, the preset follows
  the mode (pro → Pro, otherwise Learner). The header's Layout menu picks a preset or saves the current arrangement
  (`session.saveLayout`, core's `saveLayout`), and exports or imports a `larkcode-layout.json` file
  (`{ larkcodeLayout: 1, name, dock }`, at most 256 KB, read and validated in the main process through the native
  dialogs: `app.exportLayout`, `app.importLayout`). The renderer remembers the user's dragging per project in local
  storage, keyed to the project layout it started from, and lays the panels out again when that layout changes. A
  saved arrangement missing a panel falls back to Learner with a notice.
- **Providers.** `google` (official `@ai-sdk/google`, `GOOGLE_GENERATIVE_AI_API_KEY`, JSON mode because Gemini's
  response schemas accept only part of JSON Schema) and `ollama` (the generic OpenAI-compatible adapter, default
  `http://localhost:11434/v1`, no key unless `apiKeyEnv` names one). Ollama has no official AI SDK adapter, and the
  community one isn't worth the extra dependency.
- **Docs and project files.** A VitePress site in `site/` (getting started, how a session works, the app, the CLI,
  Claude Code, models with the provider capability table, configuration, security; a test keeps the capability table
  in step with the providers' defaults), `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `CHANGELOG.md`,
  issue and pull request templates. Version 0.1.0 everywhere; `rpc` and `ui` are private, `schema`, `providers`,
  `core` and `cli` are ready to publish.
- **Not yet:** a capability tier table measured by the eval suite (there is no eval suite yet), `larkcode open`, OS
  notifications and the dock badge, "Open in editor", the working-tree watcher, the History panel and pause.
  Installing and updating signed builds can only be checked once signing is set up.

### Settings dialog

The desktop app edits the project's settings in a **Settings…** dialog (header button; LarkCode/File menu,
CmdOrCtrl+,; menu command `settings`) instead of hand-editing `config.json`. Schema: `ProjectSettingsSchema` (depth,
quiz, manualTests, budget, models), with `projectSettings(config)` and `withProjectSettings(config, settings)`; the
harness view carries `settings`. RPC `session.saveSettings({ settings })` runs core's `saveSettings`, which re-validates,
rewrites only those fields (mode, checks and layout stay as on disk) and returns what changed for the notice
(`describeSettingsChanges`). It works in any phase and, like any action, is refused while another runs. The UI checks the
fields first (`parseSettingsForm`) and marks each invalid one. Changes take effect at the next step that reads them; a
custom base URL still asks before receiving a key. Mode isn't edited: it only picks the starting preset and default
layout.

### Languages

Two settings decide what language the user reads (English and Japanese so far):

- **System language:** LarkCode's own text: menus, buttons, messages, questions, the command line. One for the whole
  app, saved in `preferences.json` in the user's LarkCode folder (`PreferenceStore`), which the app and the command line
  share; without one, the computer's language. Changed in Settings, in the app's Language menu or with
  `larkcode language`. RPC `app.language` and `app.setLanguage`; `app.languageChanged` tells every open window, which
  draws itself again. The page asks for the language before it draws anything.
- **Conversation language:** `language` in the project's `config.json`; absent means the system language. The models
  answer in it, and write designs, plans, explanations, quizzes, manual tests and code comments in it.
  `withConversationLanguage` adds a rule to every role's system prompt (`guidedProviders`), read again for each request.
  The headings LarkCode itself puts in `spec.md` and `lld.md` follow it too (`conversationLanguage`). A project with no
  language of its own, in an English LarkCode, gets no rule, so its prompts are as they were.

`@larkcode/i18n` keys the catalogue by the English text: t`Approved **${title}**.` looks up `Approved **{0}**.`, so the
source stays readable and a missing translation shows English. `ja.test.ts` reads every package's source and fails for a
text with no translation, or a translation whose text is gone. Prompts, tool results, logs, checkpoint messages and the
plugin's hook output are read by models or programs, and stay in English. A document keeps the language it was written
in, so code that looks for a heading accepts it in every language (`everyForm`).

### The chat panel

The workspace's left column is a chat, like Claude Code's, in place of the old request form, actions bar and status
line. The dockview panels sit to its right (the splitter is draggable, 320 to 760 px, remembered per window).

- **Routing.** RPC `session.chat({ message, mode })`. While a spec, plan or re-plan is under review, the message is
  feedback on it. Otherwise the planner reads it with the `chat_triage` prompt (core `triageMessage`: the working
  tree, the last 8 message turns, the task under way, the line budget) and returns an `assessment`, a `route`
  (`answer`, `quick`, `unsure` or `plan`), `estimatedLines` (everything asked for, added up, tests left out), the
  `reply` and, for `quick` and `unsure`, a `change` (title, brief, files, how to check it). `routeFor` applies the
  rules: only `answer` while a task is under way (any phase but SPEC and DONE); `quick` for at most
  `SMALL_CHANGE_MAX_LINES` (200) lines; `unsure` when the planner says so or its route and line count disagree. Size
  is the lines somebody has to write: files only moved or copied count 0. A file the change needs from another folder or
  repository is first copied by the chat's tools to the files the user sent, where the chunker, which sees only the
  project, can use it by its stand-in. In
  Code mode a quick change runs `startSmallChange`: no HLD, no LLD and no further planning call. The triage's brief
  stands in for `spec.md`, and the plan is one `wholeRequest` chunk that may change any project file, has a 200-line
  budget and skips the design review, so the only model calls left are the
  chunker's, the explainer's and the planner's logic review. An unsure or
  a big request gets an **offer** (`session.takeOffer({ turnId, choice })`): `one-chunk` (unsure only) does the same
  from the saved brief, `split` runs `startSplitChange` (a short HLD and an LLD with one chunk for each feature, both
  approved without a stop), `plan` drafts a full plan. The user can also choose in words (session actions `one-chunk`,
  `split-chunks` and `draft-hld`). In Plan mode any change writes a full spec with questions.
  A small change stays one: asked for differently (`restart-plan` with a note, or feedback on its plan), it is done
  again in one chunk by `redoSmallChange`, never with an LLD, and the planner is told it has no HLD or LLD.
  `start-fresh` with a small new request does that in one chunk too.
  At DONE, new work first runs `startNewTask`, which clears the finished task (request, spec, plan, chunks, answer key)
  but keeps the config, log and chat, takes a `new-task` checkpoint and returns to SPEC.
- **Turns.** Every action the chat shows is recorded as one turn in `chat.json` (`ChatSchema`, at most 200
  turns): the trigger (a message with its mode, or a button label such as `Approve chunk 001`), the route, the
  reasoning, the steps (progress lines, the planner's questions and the answers), the reply (the action's notices, or
  its error) and the outcome (`done`, `failed`, `cancelled`). Quiet actions (layout, settings, checking off manual
  tests) aren't recorded. The service wraps every provider so streamed reasoning (`TextRequest.onReasoning`, fed by the
  AI SDK's reasoning deltas) reaches the client as `session.reasoning` notifications and the turn; the triage's own
  assessment is added too, so every model shows some reasoning.
- **UI.** Recorded turns show the user's message (or the button pressed), a route label, `Thought process` and
  `N steps` collapsed (tool-call style), the reply in light Markdown, and an open offer's buttons. The turn in progress
  streams the same from notifications, with the planner's questions answered in the chat box. Above the box, a card
  shows what LarkCode is waiting for with the phase's actions; the box has the Code / Plan / Explain mode menu
  (Shift+Tab cycles; the mode is the project's, saved in `chat.json`) and a stop button while something runs.
- **Context window.** `promptRoom` is a model's `maxContext` less room for the reply and for the instructions and
  skills added to every prompt; `promptAllowance` shares it between the project (50%), the conversation (15%, 1,500 to
  24,000 tokens, 60,000 on a large window) and lookups (25%). `loadConversation` has the role's own model summarize
  the task's older turns once they pass their share, and saves the summary in `chat.json` (`summary`, up to a turn id)
  so later messages reuse it; the turns stay. `snapshotFor` sends a project of up to 12,000 tokens whole; of a larger
  one, only the files relevant to the request (`relevantFiles`: the files it names or the chunk changes, the ones
  sharing its words, what those load and are loaded by, and the top manifest, README and entry points), at most 30,000
  tokens, without a model call. Above a 128,000-token window these limits grow with it, up to 4 times (`windowScale`).
  Roles look the others up. It lists folders when the file list is too long. A chunk's project files give way to its designs (`promptAllowance`'s `reserved`), and
  generated files such as lockfiles are named without their contents (`renderCurrentFile`). `fitInput`, inside `runRole`,
  summarizes the `spec` and `lld` of any role's input that still doesn't fit, with the HLD's mocks kept word for word
  for the planner and chunker. The mocks a chunk names (`neededMocks`; all of them when it names none) are never left
  out. A model's window is its `maxContext`, else what its provider or models.dev lists (`withModelWindows`, cached for a
  week in `model-windows.json` in the user's folder), else `contextWindowOf`'s default. A prompt that is too long after all that is sent
  with a note (`checkPromptFits`). Counts are estimates (`estimateTokens`); `model-call` log events carry both the
  estimate and the provider's count, from which `session.contextUsage` works out the meter.
- **Queued messages.** A message sent while something runs is queued in the renderer (`useSession` `queue`), shown
  above the chat box, and sent with the mode it was written in once the session is idle, one per idle moment, so the
  backend still runs one action at a time. Each can be taken back into the box (Edit, or Up in an empty box) or
  removed. A failure or Stop pauses the queue until Resume, so queued messages never run on into a state the user
  didn't expect. The queue is per window and is dropped when the window switches project.
- **From HLD to LLD.** In the app, approving the HLD (button or chat) writes the LLD in the same step, and stops for the
  LLD's review. If that fails or is stopped, the approval is kept and the decision card offers Write the LLD.
- **Notifications.** When an action ends with a new or revised HLD or LLD, proposed LLD changes, a new chunk, a quiz or a
  set of manual tests, the session service reports it (`onReady`) and the window shows a system notification if no
  LarkCode window has the focus (`ready-notice.ts`).
  Clicking it brings the project's window to the front. A window has one notification at a time, taken away when it gets
  the focus. There is no setting: the OS's own notification settings turn them off. macOS asks the user to
  allow them when their first step starts (`notification-access.ts`). When it refuses one, the Dock icon bounces and
  LarkCode says so once, with a button for the system settings; **Notifications…** in the menu does the same and sends
  a test, because macOS doesn't report every switch-off. macOS keys the permission to the app's ID and signature, so
  from source the app runs in a copy of Electron.app that `dev-app-name.mjs` makes: LarkCode.app (the Dock shows the
  file's name), with LarkCode's name, icon and an ID of its own, signed and registered with Launch Services.

- **Attachments.** The chat box takes images (PNG, JPEG, GIF, WebP, up to 5 MB) and UTF-8 text files (up to 256 KB each,
  512 KB in all), at most 10 per message, from the paperclip button, a paste (a screenshot; copied text still pastes as
  text) or a drop on the chat. `sniffAttachment` (schema) judges the kind from the bytes, in the renderer as files are
  added and again in core. `session.chat` takes `attachments`: new files as `{ name, data }` (base64), or ones an
  earlier message saved, when a message is resumed. Core `saveChatAttachments` checks them and saves them in `assets/`
  in the state folder under their own names, made safe for every OS (`saveChatFiles`; a name that is taken gets a
  number, never overwritten), so the models find them later without anything appearing in the project. When code needs
  one, a chunk adds a project file whose content is the stand-in `larkcode-file:<name>` (`chatFileStandIn`); git
  resolves it to the sent file's bytes when the files are written, and a name that doesn't exist goes back to the model.
  In the chat, `cp` from the state folder does the same without asking: `decidePermission` lets the chat look at the
  project's state folder and copy out of it, asks before anything that changes it, and `harnessGuard` refuses to delete it
  or touch another project's. Pictures older versions kept in `attachments/` count as sent files too. The turn's trigger
  records each (`ChatAttachmentSchema`: id, name, kind, size, path); the chat shows them as chips, with thumbnails from
  `session.readAttachment`. For the models, `withAttachments` adds the images' names and quotes each text file in the
  message text, and `runRole`'s `images` sends the images with the prompt's last user message (`Message.images`; the AI
  SDK adapter turns them into image parts). The triage, explain mode and the spec writer (questions and draft, new
  requests and feedback) see the images; the spec has to describe what matters in them, since later steps only read the
  spec. Plan and re-plan feedback get the text files only. Earlier messages' attachments are named in the history, not
  sent again. Text files become part of `request.md`. A taken plan offer reloads its message's files. The chat's `read`
  tool shows the model an image it reads, and goes on without it when the model can't read images.

### Resuming an interrupted step

- **Journal** (`resume.json`, `ResumeJournalSchema`, core `ResumeJournal`): the desktop service opens one for
  every chat turn except explain mode. It wraps the turn's providers, passes itself as the `checkCache` that every
  `CheckWorktree` gets through `SessionOptions`, and sits behind the planner's questions. Each model reply, check run
  (keyed by the commit's tree, the steps and the commands, since a re-made commit has a new sha) and answer is saved as
  it finishes, keyed by a SHA-256 of exactly what was asked plus how many times the turn asked it. Running the step
  again replays matching entries in order and asks the model only from the first change on; a different model, spec or
  check command is asked afresh. Work cut short by the abort is never saved. A single test's run is saved too: its
  output has times in it, so a second run would change every later request.
- **Lifetime.** A cancelled or closed step keeps everything, and so does one whose model can't be reached (a usage
  limit, a refused key, an outage), so a finished chunk isn't written again because its explanation failed. A step that ends otherwise removes everything when the
  cursor moved (the session went on) and only its own entries when it didn't (a question answered, a step that failed),
  so an earlier interrupted step stays resumable. `session.discardResume` (Start over / Discard) removes the file.
  Checkpoints leave it out, so a rewind never brings back a stale one.
- **UI.** `HarnessView.resume` (trigger, saved steps). The decision card's main step becomes `Resume: <step>`, with
  Start over; a message cut short before it changed the phase gets its own card that sends it again. Closing a window
  (or quitting) while a step runs asks first (`SessionService.busyWith`), then cancels it and waits up to 5 s
  (`stop()`) so its work is saved. The CLI journals writing a chunk
  (`resumable`); its other steps start over.

### Project instructions and skills

- **Instruction files** (core `loadInstructions`): the user's `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and
  `AGENTS.md` in the LarkCode user folder, then the project's `CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md` and
  `CLAUDE.local.md`, folder by folder from the root down (a file below the root is marked as applying to its folder),
  then the root's `.claude/rules/**.md`. Both CLAUDE.md and AGENTS.md are read; `@path` imports are followed up to
  4 deep, and a file reached twice is read once. A project file may only import from the project, and a user file
  only from the home folder. LarkCode's own `<!-- larkcode:start -->` section of AGENTS.md is left out. Limits: 16k
  characters a file, 48k in all.
- **Skills** (core `discoverSkills`, the Agent Skills format of agentskills.io): `<root>/<name>/SKILL.md` with YAML
  front matter (`name`, defaulting to the folder, and `description`, required; other fields ignored). Roots, first wins
  on a name: the project's `.larkcode/skills` (where new skills go), `.claude/skills` and `.agents/skills`, then the
  user's `~/.claude/skills`, `~/.agents/skills` and `skills` in the LarkCode user folder. A project skill that links
  outside the project is left out.
- **Built-in skills** (`packages/core/builtin-skills/`, compiled into `builtin-skills.generated.ts` by
  `scripts/generate-builtin-skills.mjs` because the desktop app bundles core): `test-driven-development` and
  `systematic-debugging` (adapted from obra/superpowers, MIT), `frontend-design` (adapted from anthropics/skills,
  Apache-2.0), and `security-and-hardening`, `api-and-interface-design`, `code-simplification`,
  `documentation-and-adrs` and `frontend-ui-engineering` (adapted from addyosmani/agent-skills, MIT),
  `web-interface-guidelines` (adapted from vercel-labs/web-interface-guidelines, MIT), `ui-design-fundamentals`
  (written for LarkCode from WCAG 2.2, NN/g, Material 3, Apple's HIG and Refactoring UI, Apache-2.0),
  `design-system-setup` (written for LarkCode: setting up shadcn/ui on Tailwind, plain CSS tokens or the platform's
  theme, Apache-2.0) and `svg-illustration` (written for LarkCode: when to use existing artwork or an icon library, and
  how to construct a drawing in code, Apache-2.0), each with its
  license and an "In LarkCode" section. **Design skills** (`ui-skills.ts`): a task with a user interface (judged by
  the request's words, the HLD's design direction or the plan's file extensions) always uses `ui-design-fundamentals`
  and `frontend-design`, plus `web-interface-guidelines`, `design-system-setup` and `svg-illustration` for the web; `writeSpec` puts them in `skills.json` before
  the planner writes the HLD and keeps them after, and `loadProjectGuidance` adds them on every call. The HLD's
  optional `designDirection` renders as "## Design direction" after the requirements. Plain Markdown, no scripts. Listed after every
  other skill, and replaced by a project or user skill of the same name. `skills.builtin` in `config.json` (absent
  means on; only `false` is written) turns them off, from Settings or `larkcode config set skills.builtin off`.
- **Language guides** (`packages/core/language-guides/`, compiled into `language-guides.generated.ts` by
  `scripts/generate-language-guides.mjs`): one short guide for each of 15 languages with its install, build and test
  commands, what breaks a setup, common mistakes and testing. `language-guides.ts` picks them: a chunk's files decide
  for the calls that write and review it (`TextRequest.languages`, set by `aboutLanguages`), and everything else goes by
  the plan's files, or before there is a plan by the request, the answers, the tech stack and the project's files. SQL
  also goes by a chunk's words. At most four a request, last in the system prompt, none for looking at pictures. Off
  with `skills.builtin`.
- **Delivery** (core `guidedProviders`, used by the CLI's `providersFor` and the desktop session service): the
  planner, chunker and reconciler get, at the end of every system prompt, the instruction files, a list of every
  skill (name, description, path) and the full instructions of the skills in use. The guidance is read again for
  each model call. LarkCode's own rules win over the instructions where they conflict.
- **Choosing skills**: the HLD's `skills` field (`SpecDraftSchema`) names the skills the task follows; `writeSpec`
  saves them in `skills.json` (`ActiveSkillsSchema`) and lists them in `spec.md`. The chat can read any
  listed skill with its read tool: the user's skill folders are readable without asking, like the project.
  `larkcode skills` lists what the models get, and what was left out and why.

### Design quality

Four parts, all in core except the page renderer, so that UIs are designed once, built from real parts, and looked
at before the user sees them:

- **Design system** (`SpecDraftSchema.designSystem`, `DesignSystemSchema` in `@larkcode/schema`): with the design
  direction, the planner picks a component kit (the project's own, else shadcn/ui on Tailwind for React, shadcn-vue
  or shadcn-svelte, plain CSS custom properties without a framework, the platform's components for native apps) and
  the tokens: a palette with roles (`background`, `text`, `primary`, `on-primary`...) and schemes, fonts, a type
  scale, spacing and radius. `paletteProblems` checks every text role against its backgrounds for WCAG AA (4.5:1); a
  palette that fails goes back to the planner once, with the diagrams check. `renderDesignSystem` adds it to the
  design direction as "### Design system", and `writeSpec` saves it in `design.json` (`DesignFileSchema`).
  A new task in the same project is shown the saved one and told to keep it; `continuedDesignSystem` puts back colours
  and sizes its draft left out, unless most of the draft's colours are new (a new look). `isContinued` then tells the design review
  to accept every colour and font the pages had when the task began, and the colours of every stylesheet.
- **Screen mocks** (`screen-mocks.ts`): in place of wireframes, a UI task's HLD carries up to 5 `mocks`
  (`ScreenMockSchema`: screen, caption, `views` out of `MOCK_VIEWPORTS` (`desktop` 1280x800, `tablet` 820x1180, `mobile`
  390x844, `terminal` 880x640), and a whole self-contained HTML page of at most 24,000 characters; a terminal mock is one `pre`), styled with the design system and the design
  skills' guidance on a distinctive look. `mockProblems` sends a full HLD back once (with the diagrams and palette
  checks) when it has a design direction but no mocks, a mock that leaves out one of the HLD's views or has no media query for it, or a mock with scripts, event handlers or outside files;
  quick changes skip it. `renderMocks` writes each as "### Mock N: screen", a ` ```mock desktop ` fence
  (backticks escaped as `&#96;`) and a caption, at the end of the design direction, so the LLD, every chunk and the
  design review read them with the spec. The UI's Markdown passes the fence's text after the language as `meta`;
  `ScreenMock` (`chat/screen-mock.tsx`) draws the page as an SVG `foreignObject` picture in an `<img>`
  (`mockPicture`: DOMParser, scripts, frames, links, metas and `on*` attributes removed, a frame style that sizes
  the page to its viewport, XMLSerializer to XHTML), so nothing in it runs or loads and the app's CSP is unchanged.
  It fits the panel and toggles to full size on click; its HTML is under **Mock HTML**.
- **Mock review** (`mock-review.ts`): with a page renderer, `writeSpec` opens each mock in each of its views before the
  user sees the HLD, measures it (`auditIssues`: also texts on top of each other, `overlapping`), and shows the planner
  the pictures (`mock_review`). What is wrong goes back to the planner once, as small corrections; what is then still
  measured is told to the user. A chunker copies a mock with its mistakes, so they are cheapest to fix here.
- **Views**: `spec_questions` has a field of its own for the question which views to support (`VIEWS_QUESTION_RULE`), so
  it isn't lost among the others, and LarkCode asks it itself when an HLD is revised that has mocks but no views; the HLD keeps the answer as `views`, a "**Views:**" line in the design direction. A
  mock is one page for all of them, with media queries, rather than a page for each: that costs a planner far less, and
  the chunker gets the breakpoints ready to copy. `ScreenMock` draws it once per view, inside an `<svg>` so that its
  media queries go by the mock's own size, not by how large the picture is shown. The design review captures the page
  in the same views (`viewportsFor`).
- **Design code** (`design-code.ts`): the planner writes the mocks as production HTML and CSS (tokens, states, media
  queries), so a cheaper chunker carries a design over instead of designing. `splitDesignCode` takes them out of the
  spec for the prompts that write chunks and passes them as `designCode` with `DESIGN_CODE_RULE`, those the chunk names
  first. `fitInput` summarizes the spec and LLD as needed but never the design code: with still no room, whole mocks are
  left out from the end, with a note. The LLD's chunks name the mock they build (`DESIGN_PLAN_RULE`). A finished
  terminal screen is compared with its mock by a test the chunker writes.
- **Mock comparison** (`mock-compare.ts`): the review renders the mocks at the page's widths (`captureMocks`, under a
  CSP that runs and loads nothing), picks the one sharing the most texts with the page (`mockShownBy`, at least 3) and
  compares elements paired by their text: font, size, weight, line height, letter spacing, colours, corners, border,
  shadow, and a button's padding (`mockDifferences`). Unbuilt parts and real data never match, so they aren't reported.
  When something differs, the page before the chunk is opened too, and elements the chunk
  left alone are skipped, as is any difference that came up during the task, on new elements as well: the user made or
  accepted it. What the page already had when the task began (`AnswerKey.baseSha`) still counts on elements the chunk
  restyles, since a redesign is there to replace it. The other checks
  accept that page's colours, fonts, sizes and contrast, and the reviewer sees its screenshots.
  The fixed page is measured once more and gets one more fix. Colours, fonts, sizes and contrast the mocks use don't
  count against the page in the other checks (`withoutApproved`). No model is called, so it runs with the review off.
- **Design references** (`design-references.ts`): in a task with a user interface, pictures attached to the request
  or HLD feedback are saved in `design/` as references, and each linked page (up to 3 a message) is opened
  by the page renderer, screenshotted and measured (`measuredStyleText`: its most used colours, fonts, sizes, radii
  and spacings). The planner gets the pictures and screenshots with a note, and is told to take the palette, type,
  spacing and feel from them. A revision keeps the earlier references and shows up to 3 again. At most 6 are kept.
- **Design review** (`design-review.ts`, called from `generateChunk` for just-in-time chunks): a chunk that passes
  its checks, changes a web UI file and belongs to a task with a design direction or design system is reviewed once:
  colours outside the palette in the files it wrote (`offPaletteIssues`, which lets the token file define shades);
  then, with a page renderer, the preview is opened in the check worktree (`checks.preview`, or a plain `index.html`
  found by `detectStaticPreview`; a dev server is started with `{port}` replaced by a free port and stopped after, with
  everything it started: check commands and servers run in process groups of their own, see `process-group.ts`),
  captured at 1280 and 390 px (desktop only for a desktop app), audited by `PAGE_AUDIT_SCRIPT`, and shown to the
  planner model with up to 3 references (`design_review` prompt: summary and problems, major or minor). The audit and
  the major problems go back to the chunker for up to `MAX_DESIGN_FIX_ROUNDS` (2); a fix that never builds is
  dropped for the chunk as it was. A page that won't open or a model that can't read images only leaves a note.
  `design.review` in `config.json` (absent means on; Settings or `larkcode config set design.review off`) turns it
  off, but for the mock comparison. Cost per UI chunk: a page load per viewport and mock, one planner call with 2 to 7
  images, and at most two chunker calls (four when the page still differs from its mock).
- **Time limit on the reviews** (`review-limit.ts`): the clock starts when a chunk passes its checks. The design review's
  first look gets 2 minutes and, when only it found something, the look and the fixes 3 minutes together. When the
  logic review found bugs, all of it gets 5. When the time is up, model calls and commands are stopped, the
  last version that passed its checks is the chunk, and the chat lists what is still open: how a page looks is the user's
  to judge in the end. The screen comparison after a fix the user asked for has the 3 minutes too, and the fix is kept when
  it isn't done by then. When the chunker
  changes nothing for the design review's problems, they aren't sent back a second time.
- **Pictures of a program with its own window** (`picture-review.ts`): a game or native app has no page to open, so the
  planner sets `checks.pictures`, a command that draws each screen to a PNG file in the folder `LARKCODE_PICTURES`
  names, with the program's own drawing code and no window. The first chunk that draws a screen builds it and later ones
  extend it. After a chunk passes its checks the command runs in the check worktree at the chunk and at the version
  before it, which a lean start draws in a worktree of its own while the model writes: a native app that drew 88 screens
  in 74 seconds used up the first look's time by drawing them twice. Only pictures that changed (at most 4, each screen
  before its variants) go to the planner model, with the same screens before the chunk and
  the mocks (as pictures when there is a page renderer, else their code in the design direction). The prompts are the
  design review's; a thorough review looks once more after the fixes. A fix the user asks for is compared the same way
  as a page's. It needs no page renderer, so it works in the CLI too. A command that fails, or a model that can't read
  images, leaves a note and never stops a chunk.
- **What is left alone**: elements a later chunk's intent or items name (`textsForLater`) aren't measured or restyled,
  and the reviewer is told what later chunks do. A screen a later chunk removes only has to stay usable: polishing the
  old lobby of a game that was about to lose it took two minutes. A mocked screen of the chunk's that the opened page doesn't show is
  named to the user as not measured.
- **Screens the first page doesn't show** (`state-preview.ts`, thorough reviews with a reviewer): when the opened page
  reads as it did before the chunk, or lacks a mocked screen the chunk builds, the planner model writes a throwaway page
  that renders the chunk's real components with made-up data, at up to 3 paths (`state_preview`; one retry when it is
  blank). It is committed on top of the chunk's commit, opened in the check worktree and forgotten: every file of it has
  `larkcode-preview` in its path, and none reaches the user. A state's page has less around it than the app, so it is
  not measured against the mocks, the reviewer is told so, and a second look asks only whether the first one's
  problems are gone; there is no third. Errors that page logs are ignored, so are problems the reviewer puts down to it
  (`isFromThrowawayPage`), and the chunker is told that the page isn't in the project: it once spent six minutes looking
  in the user's app for faults of a made-up page.
- **Automatic checks** (`auditIssues`): a blank page, console errors, text below WCAG AA contrast (computed colours,
  blended over the real background), a page wider than a phone, controls under 24 px, images without alt, and, with
  a design system, fonts, font sizes and colours that aren't in it. What a dev server draws over the page (Next's
  badge) is hidden first.
- **Page renderer** (`PageRenderer` in core; `createElectronPageRenderer` in the desktop main process): a hidden,
  sandboxed window in an in-memory `larkcode-preview-<n>` session (one for each preview open at a time) with no preload, no
  popups, no permissions and no navigation to another origin. A page opened from a file could otherwise read any file on
  the computer, so its session loads only files of the project folder, links followed, and no env files
  (`previewFile`). Short animations are brought to their end before a page is measured and pictured, so a
  dialog isn't judged halfway through fading in. The CLI has none, so there the review checks only the code and links stay text.

### Margin notes and explain mode

- **Margin notes** (`margin-notes.json`, `MarginNotesSchema`, at most 2000): an explanation saved against a
  block of code: file, range, kind, text, source (`chunk` or `explain`), the chunk id, and `blockHash`, a SHA-256 of
  the block's lines (line endings and trailing spaces removed). Core `locateBlock` finds the block where it was, else
  the identical block nearest to there, else nowhere: so a note follows code moved down by an insertion and drops out
  once its lines change or go. Reads (`readMarginNotes`, the code browser) change nothing on disk; every save
  (`saveMarginNotes`, serialised per project) prunes dead notes, skips drafts whose code changed since they were
  written, and replaces an identical note (or the same chunk's earlier note on the block). `approve` saves the approved
  chunk's annotations, read against its `appliedSha` (`saveChunkNotes`); a failure there comes back as
  `notesWarning` without undoing the approval.
- **File summaries**: with each chunk the explainer writes a short plain-language summary of every file the chunk
  changed (what the file is for, then what its code does; about 80 words, no technical terms). It is given the file's
  earlier summary, from the nearest earlier chunk of the plan or else `file-summaries.json`
  (`fileSummariesBefore`), and keeps the sentences that are still true. `chunk.json` stores both texts
  (`fileSummaries`: `summary`, `before`), and the UI compares them word by word (`summaryParts`) to show what the chunk
  changed in red; a new file has no `before`. Files a reply leaves out are asked for once more on their own, and a
  chunk is never held up for want of one (`describeFiles`). `approve` saves them with a hash of the file, so the Code
  panel can say when a file has changed since.
- **Code browser**: RPC `session.listFiles` (git's tracked and untracked files, minus `isPrivatePath` and symbolic
  links, with note counts) and `session.readFile` (only listed paths; binary or over 1 MB shows no text), both
  read-only. The UI's **Code** panel shows a folder tree and the file through `AnnotatedCode` with Shiki highlighting,
  each note captioned with its source.
- **Explain mode** (`ChatMode` `explain`, saved as `chat.json` `mode`; `session.setChatMode`, `larkcode chat-mode`,
  `/lc-explain`): the chat runs `explainMessage` (explainer role, prompt `explain_mode`: numbered project files, the
  spec, the session, recent turns) and saves the answer's `notes` as margin notes; route `explain`. Read-only is
  enforced in layers: core `assertNotReadOnly` guards `writeProjectFile`/`removeProjectFile`, `moveTo` and the start
  of every session step (`approve`, `nextChunk`, `back`, `reject`, `writeSpec`, `planSession`, `replan`, quiz, manual
  test and review steps, `startNewTask`, `startQuickChange`); the desktop service refuses every method its
  `EXPLAIN_MODE_ACCESS` table marks `write` (layout and settings stay allowed, being the app's preferences);
  `checkWrite` denies every agent edit in the project; and the Claude Code hook (now also matched on `Bash`) denies
  shell commands except `larkcode status` and `larkcode chat-mode`. The UI disables the decision card's actions and
  shows a Read-only badge.

### Install and first run

Getting from nothing to a first spec takes a few steps, none of them hand-editing JSON:

- **One-command install from a clone:** `node scripts/install.mjs` (plain Node, runs before any build; logic in
  `scripts/install-lib.mjs`, tested in the `@larkcode/scripts` workspace package). It checks Node and git, runs
  `corepack pnpm install --frozen-lockfile` and `pnpm build`, writes a `larkcode` launcher to `~/.local/bin`
  (`%LOCALAPPDATA%\LarkCode\bin` on Windows), adds that folder to the shell's start-up file with the user's yes, and
  adds the Claude Code plugin (`claude plugin marketplace add <repo>` + `claude plugin install larkcode@larkcode`) when
  `claude` is installed. Re-running it is safe.
- **The CLI inside the desktop app:** electron-vite builds a second main entry, `out/main/cli.js` (from
  `packages/desktop/src/cli/index.ts`, which calls `runCli` from `@larkcode/cli`). **Install Command Line Tool…**
  (LarkCode menu on macOS, Help elsewhere) writes a launcher to the same folder that runs it with the app's executable
  and `ELECTRON_RUN_AS_NODE=1`, then offers to add the PATH line. So the app alone gives you `larkcode` and, through it,
  the Claude Code plugin.
- **Models at setup:** `SetupProviderSchema` (anthropic, openai, google, deepseek, qwen, kimi, glm, minimax, ollama) and `DEFAULT_SETUP_MODELS` in the
  schema; `modelsForProvider(provider, model?)` puts every role on one model. `larkcode init` takes `--provider` /
  `--model`; on a terminal it asks for the mode and the provider (those with a key first) and offers to save a missing
  key; otherwise it uses the first provider with a key, or leaves `models` empty and says what to do. The desktop setup
  screen has the same provider choice (`session.init({ mode, provider })`). `larkcode models [provider]` shows or
  switches them later.
- **Settings parity:** `ProjectSettingsSchema` covers every `config.json` field but `layout` (mode, depth, quiz,
  manual tests, budget, models, checks) and `saveSettings` writes it. The desktop Settings dialog and `larkcode config
  [set|unset]` both edit it: choosing a mode applies its preset (`applyModePreset`), check commands are typed as
  command lines (`parseCommandLine` / `formatCommandLine`, no shell), and models can be put on one provider's default
  for every role. Model names are picked from the provider's own list or typed (`listModels` in core, over
  `listProviderModels`, with models.dev as the stand-in when that can't be read; `session.listModels`, `larkcode models
  <provider> --list`). The dialog's **Test saved models** is `larkcode check-models` (`session.checkModels`).
- **Keys set once:** `larkcode keys [list|set|remove]` saves keys in `keys.json` in the user's config folder
  (`userConfigDir`: `$LARKCODE_CONFIG_DIR`, `~/.config/larkcode`, `%APPDATA%\LarkCode`), mode 0600, only for
  credential-like names (so check commands never see them). The environment wins over a saved key; the desktop app
  uses them too, after its own keychain-saved keys and the environment (`inKeysFile` in the API keys view). `set` reads
  the key without echo, or from stdin, so it never lands in shell history.
- **`larkcode doctor [path]`:** Node, git, git identity, `larkcode` on PATH, API keys, the project's models and their
  keys, and the Claude Code plugin, each `ok` / `warn` / `FAIL` with a `fix:` line; exit 1 on any FAIL.

Not done here (they need decisions outside the repo): publishing `@larkcode/cli` to npm (`npm i -g`), a Homebrew tap,
and signed releases, which would make the app download the only step.

## 8. Agent-tool mode

For people who'd rather stay in Claude Code or similar tools:

- `larkcode init --agent-notes` creates the state folder and adds a marked section to the project's `AGENTS.md` (created
  if missing, refreshed in place on later runs) that explains the protocol to agent tools.
- `plugin-claude-code` provides:
  - slash commands: `/lc-spec`, `/lc-plan`, `/lc-next`, `/lc-review`, `/lc-reject`, `/lc-quiz`
  - a `PreToolUse` hook on Edit/Write that **blocks writes over the chunk budget** and writes outside the current chunk's `files`
  - commands that call `larkcode` CLI subcommands (`larkcode check`, `larkcode reconcile --json`), so the logic lives in core rather than in prompts
- Enforcement is weaker than in the app, since the host agent controls the loop. The docs should say so plainly.

### The Claude Code plugin (M8)

`packages/plugin-claude-code` is a Claude Code plugin named `larkcode` (static files: `.claude-plugin/plugin.json`,
`commands/`, `hooks/hooks.json`, a README); the repo root's `.claude-plugin/marketplace.json` lists it. LarkCode's own
models still plan and write every chunk; Claude drives the CLI, presents chunks and helps the user understand them.

- **Commands.** `/lc-status`, `/lc-spec` (runs `larkcode init` first when needed), `/lc-plan`, `/lc-approve`,
  `/lc-next`, `/lc-reject`, `/lc-back`, `/lc-review`, `/lc-replan`, `/lc-quiz` and `/lc-reexplain`, each a prompt
  that may run only `larkcode` (`allowed-tools: Bash(larkcode *)`). They tell Claude to pass the user's words as one
  quoted argument, to allow the model-calling commands a long timeout, and never to answer quiz questions for the
  user. The planner's clarifying questions need a terminal, so `/lc-spec` has Claude ask up to three itself.
- **Hooks**, both `larkcode` subcommands reading Claude Code's hook JSON on stdin, so the logic is in core and the CLI.
  hooks.json runs them through `hooks/larkcode-hook.mjs` (`node "${CLAUDE_PLUGIN_ROOT}/hooks/larkcode-hook.mjs" <event>`,
  no dependencies), because Claude Code lets a tool call through when its hook fails: when `larkcode` isn't on the
  PATH or exits non-zero, the wrapper denies the write (PreToolUse) or tells Claude (SessionStart) inside a LarkCode
  project, and stays silent elsewhere.
  - `larkcode hook session-start` (SessionStart): in a LarkCode project, adds the protocol (`AGENT_NOTES`, the text
    `--agent-notes` writes) and `larkcode status`'s lines to Claude's context.
  - `larkcode hook pre-tool-use` (PreToolUse on Edit, Write, MultiEdit and NotebookEdit): works out the file's contents
    after the call (Edit and MultiEdit applied to the file as it is) and asks core's `checkWrite`, which denies: project
    files unless a chunk waits for the user (AWAIT_DECISION, QUIZ or RECONCILE; anything goes at DONE); files that
    aren't the current chunk's (its plan `files` plus the files its `chunk.json` changes); an edit that would take the
    lines changed in the chunk's files on top of `appliedSha` over the chunk's limit (`chunkLineLimit`: `boilerplateMax`
    for boilerplate, `targetMax` otherwise) unless it shrinks the count; and the state folder files other than
    `conventions.md` (and `spec.md` at SPEC_REVIEW). A denial is Claude Code's `permissionDecision: "deny"` with the
    reason; an allowed write prints nothing, leaving Claude Code's own permissions in charge. If anything fails inside a
    LarkCode project (unreadable state, a tool input LarkCode doesn't know, a bug), the write is denied with the error;
    outside one, an unknown tool input is ignored. The project is found by walking up from the file's folder to one that
    has a state folder; files outside any LarkCode project are left alone. Paths are compared after resolving symbolic
    links.
- **`larkcode status --json`** prints `{ phase, plan: { total, approved, skipped }, chunk: { id, title, status, files,
  lineBudget } | null, next }` for scripts and agent tools; the text status also names the chunk's files and budget
  while it is open for edits.
- **Resuming in the app.** Nothing in the state folder is plugin-specific, so a session started in Claude Code opens in
  the desktop app where it left off, and Claude's edits are reviewed like any other at approval.
- **Limits** (said plainly in the plugin's README): the hook sees only Claude's file tools, not Bash or the user's
  editor; the budget counts only the chunk's files; if `larkcode` (or `node`) isn't on the PATH Claude Code runs hooks
  with, every write in a LarkCode project is denied until it is. `larkcode check` and `larkcode reconcile --json` from the
  sketch above became `larkcode hook pre-tool-use` and the existing `larkcode review`.

## 9. Bring your own model

```ts
interface ModelProvider {
  id: string; // "<provider>:<model>", never credentials
  capabilities: {
    maxContext: number;
    maxOutput?: number;
    addedPromptTokens?: () => Promise<number>; // what wrappers add to every prompt
    structuredOutput: "native" | "json-mode";
  };
  generateText(req: {
    system: string;
    messages: Message[];
    json?: { name: string; schema: ZodType };
    signal?: AbortSignal;
  }): Promise<{ text: string; usage: TokenUsage; finishReason: FinishReason; warnings: string[] }>;
}
// One validate-and-retry loop shared by every provider (packages/providers/src/structured.ts):
function generateObject<T>(
  provider: ModelProvider,
  req: { name: string; schema: ZodType<T>; system: string; messages: Message[]; maxAttempts?: number },
): Promise<{ value: T; attempts: number; usage: TokenUsage }>;
```

- Adapters are thin: one request per call, behind the Vercel AI SDK. Keys the schema doesn't know and prose over its length limit don't cost a retry: the first are dropped, the second cut short (`parseLeniently`). `generateObject` appends the JSON Schema after the request (the end of the last user message, so the system prompt and the request stay the same whatever the call returns, and the provider's prompt cache covers them; Anthropic gets explicit cache breakpoints on the system prompt and the stable part of the first and last user messages), asks the API for JSON (natively where supported), parses the reply (tolerating code fences and surrounding prose), validates it with zod, and on failure sends the problem back to the model, up to 3 attempts. Transient API errors (429, 5xx) are retried by the SDK; every call accepts an `AbortSignal`. Replies are streamed, so the timeout is on silence (180 s with nothing received, before or during the reply) with a 30-minute cap per call: slow thinking models that keep streaming reasoning are never cut off. A JSON answer that turns into nothing but blanks (2,000 in a row, `blank-run.ts`) is stopped there, its open brackets are closed, and it is read and corrected like any other: in JSON mode a model that forgot a bracket can't stop, and one wrote blanks for four minutes.
- Shipped in M1: `anthropic`, `openai`, and `openai-compatible` (LM Studio, vLLM, OpenRouter, …; needs `baseUrl`); M9 added `google` and `ollama` (see "Launch (M9)"). A model entry is `{ provider, model, baseUrl?, apiKeyEnv?, maxContext?, maxOutputTokens? }` (plus `effort?`: `low` to `max`, which the AI SDK turns into each API's own thinking setting and `QWEN_EFFORT_BUDGETS` into Qwen's budget; Qwen and the Token Plan also take `thinkingBudget?`, default 8,192 tokens; DeepSeek, Qwen and the Token Plan take `thinking?`, and the explainer and quizmaster default to thinking off); `baseUrl` may not contain credentials. `chatgpt` runs on the user's ChatGPT plan: `ChatGptAccount` (core) signs in with OpenAI's Sign in with ChatGPT OAuth flow for open-source apps (dynamic client, PKCE, loopback callback, checked ID token) and keeps the rotating tokens in `chatgpt.json` in the user's config folder under a file lock, shared by the app and CLI; the provider uses the Responses API with `store: false` and takes no `baseUrl`, `apiKeyEnv` or `maxOutputTokens`. There is no Claude equivalent: Anthropic doesn't allow third-party apps to offer Claude.ai login. `openai` uses the official OpenAI adapter on Chat Completions (so reasoning models get `max_completion_tokens` and the developer role); `openai-compatible` uses the generic adapter in JSON mode. Later: `deepseek`, `qwen` and `kimi` use the official AI SDK adapters (DeepSeek's thinking models need `reasoning_content` echoed on assistant turns); `glm` and `minimax` use the generic adapter (MiniMax with the JSON request in the prompt only, as it documents no JSON mode). `PROVIDER_ENDPOINTS` in the schema lists each provider's global and mainland-China endpoints; `--region china` (CLI) or the Region field (app) sets `baseUrl` to the China one, and the provider's own endpoints skip the endpoint trust prompt. Tool calls (`TextRequest.tools`, `Message.toolResults`) go through the AI SDK's adapters, which write each API's own format, so no provider needs code of its own; a reply that calls tools comes with its `turn`, sent back unchanged because thinking models need their signed reasoning returned. A 400, 404, 422 or 501 answer is `ProviderRequestError.isRefused`, and callers go on without tools. Looking around before an answer and the chat's tools are still asked for in JSON. Prompts tell a model to think briefly (`DECISIVE_THINKING_RULE`) unless it paces itself or its effort is high or max (`thinksFreely`).
- Core runs every role through `runRole(provider, rolePrompt, input)`, where a `RolePrompt` bundles the role's system prompt, how its input becomes messages, and its output schema. `larkcode check-models` runs a small planner-style prompt on each configured model.
- In `config.json`, each role can use a different model (for example a strong model for planner and reconciler, a cheap or local one for explainer and quizmaster).
- API keys come from environment variables or the OS keychain, never from the state folder.
- A **capability tier** table in the docs records which models pass the eval suite for each role. The docs site has
  the provider capability table (defaults, structured output mode); the per-role tiers wait for the eval suite.

## 10. Milestones

| #       | Milestone                                                                                                                                                                                                | Done when                                                                                                                |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **M0**  | Monorepo scaffold, schema package, state store, git helper, CI (lint/test/typecheck), license                                                                                                            | `larkcode init` creates valid state files and an initial checkpoint                                                      |
| **M1**  | Providers: interface, Anthropic and OpenAI-compatible adapters, structured output with retry                                                                                                             | The same role prompt runs against two providers and passes schema validation                                             |
| **M2**  | SPEC + ANSWER_KEY + PLAN in the CLI                                                                                                                                                                      | A one-sentence request produces an approved spec and a 6–10 chunk plan in which every chunk builds when applied in order |
| **M3**  | Approval loop in the CLI (generate, present, approve, checkpoint, back)                                                                                                                                  | A whole small feature can be built by approving every chunk                                                              |
| **M4**  | Reconciliation (all categories), conventions, bug flagging                                                                                                                                               | The scripted eval cases for each category pass                                                                           |
| **M5**  | Rejection, alternatives, minimal re-plan, plan diff                                                                                                                                                      | A direction change in chunk 3 changes only the chunks that depend on it; the drift metric is recorded                    |
| **M6**  | Desktop shell: Electron main/preload/IPC, project picker, dockview layout, Changes/Description/Next/Plan panels, hover annotations                                                                       | The full loop can be driven from the desktop app in dev mode                                                             |
| **M7**  | Quiz mode (all types, grading, gating, re-explain) + Quiz panel                                                                                                                                          | The gated flow works end to end in both the CLI and the app                                                              |
| **M8**  | Plugin for Claude Code with the budget-enforcement hook                                                                                                                                                  | One session can be run in Claude Code and then resumed in the app                                                        |
| **M9**  | OSS launch: signed and notarized builds (macOS DMG, Windows installer, Linux AppImage/deb), auto-update, docs site, contributor guide, provider capability table, layout presets, ollama/google adapters | Public v0.1 release that installs and auto-updates on all three OSes                                                     |
| **M10** | Manual test panel: the explainer suggests manual tests per chunk, the user checks them off; off, optional or gated like quizzes                                                                          | The gated flow works end to end in the CLI, the app and Claude Code                                                      |

### Evals (start at M3, run in CI from M4)

`evals/scenarios/*`: small projects (CLI todo app, REST endpoint, expression parser) with scripted user actions:

- approve, partial edit, injected bug, rename, direction change, reject

They score:

- whether every chunk builds
- classification accuracy
- drift size
- annotation coverage
- quiz validity (are the questions answerable from the chunk?)

The same suite also produces the provider capability table.

## 11. Risks

| Risk                                                                       | Mitigation                                                                                                                                      |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Chunks that can't build on their own (big refactors)                       | Allow chunks marked `intermediate` that build after the next chunk, flagged in the UI                                                           |
| Misclassified diffs                                                        | Confidence threshold, then ask the user; measured by the eval suite                                                                             |
| Weak BYO models                                                            | Schema validation and retries, per-role model choice, published capability table                                                                |
| Cost and latency (answer key plus per-chunk generation)                    | Cheap models for explanation and quiz roles, prompt caching where providers support it, pre-generating chunk N+1 while the user reviews chunk N |
| Annotations losing their place after edits                                 | Re-anchor via diff mapping; fall back to block-level annotations                                                                                |
| Answer key leaking into "teaching" mode                                    | Stored as git commits under `refs/larkcode/answer-key/`, never in the working tree; only file counts are printed                                |
| Code-signing cost and complexity (Apple Developer ID, Windows certificate) | Set up signing in CI early (M6). Start with unsigned dev builds, and look at Azure Trusted Signing or SignPath (free for OSS) for Windows.      |
| Electron download size (~100MB+)                                           | Acceptable for a desktop tool. Keep the renderer lean, and use differential updates via electron-updater.                                       |
| Renderer security (model output shown as rich text)                        | Sandboxed renderer, strict CSP, render annotations as sanitized Markdown, never `eval` or inject model HTML                                     |

## 12. Open questions

- Whether to rename the `@larkcode/*` packages and `larkcode` command to match the LarkCode product name (check npm availability)
- VS Code extension or browser mode (reusing `ui/` plus a WebSocket transport): after v0.1?
- Which Apple Developer team signs the macOS builds (personal or a project org)?
- Languages officially supported at launch (the build/test detection presets)
