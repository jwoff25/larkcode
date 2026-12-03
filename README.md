# LarkCode

The opposite of vibe coding. An AI coding harness that designs the whole solution
privately, then delivers it to you about 50 lines at a time, each chunk with:

- an annotated diff (hover over any block to see what it does)
- a full explanation and the reasoning behind each choice
- what's coming next
- an optional quiz you have to pass before moving on
- optional manual tests to try by hand and check off before you approve it

Edit any chunk and the harness reconciles your changes. It fills in what's
missing, flags mistakes, and adapts the plan as little as possible.

The repository and packages use the codename **Stepwise** (`@stepwise/*`, the `stepwise` command).

Open source, bring your own model, and usable either as a desktop app (macOS, Windows, Linux) or via
a `.harness/` folder from your existing agent tools.

**Status:** v0.1.0, ready for its first public release (milestone M9). `stepwise init` creates a validated `.harness/` folder and an initial git checkpoint (under `refs/stepwise/`, leaving your branch and staging area alone). Models are configured per role in `.harness/config.json` (Anthropic, OpenAI, Google Gemini, Ollama, or any OpenAI-compatible server), and `stepwise check-models` confirms each one returns schema-valid output. From a one-sentence request, LarkCode writes a spec for you to approve, a hidden reference implementation (the answer key) that must pass your build and tests, and a chunk plan in which the project builds after every chunk. Then it writes the code into your project one chunk at a time, each explained and annotated, and checkpoints every chunk you approve. When you edit a chunk, approving it first reviews your edits: style preferences become conventions later chunks follow, likely bugs are flagged with a fix you can accept or reject (never applied silently), unfinished changes get an offered completion, and chunks you have already written are skipped. Reject a chunk and LarkCode writes a different approach that never repeats one you turned down; when you change direction, it re-plans only the chunks that depend on the change and shows you the plan diff to approve. The desktop app (installers for macOS, Windows and Linux, with auto-update) drives the same loop: annotated diffs with hover notes, the explanation, what comes next, the plan, the review of your edits and the spec, in dockable panels with Learner, Pro and Minimal layouts you can save to the project and share, and API keys saved in your system keychain. Quizzes check your understanding of each chunk (gated in learn mode), and optional manual tests (`stepwise verify`, or the Manual tests panel) have you try each chunk by hand and check it off before approving it. A Claude Code plugin runs the same session from Claude Code, with a hook that keeps Claude's edits inside the current chunk and its line budget. The [documentation site](site/content/index.md) (`pnpm docs`) covers installing and using it; [the plan](docs/PLAN.md) covers the design.

## Quick start

You need git and an API key for Anthropic, OpenAI or Google (or a local [Ollama](https://ollama.com) server).

**With the desktop app:** install it, open a project folder, pick a mode and a provider, and add your key under
**API keys…**. Choose **Install Command Line Tool…** in its menu to get the `stepwise` command too.

**From source** (Node 22+):

```bash
git clone https://github.com/jwoff25/larkcode.git && cd larkcode
node scripts/install.mjs          # builds, puts `stepwise` on your PATH, offers the Claude Code plugin
stepwise keys set anthropic       # paste your key once; every project (and the app) uses it
cd ~/my-project && stepwise init  # picks the models for you
stepwise doctor                   # if anything is missing, it says how to fix it
```

### From a request to working code

```bash
stepwise init
stepwise spec "a CLI that counts the words in a file"   # answers a few questions, writes .harness/spec.md
stepwise approve                                         # after reading (and editing) the spec
stepwise plan                                            # hidden answer key + build-checked chunk plan
stepwise approve                                         # or: stepwise plan --feedback "fewer, larger chunks"
                                                         # approving the plan writes and shows chunk 001
stepwise approve                                         # approve each chunk; the next one appears
stepwise review                                          # after editing a chunk: see what LarkCode made of your edits
stepwise review accept 1                                 # (or reject 1 / answer 1 style) then approve
stepwise reject --reason "too clever"                    # or ask for a different approach to the current chunk
stepwise replan                                          # after a change of direction: see the plan diff, then approve or reject
stepwise back                                            # or take the current chunk out and reopen the last one
stepwise next                                            # show the waiting chunk again
stepwise status                                          # where you are and what to do next
```

Each chunk is written into your files when it is shown, so you can run it, read it in your editor, and change it.
Approving takes a checkpoint (`refs/stepwise/checkpoints/chunk-NNN`) of the project as it is, your edits included; if
you changed the project, the next chunk is rewritten to fit your code instead of being copied from the plan.
`stepwise back` refuses to undo a chunk whose files you have changed unless you pass `--discard-edits`.

`stepwise spec --feedback "..."` revises the spec. The spec proposes the project's `setup`, `build` and `test`
commands, saved under `checks` in `.harness/config.json`; `stepwise plan` runs them in a temporary git worktree, never
in your working tree, and with credential-like environment variables (API keys, tokens) removed, since they run code a
model wrote. The answer key is stored as git commits under `refs/stepwise/answer-key/`, not as files you might read by
accident; `git show refs/stepwise/answer-key/final --stat` reveals it if you want to look.

### The desktop app

Install it from the project's GitHub Releases (macOS dmg, Windows installer, Linux AppImage or .deb); it updates itself
from there. To run it from source (after `node scripts/install.mjs`, or `corepack enable pnpm` and `pnpm install`):

```bash
pnpm desktop        # builds the packages, then starts the app with live reload of the UI
pnpm dist           # or build an unsigned installer for your OS into packages/desktop/release/
```

Open a project folder (or a recent one), set LarkCode up in it if needed, and use the buttons, the Session menu or its
shortcuts (Approve ⌘/Ctrl+Enter) in place of the commands above. Save your API keys under **API keys…**: they are
encrypted with the system keychain and used instead of the environment's. The **Layout** menu switches between the
Learner, Pro and Minimal layouts, saves your own arrangement to `.harness/config.json`, and exports or imports it as a
file. The CLI and the app share `.harness/`, so you can switch between them at any point.

### In Claude Code

The [Claude Code plugin](packages/plugin-claude-code) adds `/sw-spec`, `/sw-plan`, `/sw-approve`, `/sw-next`,
`/sw-quiz` and the other commands, and a hook that refuses Claude's edits to files outside the current chunk, over its
line budget, or before a chunk is open. Install steps and limits are in its README. For other agent tools,
`stepwise init --agent-notes` writes LarkCode's instructions into `AGENTS.md`.

### Configuring models

`stepwise init` (and the app's setup screen) puts every role on one provider's default model: Anthropic
`claude-sonnet-5-5`, OpenAI `gpt-5.5`, Google `gemini-3.5-flash` or Ollama `qwen3`. Switch later with
`stepwise models <provider> [--model <id>]` or the app's Settings. Every setting the app's Settings dialog edits can
also be shown and changed with `stepwise config` (such as `stepwise config set models.planner anthropic:claude-opus-5-5`).

API keys are read from environment variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`,
or a variable you name with `apiKeyEnv`), from keys saved with `stepwise keys set` (in your user config folder, readable
only by you), or, in the desktop app, from keys saved under API keys…; they are never written to `.harness/`. To mix
models, set them per role with `stepwise config set models.<role> <provider>:<model>`, in Settings, or under `models`
in `.harness/config.json`:

```json
"models": {
  "planner": { "provider": "anthropic", "model": "claude-sonnet-4-5" },
  "chunker": { "provider": "openai", "model": "gpt-4.1" },
  "reconciler": { "provider": "google", "model": "gemini-2.5-pro" },
  "explainer": { "provider": "ollama", "model": "qwen3" },
  "quizmaster": { "provider": "openai-compatible", "model": "llama3.1", "baseUrl": "http://localhost:1234/v1" }
}
```

Then run `stepwise check-models`, or check one model without editing the config:
`stepwise check-models --provider anthropic --model claude-sonnet-4-5`.

Each entry can also set `apiKeyEnv`, `baseUrl` (no credentials in it), `maxContext` and `maxOutputTokens`. Set
`maxOutputTokens` for Claude models newer than the bundled SDK knows about: without it their replies are capped at
4,096 tokens, and `check-models` prints a warning saying so.

## Development

Requires Node 22+ and git. pnpm is pinned via corepack:

```bash
corepack enable pnpm    # with sudo if it says permission denied
pnpm install
pnpm build && pnpm test
```

`corepack pnpm build` on its own isn't enough: Turborepo looks pnpm up on your PATH and stops with `Unable to find
package manager binary` if it isn't there. `node scripts/install.mjs` runs `corepack enable pnpm` for you.

| Package                                             | Purpose                                                                 |
| --------------------------------------------------- | ----------------------------------------------------------------------- |
| [`@stepwise/schema`](packages/schema)               | Schemas for every `.harness/` file                                      |
| [`@stepwise/providers`](packages/providers)         | `ModelProvider` interface, model adapters, structured output with retry |
| [`@stepwise/core`](packages/core)                   | Headless engine: state machine, `.harness/` store, git, model roles     |
| [`@stepwise/cli`](packages/cli)                     | The `stepwise` command                                                  |
| [`@stepwise/rpc`](packages/rpc)                     | JSON-RPC 2.0 protocol between clients and the session                   |
| [`@stepwise/ui`](packages/ui)                       | React UI: project picker, dockable panels, hover annotations            |
| [`@stepwise/desktop`](packages/desktop)             | Electron shell: main process, preload bridge, menus, packaging, updates |
| [`plugin-claude-code`](packages/plugin-claude-code) | Claude Code plugin: slash commands and the chunk budget hook            |
| [`site`](site)                                      | The documentation site (VitePress)                                      |
| [`scripts`](scripts)                                | The one-command installer (`node scripts/install.mjs`)                  |

See [CONTRIBUTING.md](CONTRIBUTING.md) to get involved, [SECURITY.md](SECURITY.md) to report a vulnerability, and
[docs/RELEASING.md](docs/RELEASING.md) for how releases are made.

## License

[Apache-2.0](LICENSE)
