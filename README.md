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

**Status:** milestone M2. `stepwise init` creates a validated `.harness/` folder and an initial git checkpoint (under `refs/stepwise/`, leaving your branch and staging area alone). Models are configured per role in `.harness/config.json` (Anthropic, OpenAI, or any OpenAI-compatible server such as Ollama), and `stepwise check-models` confirms each one returns schema-valid output. From a one-sentence request, LarkCode writes a spec for you to approve, a hidden reference implementation (the answer key) that must pass your build and tests, and a chunk plan in which the project builds after every chunk. Chunk-by-chunk delivery comes next. See [the plan](docs/PLAN.md).

### From a request to a plan

```bash
stepwise init
stepwise spec "a CLI that counts the words in a file"   # answers a few questions, writes .harness/spec.md
stepwise approve                                         # after reading (and editing) the spec
stepwise plan                                            # hidden answer key + build-checked chunk plan
stepwise approve                                         # or: stepwise plan --feedback "fewer, larger chunks"
stepwise status                                          # where you are and what to do next
```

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
