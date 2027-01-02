<p align="center"><img src="docs/brand/larkcode-bird.png" alt="Larkun, the LarkCode bird" width="160"></p>

# LarkCode

The opposite of vibe coding. An AI coding harness that designs the whole solution
privately, then delivers it to you in small chunks, each with:

- an annotated diff (hover over any block to see what it does)
- a full explanation and the reasoning behind each choice
- what's coming next
- an optional quiz you have to pass before moving on
- optional manual tests to try by hand and check off before you approve it

Edit any chunk and the harness reconciles your changes. It fills in what's
missing, flags mistakes, and adapts the plan as little as possible.

The packages are published under `@larkcode/*`, and the command is `larkcode`.

Open source, bring your own model, and usable either as a desktop app (macOS, Windows, Linux) or from
your existing agent tools.

**Status:** v0.2.0 (milestone M9 is done). `larkcode init` creates a validated state folder outside your project and an initial git checkpoint (under `refs/larkcode/`, leaving your branch and staging area alone). Models are configured per role in `config.json` (Anthropic, OpenAI, Google Gemini, DeepSeek, Qwen, Kimi, GLM, MiniMax, Ollama, or any OpenAI-compatible server), and `larkcode check-models` confirms each one returns schema-valid output. From a one-sentence request, LarkCode writes a spec for you to approve, a hidden reference implementation (the answer key) that must pass your build and tests, and a chunk plan in which the project builds after every chunk. Then it writes the code into your project one chunk at a time, each explained and annotated, and checkpoints every chunk you approve. When you edit a chunk, approving it first reviews your edits: style preferences become conventions later chunks follow, likely bugs are flagged with a fix you can accept or reject (never applied silently), unfinished changes get an offered completion, and chunks you have already written are skipped. Reject a chunk and LarkCode writes a different approach that never repeats one you turned down; when you change direction, it re-plans only the chunks that depend on the change and shows you the plan diff to approve. The desktop app (installers for macOS, Windows and Linux, with auto-update) drives the same loop: annotated diffs with hover notes, the explanation, what comes next, the plan, the review of your edits and the spec, in dockable panels with Learner, Pro and Minimal layouts you can save to the project and share, and API keys saved in your system keychain. Quizzes check your understanding of each chunk (gated in learn mode), and optional manual tests (`larkcode verify`, or the Manual tests panel) have you try each chunk by hand and check it off before approving it. A Claude Code plugin runs the same session from Claude Code, with a hook that keeps Claude's edits inside the current chunk and its line budget. The [documentation site](site/content/index.md) (`pnpm docs`) covers installing and using it; [the plan](docs/PLAN.md) covers the design.

## Quick start

You need git and an API key for Anthropic, OpenAI, Google, DeepSeek, Qwen, Kimi, GLM or MiniMax, a ChatGPT Plus or Pro
plan, or a local [Ollama](https://ollama.com) server.

**With the desktop app:** install it, open a project folder, pick a mode and a provider, and add your key under
**API keys…**. Choose **Install Command Line Tool…** in its menu to get the `larkcode` command too.

**From source** (Node 22+):

```bash
git clone https://github.com/jwoff25/larkcode.git && cd larkcode
node scripts/install.mjs          # builds, puts `larkcode` on your PATH, offers the Claude Code plugin
larkcode keys set anthropic       # paste your key once; every project (and the app) uses it
cd ~/my-project && larkcode init  # picks the models for you
larkcode doctor                   # if anything is missing, it says how to fix it
```

### From a request to working code

```bash
larkcode init
larkcode spec "a CLI that counts the words in a file"   # answers a few questions, writes the design to spec.md
larkcode approve                                         # after reading (and editing) the spec
larkcode plan                                            # hidden answer key + build-checked chunk plan
larkcode approve                                         # or: larkcode plan --feedback "fewer, larger chunks"
                                                         # approving the plan writes and shows chunk 001
larkcode approve                                         # approve each chunk; the next one appears
larkcode review                                          # after editing a chunk: see what LarkCode made of your edits
larkcode review accept 1                                 # (or reject 1 / answer 1 style) then approve
larkcode change "make the title bigger"                  # a small change in one chunk, with no design first
larkcode fix --problem "it crashes on an empty list"     # have a problem in the current chunk fixed
larkcode reject --reason "too clever"                    # or ask for a different approach to the current chunk
larkcode replan                                          # after a change of direction: see the plan diff, then approve or reject
larkcode back                                            # or take the current chunk out and reopen the last one
larkcode history                                         # every approved chunk is a commit on your branch
larkcode usage                                           # tokens each role has used, and how full its context is
larkcode skills                                          # the AGENTS.md / CLAUDE.md files and skills the models follow
larkcode revert 1a2b3c4 src/parser.ts                    # undo a chunk's commit, or only some of its files
larkcode next                                            # show the waiting chunk again
larkcode status                                          # where you are and what to do next
```

Each chunk is written into your files when it is shown, so you can run it, read it in your editor, and change it.
Approving takes a checkpoint (`refs/larkcode/checkpoints/chunk-NNN`) of the project as it is, your edits included; if
you changed the project, the next chunk is rewritten to fit your code instead of being copied from the plan.
`larkcode back` refuses to undo a chunk whose files you have changed unless you pass `--discard-edits`.
Each approved chunk also becomes its own commit on your current branch, titled after the chunk, so `git log` reads
as the plan. `larkcode revert <commit> [file...]` (or the History tab in the app) undoes a chunk, or only some of its
files, with a new commit; history is never rewritten.

`larkcode spec --feedback "..."` revises the spec. The spec proposes the project's `setup`, `build` and `test`
commands, saved under `checks` in `config.json`; `larkcode plan` runs them in a temporary git worktree, never
in your working tree, and with credential-like environment variables (API keys, tokens) removed, since they run code a
model wrote. The answer key is stored as git commits under `refs/larkcode/answer-key/`, not as files you might read by
accident; `git show refs/larkcode/answer-key/final --stat` reveals it if you want to look.

### The desktop app

Install it from the [latest release](https://github.com/jwoff25/larkcode/releases/latest) (macOS dmg, Windows installer,
Linux AppImage or .deb); it updates itself from there, on macOS only once releases are signed. To run it from source (after `node scripts/install.mjs`, or `corepack enable pnpm` and `pnpm install`):

```bash
pnpm desktop        # builds the packages, then starts the app with live reload of the UI
pnpm dist           # or build an unsigned installer for your OS into packages/desktop/release/
```

Open a project folder (or a recent one), set LarkCode up in it if needed, and use the buttons, the Session menu or its
shortcuts (Approve ⌘/Ctrl+Enter) in place of the commands above. Save your API keys under **API keys…**: they are
encrypted with the system keychain and used instead of the environment's. The **Layout** menu switches between the
Learner, Pro and Minimal layouts, saves your own arrangement to `config.json`, and exports or imports it as a
file. The CLI and the app share the state folder, so you can switch between them at any point.

### In Claude Code

The [Claude Code plugin](packages/plugin-claude-code) adds `/lc-spec`, `/lc-plan`, `/lc-approve`, `/lc-next`,
`/lc-quiz` and the other commands, and a hook that refuses Claude's edits to files outside the current chunk, over its
line budget, or before a chunk is open. Install steps and limits are in its README. For other agent tools,
`larkcode init --agent-notes` writes LarkCode's instructions into `AGENTS.md`.

### Configuring models

`larkcode init` (and the app's setup screen) puts every role on one provider's default model: Anthropic
`claude-sonnet-5-5`, OpenAI `gpt-5.5`, a ChatGPT plan `gpt-6.2-sol`, Google `gemini-3.5-flash`, DeepSeek `deepseek-v4-pro`, Qwen `qwen3.8-max`, Kimi
`kimi-k3.1-pro`, GLM `glm-5.4`, MiniMax `MiniMax-M3` or Ollama `qwen3`. Switch later with
`larkcode models <provider> [--model <id>]` or the app's Settings. For an account on the mainland-China platform of
Qwen, Kimi, GLM or MiniMax, add `--region china`; for Alibaba's Token Plan subscription, use the
`alibaba-token-plan` provider (see [Models and providers](site/content/guide/models.md)). Every setting the app's Settings dialog edits can
also be shown and changed with `larkcode config` (such as `larkcode config set models.planner anthropic:claude-opus-5-5`).

API keys are read from environment variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`,
or a variable you name with `apiKeyEnv`), from keys saved with `larkcode keys set` (in your user config folder, readable
only by you), or, in the desktop app, from keys saved under API keys…; they are never written to the state folder. To use
your ChatGPT Plus or Pro plan instead of a key, run `larkcode chatgpt signin`, then `larkcode models chatgpt`. To mix
models, set them per role with `larkcode config set models.<role> <provider>:<model>`, in Settings, or under `models`
in `config.json`:

```json
"models": {
  "planner": { "provider": "anthropic", "model": "claude-sonnet-4-5" },
  "chunker": { "provider": "openai", "model": "gpt-4.1" },
  "reconciler": { "provider": "google", "model": "gemini-2.5-pro" },
  "explainer": { "provider": "ollama", "model": "qwen3" },
  "quizmaster": { "provider": "openai-compatible", "model": "llama3.1", "baseUrl": "http://localhost:1234/v1" }
}
```

Then run `larkcode check-models`, or check one model without editing the config:
`larkcode check-models --provider anthropic --model claude-sonnet-4-5`.

Each entry can also set `apiKeyEnv`, `baseUrl` (no credentials in it), `maxContext`, `maxOutputTokens` and `effort` (how
hard the model thinks: `low`, `medium`, `high` or `max`). Set
`maxOutputTokens` for Claude models newer than the bundled SDK knows about: without it their replies are capped at
4,096 tokens, and `check-models` prints a warning saying so. Qwen and Token Plan entries also take `thinkingBudget`
(default 8,192 tokens of thinking per reply). DeepSeek, Qwen and Token Plan entries take `thinking: false|true`;
the explainer and quizmaster think only when their entry says `thinking: true`. `larkcode usage` (or **Token use** in
Settings) shows the tokens each role has used, including how much the provider's prompt cache served.

## Development

Requires Node 22+ and git. pnpm is pinned via corepack:

```bash
corepack enable pnpm    # with sudo if it says permission denied
pnpm install
pnpm build && pnpm test
```

`corepack pnpm build` on its own isn't enough: Turborepo looks pnpm up on your PATH and stops with `Unable to find
package manager binary` if it isn't there. `node scripts/install.mjs` runs `corepack enable pnpm` for you.

| Package                                             | Purpose                                                                    |
| --------------------------------------------------- | -------------------------------------------------------------------------- |
| [`@larkcode/i18n`](packages/i18n)                   | The languages LarkCode speaks, and its text in Japanese                    |
| [`@larkcode/schema`](packages/schema)               | Schemas for every state folder file                                        |
| [`@larkcode/providers`](packages/providers)         | `ModelProvider` interface, model adapters, structured output with retry    |
| [`@larkcode/core`](packages/core)                   | Headless engine: state machine, the state folder's store, git, model roles |
| [`@larkcode/cli`](packages/cli)                     | The `larkcode` command                                                     |
| [`@larkcode/rpc`](packages/rpc)                     | JSON-RPC 2.0 protocol between clients and the session                      |
| [`@larkcode/ui`](packages/ui)                       | React UI: project picker, dockable panels, hover annotations               |
| [`@larkcode/desktop`](packages/desktop)             | Electron shell: main process, preload bridge, menus, packaging, updates    |
| [`plugin-claude-code`](packages/plugin-claude-code) | Claude Code plugin: slash commands and the chunk budget hook               |
| [`site`](site)                                      | The documentation site (VitePress)                                         |
| [`scripts`](scripts)                                | The one-command installer (`node scripts/install.mjs`)                     |

See [CONTRIBUTING.md](CONTRIBUTING.md) to get involved, [SECURITY.md](SECURITY.md) to report a vulnerability, and
[docs/RELEASING.md](docs/RELEASING.md) for how releases are made.

## License

[Apache-2.0](LICENSE)
