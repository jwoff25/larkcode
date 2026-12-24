# Contributing

LarkCode is a TypeScript monorepo (pnpm and Turborepo). You need Node 22 or later and git.

```bash
corepack enable pnpm   # puts pnpm on your PATH; the build needs it there (sudo if permission denied)
pnpm install
pnpm lint && pnpm build && pnpm typecheck && pnpm test
pnpm desktop                          # the desktop app in dev mode
pnpm --filter @larkcode/site dev      # this site
```

The repository's `CONTRIBUTING.md` covers the workflow, and `docs/BEST_PRACTICES.md` the coding rules every change
follows. `docs/PLAN.md` explains the architecture and the state folder format.
