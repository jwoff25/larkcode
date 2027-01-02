# Changelog

All notable changes to LarkCode. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project uses [semantic versioning](https://semver.org/) (before 1.0, minor versions may break things).

## [Unreleased]

### Added

- Files a chunk creates are tagged "new" on their tabs in Changes and in the Code panel's file tree.
- Japanese. LarkCode's menus, messages, prompts and command line can be shown in Japanese or English. It starts in your
  computer's language; change it in Settings, in the app's Language menu or with `larkcode language`.
- A conversation language for each project: what the models answer in, and write the designs, plans, explanations,
  quizzes and code comments in. It is LarkCode's own language unless you change it in Settings or with
  `larkcode config set language`.

## [0.2.0] - 2027-01-01

### Added

- Big requests in the middle of a plan: LarkCode saves the request with its files and asks whether to add it to the
  current plan or make it the next one. You can carry on with the chunk on show meanwhile.
- A problem you report that has nothing to do with the chunk on show gets a chunk of its own, next or last in the plan.
  The chunk on show stays as it is.
- LarkCode looks for a bug's cause before it changes code: the chat sees what runs from the project, since when, and what
  the Terminal panel printed. It tells you when the app you have open is older than a fix.

### Changed

- Approving the HLD in the app goes straight on to the LLD, with no second button to press.
- In a project that already has code, the HLD and LLD cover only what changes, with one sentence on the rest of the stack.
- Chunks are 100 to 200 changed lines by default, up from 30 to 70, so a plan has fewer of them.
- A chunk stays in your files while it is being fixed, so an app you are trying keeps working.
- A simple app gets a shorter design.
- The chat stays readable while a step runs: the decision card is one line, and queued messages collapse to their number.
- Chunks, reviews and explanations share more of the models' prompt cache.

### Fixed

- A step no longer waits for minutes when a model forgets a bracket at the end of its answer and goes on with blank
  space. LarkCode stops the answer there and corrects it.
- After a usage limit or an outage, LarkCode goes on with a chunk's finished work instead of writing it again.
- The design review has time for an app that draws many screens, and a fix is kept when comparing its screens takes too
  long.
- When a review's fixes can't be finished, LarkCode says what is still open.
- A step no longer fails because its temporary folder can't be removed yet.

## [0.1.0] - 2026-12-31

The first public release.

### Added

- Installers for macOS, Windows and Linux with links that always download the newest version.
- Language guides: for 15 languages, how a project is built and tested and what to look out for. The models only get the
  guides of the languages a chunk or task is in, and `larkcode skills` shows which.
- Games and native apps: LarkCode has the program draw its screens to picture files and compares them with the approved
  mocks after each chunk, as it does for web pages (`checks.pictures`, **Pictures command** in Settings).
- `larkcode change "..."` has a small change written in one chunk, with no design first, as the app's chat does.
- `larkcode fix --problem "..."` has a problem in the current chunk fixed, as asking in the app's chat does.
- Models that can use tools write each chunk step by step: they read the code they need, make their changes on a copy,
  and build and test them until they pass. Models that can't still write the chunk in one answer.
- A logic review of each chunk: the planner's model looks for bugs and missed requirements before you see it, and the
  chunker fixes what it finds.
- Thinking effort for each role, in Settings and as `models.<role>.effort`.
- A system notification when a chunk, a quiz or manual tests are ready while the app is in the background. Click it to go
  to the project.

### Security

- A deny or ask rule on a folder that is a link now covers what it leads to, and a project opened through a link is saved
  in a checkpoint before the chat changes it.
- Pages opened for the design review, and the mocks LarkCode checks before you see them, can only load files of their
  project, and never its env files. A mock can no longer run scripts by hiding LarkCode's rules in a comment.
- Commands the chat runs no longer show the model the values in your env files, or follow a link out of the project
  without asking. Links out of the project are left out of what the models read.
- "Always allow" saves exactly the command for programs that can do anything (`node`, `python`, `find`), and never offers
  itself for more commands that delete (`sudo rm`, `find -delete`, `git restore`, `git push --force`). A wider rule such as
  `Bash(git:*)` no longer covers those.

### Changed

- Typing in the chat box stays quick in a long chat: only the turns that changed are drawn again.
- Long files open in the Code tab without freezing the window; their colours are filled in while you read.
- When you approve a chunk while the next one is still being written in the background, the chat shows the thinking,
  notes and steps of that chunk so far and goes on live, instead of one "Finishing the chunk" line.
- A chunk that passes its build and tests is held back by its reviews for 3 minutes at most, or 5 when the logic review
  found bugs. What is still open then is listed in the chat for you to judge.
- Problems with a page LarkCode made up to see a chunk's screens are no longer sent back as problems with the chunk.
- A test a model tries out that runs into the time limit is reported as such, not as a failure.
- Commands the chat runs may take up to 15 minutes, so installs and builds finish, and the chat shows their progress.
- A small change is named after the first sentence of your request, and long names are cut between words.
- A finished task's request, designs and plan are kept in the state folder (`past-tasks/`) when a new task starts.
- A large chunk is explained in several requests at once, so its explanation is ready sooner.
- When a model's server fails in the middle of an answer, LarkCode asks once more, and otherwise says what the server said.
- The design review and the writer check that what you have to find, press or avoid can be seen.
- The HLD keeps your answers and feedback word for word, and the LLD is checked against them.
- Chunks are written, tested and reviewed with input that goes on or repeats in mind, such as a key held down.
- What you had fixed in one chunk is remembered when later chunks are written.
- After a small change done in one chunk, LarkCode compares the screen before and after it, as it does after a fix.
- When your ChatGPT plan runs out, LarkCode says when the limit resets, if OpenAI tells it.
- A chunk stopped by a usage limit or an outage goes on from what it had finished, tests included, instead of being
  written again. `larkcode next` does the same after Ctrl-C.
- When a review's fixes can't be finished, LarkCode lists what is still open. `larkcode` prints that on stderr when
  its output goes to a file.
- A step no longer fails, or hides its real error, because a tool it had just stopped was still writing in the temporary
  folder where checks run.
- The design review of an app with its own window no longer runs out of time because the app draws its screens slowly:
  LarkCode draws the screens as they were before the chunk while the chunk is being written, and asks for few, quick
  pictures. It looks at each screen before its variants, and says so, in piped output too, when it couldn't look.
- `larkcode fix` keeps the fix, instead of stopping with an unexpected error, when comparing the screen before and after
  it takes too long.
- On OpenAI models and a ChatGPT plan, the design documents a project's prompts start with are read from the prompt cache
  by the next chunk, its reviews and the parts of an explanation, where each used to send them in full.
- Chunks are planned at about 100 to 200 lines of code by default instead of 30 to 70, and the LLD's line estimates are
  meant to be what a chunk will really come to. Projects already set up keep their own chunk size (Settings).
- The planner sizes the HLD to the request's own words, so a simple app gets a simple design.
- When a review changes a chunk, its explanation is corrected instead of written again.
- Files a chunk writes are formatted before they are checked: Rust and Go with `rustfmt` and `gofmt`, others with the
  formatter the project has set up (Prettier, Biome, Ruff or Black).
- Models can run one test file at a time in Java, Kotlin, C#, PHP, Swift, Elixir, Dart, Deno and Bun projects too.
- The checks a chunk names are run whatever the language: Makefile, justfile and Composer tasks, and tools such as
  `cargo clippy` or `go vet`.
- A new project's first lockfile is added to the chunk that adds its first packages.
- LarkCode doesn't ask which screens to support for a program that opens its own window on a computer.
- In Rust projects, single test files and throwaway tests run with Cargo, compiler errors and panics are named when a
  check fails, and packages aren't compiled again for every check.
- Models with a large context window get more of the project, longer look-ups and more of the conversation.
- Only models that tend to overthink are told to think quickly.
- Saving Settings keeps a model's `thinking` and `thinkingBudget`, which the dialog doesn't show.
- Models change a file with small edits instead of writing all of it again, so a chunk in a long file is quicker and
  cheaper and can't lose code it didn't mean to touch. When an edit doesn't match the file, LarkCode asks for that file
  in full.
- The project's tests run after every chunk, not only one that changes a test, so a chunk that breaks an earlier feature
  goes back to be fixed before you see it. Tests that already failed aren't held against it.
- A chunk's own files are sent to the model once, not twice.
- Models get only the project files a request needs, instead of as much of the project as fits: the files it names or
  the chunk changes, the ones that match its words, and what those load. They look up anything else. The "whole project
  doesn't fit" message is gone.
- Long lines of code wrap to fit wherever code shows (Changes, Code, Review, the chat), so nothing scrolls sideways. The
  breaks are only on screen: files and copied code are unchanged.
- The chat reads LarkCode's folder for the project, and copies files from it into the project, without asking. Only
  changing or deleting something in that folder asks.
- LarkCode's files for a project (settings, spec, plan, chat, log) are kept outside it, one folder per project in
  LarkCode's config folder, instead of in `.harness/` in the project. Existing projects are moved the first time they
  are opened, and their `.harness/` folder is removed. `larkcode status` prints where the files are.
- Renamed from Stepwise to LarkCode throughout: the command is `larkcode`, the packages are `@larkcode/*`, the Claude
  Code commands are `/lc-*`, and LarkCode's git refs live under `refs/larkcode/`. Projects started before the rename
  move their refs over the first time any command runs, and rerunning the installer (or the app's Install Command
  Line Tool…) replaces the old `stepwise` launcher.
- Approving a chunk while the next one is still being written keeps that work. LarkCode used to wait for it, throw it
  away and write the chunk again.
- DeepSeek models stop thinking at the limit LarkCode sets. They ignore the setting Qwen models follow, so one reply
  could think for minutes and come back cut off.

### Added

- Designs are followed exactly, whichever model writes the code. The HLD's mocks (now up to five, with hover, focus and
  other states in their CSS) go to the chunker as finished design code to carry over, never summarized. Each built web
  page is measured against its mock, and any difference in fonts, sizes, colours, spacing or corners goes back to be
  fixed, unless the page already looked that way before the chunk, as with a colour you changed by hand. Measuring calls
  no model, so it runs with the design review off too.
- Mocks of terminal interfaces: ASCII art and terminal layouts are designed character for character in the HLD, copied
  into the code, and checked by a test.
- A context meter beside the chat box shows how full the model's context window was with your last message; open it for
  each role's numbers. `larkcode usage` prints the same.
- Long work no longer outgrows a model's context window. When a conversation gets long, LarkCode summarizes the older
  messages instead of forgetting them (it used to send only the last 12). A design too long for the model is summarized
  for that request, large files are left for the model to look up, and a request that still doesn't fit says so.
- Better icons and illustrations. Every web task now follows a new built-in skill, `svg-illustration`: icons come from
  one icon library, logos and photos are never imitated, and a picture drawn in code is planned and built from simple
  shapes. The design review sends back drawings that don't read as their subject.
- Use your ChatGPT Plus or Pro plan. Sign in under API keys… (or with `larkcode chatgpt signin`) and pick the
  ChatGPT plan provider to run OpenAI's models on the plan Codex uses, without an API key.
- GitHub. Connect a personal access token (GitHub… in the app, or `larkcode keys set github`) and the chat reads
  your repositories for context: files, code search, issues and pull requests. Writing (a file committed to a branch,
  a pull request, an issue, a comment) is off until you allow it, and can ask before each write. `larkcode github`
  shows the connection and `larkcode github access off|ask|allow` sets writing. Permission rules `GitHub(owner/repo)`
  and `GitHubWrite(owner/repo)` give finer control.
- Images and text files you attach to a chat message are kept with LarkCode's files for the project, under their own
  names. LarkCode can find and look at them again later ("use the logo I sent"), and copies one into the project when
  your code needs it.
- Skills in `.larkcode/skills/` in a project. That is where LarkCode puts a skill you ask it to make.
- `larkcode migrate [folder...]` moves projects from older versions to the new place for LarkCode's files.
- Attach folders and GitHub repositories to the chat for context, from the chat box's attach button (or
  `larkcode permissions add-dir` and `add-repo`). Each message tells the model what is attached, and the chat reads
  them without asking.
- The models follow your project's AGENTS.md and CLAUDE.md. LarkCode reads them (and `CLAUDE.local.md`,
  `.claude/CLAUDE.md`, `.claude/rules/`, nested ones in subfolders, `@path` imports, and your own
  `~/.claude/CLAUDE.md`) and gives them to the models that design, write and review code. It also finds Agent Skills
  (`SKILL.md` folders in `.claude/skills`, `.agents/skills` and the same folders in your home): the HLD picks the
  skills that fit the task and lists them, and the models that write it follow them in full. `larkcode skills`
  shows what the models are given.
- Built-in skills: `test-driven-development` and `systematic-debugging` (adapted from obra/superpowers, MIT) and
  `frontend-design` (adapted from anthropics/skills, Apache-2.0), plus `security-and-hardening`,
  `api-and-interface-design`, `code-simplification`, `documentation-and-adrs` and `frontend-ui-engineering` (adapted
  from addyosmani/agent-skills, MIT). Your own skill of the same name replaces one, and Settings (or
  `larkcode config set skills.builtin off`) turns them off.
- Better-looking interfaces. Any task with a user interface (a website, a web, desktop or mobile app) now always
  follows the design skills, whether or not the planner picked them: the new `ui-design-fundamentals` (a summary of
  WCAG 2.2, Nielsen Norman Group, Material Design, Apple's Human Interface Guidelines and Refactoring UI) and
  `frontend-design`, plus, for the web, the new `web-interface-guidelines` (adapted from Vercel's, MIT). The HLD gets
  a **Design direction** section (feel, type, palette with contrast, spacing, screen layouts, states) that every
  chunk follows, so the look is designed once and approved by you rather than improvised chunk by chunk.
- Each approved chunk is its own commit on your current branch, titled after the chunk (with a `LarkCode-Chunk:`
  trailer), holding the chunk's files and any edits you made to the project since the last approval, but never
  `.harness/` or anything else you have uncommitted or staged. The app's new History tab and `larkcode history` list
  them with their files, and the Revert buttons or `larkcode revert <commit> [file...]` undo a whole chunk or single
  files with a new commit, keeping later changes to the same files where they don't overlap.
- Faster planning and chunking with thinking models. A chunk whose build or tests fail the same way they already
  failed before it is kept instead of being rewritten up to three more times; a fix round is told the failing test
  names and compiler errors from the whole output, not just the end of a monorepo's summary; a just-in-time chunk
  gets 3 attempts instead of 4; small outline mistakes (numbering, dependencies, file lists, `add`/`change`) are
  fixed by LarkCode instead of costing a new outline; Qwen's default thinking budget is 8,192 tokens (per role
  `thinkingBudget`), and every role is asked to decide once instead of second-guessing. `log.jsonl` records every
  model call and check command with its duration.
- Several projects at once in the desktop app. Open Project… in a window that already has a project opens the new
  one in its own window, so a step running in the first keeps going; opening a project that is already open brings
  its window to the front, and File > Open Project in This Window… switches the current window's project instead. The projects open when you quit reopen, one window each, at the next launch, and launching
  the app again while it runs opens a new window instead of a second app.
- The spec is now the **High Level Design (HLD)** and the plan the **Low Level Design (LLD)**, in the app, the CLI
  (`larkcode hld` and `larkcode lld`; `spec` and `plan` still work) and the docs. The HLD has a description,
  background, suggested tech stack, user and functional requirements, an architecture diagram and risks, and names no
  code or files. The LLD (`.harness/lld.md`, shown above the chunks in the LLD panel) has the file structure,
  architecture and UML flow diagrams, data schemas and how each part works, with short excerpts or pseudocode but no
  whole functions; each chunk is written from it.
- Just-in-time chunks, now the default: the plan is outlined in one model call with no code and no builds, listing
  every function, type, constant, config value, dependency and test each chunk adds and which code uses each type or
  constant, and each chunk's code is written against the real project when you reach it. A chunk is built (and
  tested when it changes a test) before it is shown, and retried on its own when it fails, so a chunk that doesn't
  build is never presented. Types and constants a chunk adds but doesn't use are sent back, as is a plan that delivers
  them early or marks program code as boilerplate. The desktop app writes the next chunk in the background while you
  review the current one. The hidden answer key is still available with `"chunking": "answer-key"` in
  `.harness/config.json`.
- Move freely between phases: ask in the chat (or use the decision card's Start fresh… menu, the Plan panel's
  "Continue from here", `larkcode restart plan|spec|fresh` and `larkcode back --to <chunk>`) to start over from the
  plan, the spec or a new request, or to continue from an earlier chunk, from any phase. Everything is saved in a
  `before-restart` checkpoint first. The chat can also approve, reject or go back when asked, never claims to have
  done what it didn't, and answers questions during a spec or plan review instead of treating them as feedback.
  Starting over forgets the old task: the models never see the conversation from before the restart, a plan asked
  for anew is written from scratch rather than revised, and a build request after a restart always starts new work.
- Chunks are divided the way a programmer writes code by hand: forwards by functionality, a big file set up with stubs
  and then filled in one group of functions at a time, constants, config and build commands added when first needed,
  and every interface delivered with an implementation. Unit tests ship in the same chunk as the function they test
  and don't count against the line budget, and each chunk is smoke-tested (the build, plus the tests when the chunk
  changes a test). Models write doc comments in the language's standard format, no needless comments, no duplication,
  and the better approach in the first place rather than a "watch out" suggestion.
- The Changes panel marks unit tests and links each one to the code it checks, and back. File tabs in the Changes and
  Code panels are tinted by kind: yellow for code, blue for tests, green for config, build files and assets.
- Writing guidelines for every model: specs, plans, explanations, margin notes, chat and Explain mode answers,
  quizzes, reviews and manual tests follow principles distilled from the MIT Mayfield Handbook of Technical &
  Scientific Writing (purpose and reader first; accurate, clear, concise, coherent and appropriate prose).
- Design diagrams in the spec: a full spec's Design section has an architecture diagram and a UML sequence, activity
  or state diagram for each user flow, as numbered Mermaid figures with captions. The planner is asked once more when
  it leaves them out. The desktop app draws fenced `mermaid` code blocks wherever it shows Markdown, in light and dark,
  and shows the source with the reason when a diagram can't be drawn.
- Every quiz question is now multiple choice, written with its answer and a reason for each choice, so answers are
  graded instantly on your machine with no model call. Code questions (what it prints, which line has the bug, what
  would break) show a snippet with the choices, and the choices are shuffled so the answer isn't always A. A wrong
  answer's feedback says why the choice you picked is wrong. Quizzes left open from earlier versions are replaced
  with a new one.
- Suggested answers to the planner's questions: each clarifying question comes with up to four answers to pick from,
  shown as numbered options in the app (with `Other (type your own)` and `Let the planner decide`) and as a numbered
  list on the command line, where typing a number picks that answer.
- Margin notes and a Code panel: approved chunks' explanations are kept on the code they explain and shown beside it in
  the new Code panel (every project file, syntax highlighted), until that code is changed or deleted. Explain mode
  (the third chat mode, `larkcode chat-mode explain`, `/lc-explain`) only explains the spec, plan and code, adds its
  notes to the Code panel, and is strictly read-only: LarkCode refuses to write project files or move the session, and
  the Claude Code hook denies edits and shell commands, until you switch back.
- A chat panel in the desktop app, in place of the request form: ask a question or describe a change. In Code mode
  LarkCode answers questions, does small changes as one to three chunks through the usual review (no spec or plan
  stops), and offers a full plan for bigger work; Plan mode (the menu beside the chat box, or Shift+Tab) always starts
  with a reviewed spec. Each turn shows the reply, with the model's reasoning and LarkCode's steps collapsed; button
  presses and errors appear in the chat too, and the conversation is kept in `.harness/chat.json`. After the last
  chunk, the next request starts a new task in the same session. The app also has a new, calmer look.
- Easier install and first run: `node scripts/install.mjs` builds LarkCode, puts `larkcode` on your PATH and adds the
  Claude Code plugin; the desktop app carries the CLI (Install Command Line Tool…); `larkcode init` and the app's setup
  screen pick the models; `larkcode keys` saves API keys once for every project; `larkcode models` switches models;
  `larkcode doctor` checks the whole setup.
- A Settings dialog in the desktop app (header, menu, ⌘/Ctrl + ,) for the mode preset, explanation depth, quiz and
  manual test modes, the quiz pass mark, chunk size, the model for each role (with provider defaults, one model for
  every role, and a test of the saved models) and the check commands, checked before it writes `.harness/config.json`.
- `larkcode config` shows and changes the same settings from the command line (`config set <key> <value>`,
  `config unset <key>`), so the CLI and the app can configure everything the other can.
- The session loop: a spec you approve, a hidden answer key that must build and pass the tests, and a plan of small
  chunks in which the project builds after every one.
- Chunk delivery with annotations, explanations, why-notes and what's next; approve, reject (with alternatives that
  never repeat), and back.
- Reconciliation of your edits: completions, bug flags you accept or reject, conventions, skipped chunks, questions,
  and a minimal re-plan with a plan diff when you change direction.
- Quiz mode: multiple-choice questions on the chunk (what it prints, spot the bug, what a line does, what would break); optional or gated,
  with "explain it another way".
- Manual tests: after a chunk (and its quiz), the explainer suggests checks to try by hand, which you tick off before
  approving; off, optional or gated, in the CLI (`larkcode verify`), the app's Manual tests panel and `/lc-verify`.
- The `larkcode` command line tool.
- The desktop app for macOS, Windows and Linux: dockable panels, hover annotations, layout presets (Learner, Pro,
  Minimal) saved to the project and shareable as files, API keys saved in the OS keychain, and auto-update from GitHub
  Releases.
- A Claude Code plugin with slash commands and a hook that keeps Claude's edits inside the current chunk.
- Model providers: Anthropic, OpenAI, Google Gemini, Ollama and any OpenAI-compatible server, with a model per role.
- A documentation site.
