# LarkCode

The opposite of vibe coding. An AI coding harness that designs the whole solution
privately, then delivers it to you about 50 lines at a time, each chunk with:

- an annotated diff (hover over any block to see what it does)
- a full explanation and the reasoning behind each choice
- what's coming next
- an optional quiz you have to pass before moving on

Edit any chunk and the harness reconciles your changes. It fills in what's
missing, flags mistakes, and adapts the plan as little as possible.

The repository and packages use the codename **Stepwise** (`@stepwise/*`, the `stepwise` command).

Open source, bring your own model, and usable either as a desktop app (macOS, Windows, Linux) or via
a `.harness/` folder from your existing agent tools.

**Status:** milestone M5. `stepwise init` creates a validated `.harness/` folder and an initial git checkpoint (under `refs/stepwise/`, leaving your branch and staging area alone). Models are configured per role in `.harness/config.json` (Anthropic, OpenAI, or any OpenAI-compatible server such as Ollama), and `stepwise check-models` confirms each one returns schema-valid output. From a one-sentence request, LarkCode writes a spec for you to approve, a hidden reference implementation (the answer key) that must pass your build and tests, and a chunk plan in which the project builds after every chunk. Then it writes the code into your project one chunk at a time, each explained and annotated, and checkpoints every chunk you approve. When you edit a chunk, approving it first reviews your edits: style preferences become conventions later chunks follow, likely bugs are flagged with a fix you can accept or reject (never applied silently), unfinished changes get an offered completion, and chunks you have already written are skipped. Reject a chunk and LarkCode writes a different approach that never repeats one you turned down; when you change direction, it re-plans only the chunks that depend on the change and shows you the plan diff to approve. The desktop app comes next. See [the plan](docs/PLAN.md).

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

### Configuring models

API keys are read from environment variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or a variable you name with
`apiKeyEnv`); they are never written to `.harness/`. Add models under `models` in `.harness/config.json`:

```json
"models": {
  "planner": { "provider": "anthropic", "model": "claude-sonnet-4-5" },
  "chunker": { "provider": "openai", "model": "gpt-4.1" },
  "explainer": { "provider": "openai-compatible", "model": "llama3.1", "baseUrl": "http://localhost:11434/v1" }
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
corepack enable
pnpm install
pnpm build && pnpm test
```

| Package                                     | Purpose (planned)                                                       |
| ------------------------------------------- | ----------------------------------------------------------------------- |
| [`@stepwise/schema`](packages/schema)       | Schemas for every `.harness/` file and the RPC protocol                 |
| [`@stepwise/providers`](packages/providers) | `ModelProvider` interface, model adapters, structured output with retry |
| [`@stepwise/core`](packages/core)           | Headless engine: state machine, `.harness/` store, git, model roles     |
| [`@stepwise/cli`](packages/cli)             | The `stepwise` command                                                  |

## License

[Apache-2.0](LICENSE)
