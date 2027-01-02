# CLAUDE.md

Instructions for coding agents (Claude Code and others) working in this repo. `AGENTS.md` points here.

## Read first

1. **[docs/BEST_PRACTICES.md](docs/BEST_PRACTICES.md)**: the coding rules for this repo. Follow them for every change
   and run through its review checklist before you commit or open a PR.
2. [docs/PLAN.md](docs/PLAN.md): what LarkCode is, the architecture, the state folder data model and the milestones.

## Project in one paragraph

LarkCode is a TypeScript monorepo for an AI coding harness that plans a full solution privately, then delivers it in
small chunks with explanations. Packages: `@larkcode/i18n` (the languages LarkCode's own text is shown in: the `t`, `msg`
and `textOf` every package wraps its user-visible text with, and the Japanese catalogue in `src/ja/`; no Node or browser
imports), `@larkcode/schema` (zod schemas for every state folder file),
`@larkcode/providers` (the `ModelProvider` interface, Anthropic, OpenAI, Google, DeepSeek, Qwen, Kimi, GLM, MiniMax,
Ollama and OpenAI-compatible adapters over the Vercel AI SDK, and `generateObject`, which validates model output with
zod and retries with feedback), `@larkcode/core` (headless engine: state machine, the state folder's store, git
checkpoints, role prompts via `runRole`, the spec / answer-key / plan phases and the check commands they run in a
temporary worktree, chunk delivery: `nextChunk`, chunk approval and `back`, reconciliation of the user's edits:
`reviewEdits`, `larkcode review`, rejection with alternatives and the minimal re-plan: `reject`, `replan`, quiz mode:
`startQuiz`, `submitQuiz`, `skipQuiz`, `reexplainChunk`, manual tests: `startManualTests`, `checkManualTests`,
`skipManualTests`, recovery of a broken state folder: `checkHarness`, `recoverHarness` (repair, restore from a
checkpoint, or reset), and `ProjectExplorer`, which lets planning and chunking roles search, list and read project files
the snapshot left out, `checkWrite`, the guard that keeps an agent's edits to the current chunk and its line budget, and
`GitHubClient`, the chat's GitHub tool over the REST API with the user's personal access token: reads attached
repositories, writes only when the user's permissions allow, and `ChatGptAccount`, the user's ChatGPT sign-in, whose
plan runs the `chatgpt` provider's models), `@larkcode/cli` (the `larkcode` command), `@larkcode/rpc` (the JSON-RPC 2.0
contract, server and client clients use to drive a session; no Node imports), `@larkcode/ui` (the React UI: project
picker, dockview panels, hover annotations; no Electron imports) and `@larkcode/desktop` (the Electron shell: the
session service and window wiring in the main process, the sandboxed preload bridge, menus, API keys in the OS keychain,
the terminal panel's shell (node-pty), packaging with electron-builder and auto-update) and
`packages/plugin-claude-code` (the Claude Code plugin: slash commands and hooks that call `larkcode hook`; static files
plus a test), `site/` (the VitePress documentation site) and `scripts/` (the one-command installer,
`node scripts/install.mjs`, plain JavaScript because it runs before anything is built). Tests fake models with
`@larkcode/providers/testing`; never call a real API.

## Commands

Node 22+ (`.nvmrc`), pnpm via corepack.

```bash
corepack enable pnpm && pnpm install   # turbo needs pnpm on PATH
pnpm lint        # biome check
pnpm format      # biome check --write
pnpm build       # turbo: tsc per package
pnpm typecheck
pnpm test:changed   # only the tests your changes affect (--list to see which, --since <ref> for another base)
pnpm test        # every test, vitest per package; slow
pnpm desktop     # build the packages, then run the desktop app in dev mode
pnpm dist        # build an unsigned desktop installer for this OS
pnpm replay <project> --chunk <title>   # write a chunk again both ways, on copies (calls real models)
pnpm bench <project>   # write the tasks in bench/ with its models and score them with hidden tests (calls real models)
pnpm docs        # serve the documentation site
```

Before a commit, lint, build, typecheck and `pnpm test:changed` must pass. Don't run the full `pnpm test` for an
ordinary change: GitHub runs it on main every night (Linux), CI and releases run it on Linux, macOS and Windows, and a
change to something every package uses, such as a dependency, needs it. While you iterate, run single files (`pnpm exec vitest run src/quiz.test.ts` in the
package).

## Non-negotiables

- Core is headless and transport-agnostic; clients talk to it through the typed Session API / RPC.
- Each project's state folder (`projectStateDir`, outside the project) is the single on-disk source of truth. Nothing of
  LarkCode's goes in the project but the user's skills (`.larkcode/skills/`); every read and write goes through a zod schema.
- The model never writes to the project directly; core validates budget, paths and build first.
- Every model role has a zod output schema, validated with retry.
- API keys are never stored in the state folder, logs or fixtures.
- The UI package has no Electron imports.
- Every text a user sees goes through `@larkcode/i18n` and has a Japanese translation (see "Text and languages" in the
  coding rules); prompts for models stay in English.
- Every behaviour change ships with tests; user-visible changes also update the manual test plan
  ([docs/MANUAL_TEST_PLAN.md](docs/MANUAL_TEST_PLAN.md)).
