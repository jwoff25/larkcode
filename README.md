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

**Status:** milestone M0. `stepwise init` creates a validated `.harness/` folder and an initial git checkpoint (under `refs/stepwise/`, leaving your branch and staging area alone). Nothing talks to a model yet. See [the plan](docs/PLAN.md).

## Development

Requires Node 22+ and git. pnpm is pinned via corepack:

```bash
corepack enable
pnpm install
pnpm build && pnpm test
```

| Package                               | Purpose (planned)                                       |
| ------------------------------------- | ------------------------------------------------------- |
| [`@stepwise/schema`](packages/schema) | Schemas for every `.harness/` file and the RPC protocol |
| [`@stepwise/core`](packages/core)     | Headless engine: state machine, `.harness/` store, git  |
| [`@stepwise/cli`](packages/cli)       | The `stepwise` command                                  |

## License

[Apache-2.0](LICENSE)
