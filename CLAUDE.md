# CLAUDE.md

Instructions for coding agents (Claude Code and others) working in this repo. `AGENTS.md` points here.

## Read first

1. **[docs/BEST_PRACTICES.md](docs/BEST_PRACTICES.md)**: the coding rules for this repo. Follow them for every change
   and run through its review checklist before you commit or open a PR.
2. [docs/PLAN.md](docs/PLAN.md): what Stepwise is, the architecture, the `.harness/` data model and the milestones.

## Project in one paragraph

LarkCode (product name; the repo, packages and CLI keep the codename Stepwise) is a TypeScript monorepo for an AI coding harness that plans a full solution privately, then
delivers it ~50 lines at a time with explanations. Packages: `@stepwise/schema` (zod schemas for every `.harness/`
file), `@stepwise/providers` (the `ModelProvider` interface, Anthropic, OpenAI, Google, Ollama and OpenAI-compatible
adapters over the Vercel AI SDK, and `generateObject`, which validates model output with zod and retries with feedback),
`@stepwise/core` (headless engine: state machine, `.harness/` store, git checkpoints, role prompts via `runRole`,
the spec / answer-key / plan phases and the check commands they run in a temporary worktree, chunk delivery:
`nextChunk`, chunk approval and `back`, reconciliation of the user's edits: `reviewEdits`, `stepwise review`,
rejection with alternatives and the minimal re-plan: `reject`, `replan`, quiz mode: `startQuiz`, `submitQuiz`,
`skipQuiz`, `reexplainChunk`, manual tests: `startManualTests`, `checkManualTests`, `skipManualTests`, and
`checkWrite`, the guard that keeps an agent's edits to the current chunk and its line budget),
`@stepwise/cli` (the `stepwise` command), `@stepwise/rpc` (the JSON-RPC 2.0 contract, server and client clients use to
drive a session; no Node imports), `@stepwise/ui` (the React UI: project picker, dockview panels, hover annotations; no
Electron imports) and `@stepwise/desktop` (the Electron shell: the session service and window wiring in the main
process, the sandboxed preload bridge, menus, API keys in the OS keychain, packaging with electron-builder and
auto-update) and `packages/plugin-claude-code` (the Claude Code plugin: slash commands
and hooks that call `stepwise hook`; static files plus a test), `site/` (the VitePress documentation site) and `scripts/` (the one-command installer, `node scripts/install.mjs`, plain
JavaScript because it runs before anything is built). Tests fake models with `@stepwise/providers/testing`; never call a real API.

## Commands

Node 22+ (`.nvmrc`), pnpm via corepack.

```bash
corepack enable pnpm && pnpm install   # turbo needs pnpm on PATH
pnpm lint        # biome check
pnpm format      # biome check --write
pnpm build       # turbo: tsc per package
pnpm typecheck
pnpm test        # vitest per package
pnpm desktop     # build the packages, then run the desktop app in dev mode
pnpm dist        # build an unsigned desktop installer for this OS
pnpm docs        # serve the documentation site
```

All four of lint, build, typecheck and test must pass before a commit. CI runs them on Linux, macOS and Windows.

## Non-negotiables

- Core is headless and transport-agnostic; clients talk to it through the typed Session API / RPC.
- `.harness/` is the single on-disk source of truth; every read and write goes through a zod schema.
- The model never writes to the project directly; core validates budget, paths and build first.
- Every model role has a zod output schema, validated with retry.
- API keys are never stored in `.harness/`, logs or fixtures.
- The UI package has no Electron imports.
- Every behaviour change ships with tests; user-visible changes also update the manual test plan
  ([docs/MANUAL_TEST_PLAN.md](docs/MANUAL_TEST_PLAN.md)).
