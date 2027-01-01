# Contributing to LarkCode

Thanks for helping. LarkCode is an AI coding harness that plans a whole solution
privately, then teaches it to you. Bug reports, docs fixes, new provider adapters and features are
all welcome.

## Getting set up

You need Node 22 or later, git, and pnpm through corepack.

```bash
corepack enable
pnpm install
pnpm lint && pnpm build && pnpm typecheck && pnpm test
```

| Command                                  | Does                                                                    |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| `pnpm desktop`                           | Builds the packages and runs the desktop app (dev)                      |
| `pnpm docs`                              | Serves the documentation site with live reload                          |
| `pnpm dist`                              | Builds an unsigned installer for your OS in `packages/desktop/release/` |
| `node packages/cli/dist/index.js --help` | Runs the CLI you just built                                             |

Tests never call a real model: they use the fakes in `@larkcode/providers/testing`. Don't add tests that need an API
key or the network.

## How the code is organised

| Folder                        | What it holds                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------ |
| `packages/schema`             | zod schemas for every state folder file                                        |
| `packages/providers`          | The `ModelProvider` interface, the adapters and validated structured output    |
| `packages/core`               | The headless engine: state machine, the state folder's store, git, model roles |
| `packages/cli`                | The `larkcode` command                                                         |
| `packages/rpc`                | The JSON-RPC contract between clients and a session                            |
| `packages/ui`                 | The React UI (no Electron imports)                                             |
| `packages/desktop`            | The Electron shell, packaging and auto-update                                  |
| `packages/plugin-claude-code` | The Claude Code plugin                                                         |
| `site`                        | The documentation site (VitePress)                                             |
| `docs`                        | The plan, the coding rules, the manual test plan and the release checklist     |

Start with [docs/PLAN.md](docs/PLAN.md) for the architecture, and read [docs/BEST_PRACTICES.md](docs/BEST_PRACTICES.md)
before writing code: every change follows it.

## Making a change

1. For anything bigger than a small fix, open an issue first so we can agree on the approach.
2. Branch from `main` and keep the change focused.
3. Add or update tests with every behaviour change. User-visible changes also update the docs (`site/`, `README.md`)
   and [docs/MANUAL_TEST_PLAN.md](docs/MANUAL_TEST_PLAN.md).
4. Run `pnpm lint`, `pnpm build`, `pnpm typecheck` and `pnpm test:changed`, which runs only the tests your changes
   affect. CI runs every test on Linux, macOS and Windows.
5. Write commit messages in the imperative ("Add the Gemini adapter"), with a short body saying why.
6. Open a pull request and fill in the template.

### Adding a model provider

Adapters live in `packages/providers/src/factory.ts` and stay thin: one request per call through the Vercel AI SDK.
Add the provider to `ProviderKindSchema` in `packages/schema`, its defaults (`DEFAULT_API_KEY_ENV`,
`DEFAULT_MAX_CONTEXT`), a factory test that checks the request it sends using `scriptedFetch`, and a row in the
capability table in `site/content/guide/models.md` (a test keeps that table in step with the code).

### Dependencies

Add dependencies sparingly and pin new ones to versions that have been out for a while. Several packages are pinned
exactly on purpose (see the comments in `pnpm-workspace.yaml` and the package files); don't bump them without checking
the release.

## Code of conduct

Everyone taking part is expected to follow the [code of conduct](CODE_OF_CONDUCT.md).

## License

By contributing you agree that your contributions are licensed under the [Apache-2.0 license](LICENSE).
