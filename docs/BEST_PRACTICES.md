# Coding Best Practices

The rules every contributor, human or agent, follows in this repo. They are short on purpose: each rule is
something you can check in a diff. When a rule and the existing code disagree, match the code and raise it in the PR.
When two rules pull in different directions, prefer them in this order: **correct > clear > consistent > fast**.

LarkCode-specific architecture rules live in [`docs/PLAN.md`](PLAN.md) and [`CLAUDE.md`](../CLAUDE.md). This file is
about how code is written. A condensed checklist is at the [end](#review-checklist).

---

## 1. Principles

- **KISS.** Write the simplest code that solves today's problem. Clever code costs more to read than it saved to write.
- **YAGNI.** Don't add options, hooks, generics or layers for a future that isn't in the plan.
- **DRY, with the rule of three.** Duplicate once; extract on the third copy. Duplicated _knowledge_ (a constant, a
  schema, a business rule) is worse than duplicated _code_: give it a single source of truth.
- **Single responsibility.** A module, class or function has one reason to change. If you need "and" to describe it,
  split it.
- **Depend on abstractions at boundaries.** Core code talks to models, git and the file system through small
  interfaces (`ModelProvider`, `HarnessStore`, `GitHelper`) so they can be swapped and faked in tests. Don't add
  interfaces for things with one implementation and no test seam.
- **Composition over inheritance.** Use plain functions and objects. Inherit only for real "is-a" cases such as error
  classes.
- **Functional core, imperative shell.** Keep decisions (planning, classifying edits, budgets) in pure functions; push
  I/O (fs, git, network, clock, randomness) to the edges. Pure code is trivially testable.
- **Make illegal states unrepresentable.** Model data so the type system rejects nonsense (see §6).
- **Leave it better, but in scope.** Fix what you touch; put unrelated cleanups in their own commit or PR.

## 2. Naming

- Names say **what** and **why**, not how. `pendingChunks`, not `arr2` or `filteredList`.
- Be specific: `chunkId` beats `id` when more than one id is in scope; `timeoutMs` beats `timeout`.
- Booleans read as predicates: `isApproved`, `hasConflicts`, `shouldRetry`, `canWrite`.
- Functions are verbs: `loadPlan`, `classifyEdit`, `toJsonSchema`. Pure converters may be `toX` / `fromX` / `parseX`.
- Use the domain's words consistently (chunk, plan, cursor, checkpoint, reconcile). One concept, one name, everywhere.
- Casing: `camelCase` values and functions, `PascalCase` types, classes and React components, `SCREAMING_SNAKE_CASE`
  only for true module-level constants, `kebab-case` file names.
- zod: schema `FooSchema`, inferred type `Foo` (`type Foo = z.infer<typeof FooSchema>`).
- No Hungarian notation or `I`/`T` prefixes (`IUser`, `TConfig`). No unexplained abbreviations; `ctx`, `err`, `i` in
  short scopes are fine.

## 3. Functions

- Small and at one level of abstraction. If a block needs a comment to explain what it does, it probably wants to be
  a named function.
- **Few parameters.** Up to two or three positional parameters; beyond that, or when several share a type, take an
  options object.

  ```ts
  // Don't
  createChunk("c3", "Add parser", true, 40, ["src/a.ts"]);
  // Do
  createChunk({ id: "c3", title: "Add parser", boilerplate: true, estLines: 40, files: ["src/a.ts"] });
  ```

- **No boolean flag parameters** that switch behaviour; write two functions or take a union (`mode: "learn" | "pro"`).
- **Return early** with guard clauses instead of nesting.

  ```ts
  // Don't
  if (plan) { if (plan.chunks.length > 0) { /* ... */ } }
  // Do
  if (!plan || plan.chunks.length === 0) return;
  ```

- **No hidden side effects.** A function named `getX` doesn't write files or mutate its arguments. Don't mutate
  inputs; return new values.
- Command/query separation: a function either changes state or returns information, rarely both.
- Prefer `const`, expressions and array methods (`map`, `filter`, `some`, `find`) over mutable accumulators. Use a
  plain `for...of` when you need `await`, `break`, or it's simply clearer. Avoid `reduce` unless it is obviously simpler.

## 4. Comments and documentation

- Code says _what_; comments say **why** (constraints, trade-offs, links to issues, non-obvious invariants).
- Every exported function, class and type gets a one-line TSDoc `/** ... */` saying what it is for. Document
  thrown errors and surprising behaviour.
- Delete commented-out code; git remembers it.
- `TODO(context): what and why` only with enough context for a stranger to act on it. Never leave a bare `TODO`.
- Update docs (README, PLAN, TSDoc) in the same change as the behaviour they describe.

## 5. Error handling

- **Fail fast and loudly.** Validate inputs at the boundary and throw on impossible states. Never swallow an error.

  ```ts
  // Don't
  try { await store.writePlan(plan); } catch {}
  // Do: handle what you can, rethrow with context otherwise
  try {
    await store.writePlan(plan);
  } catch (err) {
    throw new LarkCodeError(`Could not save plan to ${store.dir}`, { cause: err });
  }
  ```

- **Only throw `Error` subclasses**, never strings or objects. Use the project's error types (`LarkCodeError` for
  user-actionable problems, `HarnessValidationError` for bad files). Add a new subclass when callers need to
  distinguish a case, and keep `name` set.
- Preserve the cause: `new XError(message, { cause })`.
- Error messages are for the reader who has to fix it: say what failed, with which input, and what to do.
- `catch (err)` gives `unknown`. Narrow before use: `err instanceof Error ? err.message : String(err)`.
- Separate **expected failures** (invalid model output, user rejected a chunk, file missing) from **bugs**. For
  expected, frequent failures inside core logic, return a discriminated result instead of throwing:

  ```ts
  type Result<T, E = string> = { ok: true; value: T } | { ok: false; error: E };
  ```

  zod's `safeParse` already follows this pattern; use it for model output, then retry.
- Catch at the right level: in the place that can do something useful (retry, fall back, show the user). Clients
  (CLI, desktop) are the outermost catch: print `LarkCodeError` messages without a stack and treat anything else as a
  bug.
- Clean up with `try/finally` (temp files, locks, child processes, listeners).
- Don't use exceptions for normal control flow.

## 6. TypeScript

### Config (already set in `tsconfig.base.json`; don't weaken it)

`strict`, `noUncheckedIndexedAccess`, `isolatedModules`, `verbatimModuleSyntax`, `module`/`moduleResolution: NodeNext`.
TS 7 removed `baseUrl`, `moduleResolution: node`, ES5 targets and `esModuleInterop: false`, and defaults `types` to
`[]`, so list globals explicitly (`"types": ["node"]`). Never add `// @ts-ignore`; if you truly must, use
`// @ts-expect-error <reason>` so it fails once the error is gone.

### Types

- **No `any`.** Use `unknown` and narrow, a generic, or a proper type. `any` from a library gets wrapped and typed at
  the edge.
- **Parse, don't validate.** Data from outside the process (files, model output, RPC, env vars, CLI args) is
  `unknown` until a zod schema parses it. After parsing, trust the type; don't re-check inside the core.

  ```ts
  // Don't
  const plan = JSON.parse(text) as Plan;
  // Do
  const plan = PlanSchema.parse(JSON.parse(text));
  ```

- **Schemas are the source of truth.** Derive types with `z.infer`; never hand-write a type that mirrors a schema.
- **Avoid type assertions** (`as X`) and non-null assertions (`x!`). Narrow with checks, `in`, `instanceof`, type
  guards or schemas instead. `as const` and `satisfies` are fine.
- **Discriminated unions + exhaustive switches** for states and variants:

  ```ts
  type EditKind =
    | { kind: "partial"; missing: string[] }
    | { kind: "bug"; description: string }
    | { kind: "direction-change"; summary: string };

  function describe(edit: EditKind): string {
    switch (edit.kind) {
      case "partial": return `Missing: ${edit.missing.join(", ")}`;
      case "bug": return edit.description;
      case "direction-change": return edit.summary;
      default: return assertNever(edit); // compile error if a case is added and not handled
    }
  }
  function assertNever(x: never): never { throw new Error(`Unhandled variant: ${JSON.stringify(x)}`); }
  ```

- **No `enum` or `namespace`.** Use string literal unions, `as const` objects or `z.enum`. They erase cleanly and work
  with type-stripping runtimes.
- Prefer `undefined` to `null` for "absent" in TS code; use `null` only where a schema or JSON format needs it.
  Use optional properties (`foo?: T`) rather than `foo: T | undefined` unless the key must be present.
- `readonly` for data you don't intend to mutate (`readonly string[]`, `Readonly<Config>`) in public APIs.
- `type` for unions, mapped and utility types; `interface` for object shapes meant to be implemented (like
  `ModelProvider`). Be consistent within a file.
- **Explicit return types on exported functions** and public methods. Let inference handle locals.
- Branded types for ids that must not mix (`ChunkId` vs file path) when the confusion is likely and costly.
- Generics: only when the function genuinely relates input and output types. A single `T` is fine; with several,
  use descriptive names (`TInput`, `TOutput`). The no-prefix rule in §2 is for ordinary types, not type parameters.
- With `noUncheckedIndexedAccess`, `arr[i]` is `T | undefined`: handle it (`const first = arr[0]; if (!first) ...`),
  don't `!` it away.
- Use `import type { X }` / `import { type X }` for type-only imports (required by `verbatimModuleSyntax`).
- Use `satisfies` to check an object literal against a type without widening it.
- Avoid overloads and complex conditional types unless they remove real duplication; readable beats clever.

## 7. Async code

- **Every promise is awaited, returned, or explicitly handled.** No floating promises. If fire-and-forget is
  intended, write `void promise.catch(handleError)` and say why.
- `async` functions always return `Promise<T>`; don't mix callbacks and promises. Wrap callback APIs with
  `util.promisify` or use the `node:*/promises` modules.
- Run independent work in parallel; keep dependent work sequential.

  ```ts
  // Don't: sequential for no reason
  const config = await store.readConfig();
  const plan = await store.readPlan();
  // Do
  const [config, plan] = await Promise.all([store.readConfig(), store.readPlan()]);
  ```

  Use `Promise.allSettled` when one failure shouldn't cancel the others. Bound concurrency for large batches.
- Never pass an `async` callback to `forEach`; use `for...of` with `await` or `Promise.all(items.map(...))`.
- Long-running or network operations (model calls, git, child processes) accept an `AbortSignal` and have a timeout.
  Clean up on abort.
- Don't `await` inside tight loops when the calls are independent.
- Avoid shared mutable state across `await` points; another task may run in between.
- Retries: bounded attempts, backoff, and only for errors that can succeed on retry.

## 8. Modules and project structure

- ESM only. With `NodeNext`, relative imports include the `.js` extension (`./store.js`).
- **Named exports only**; no default exports (easier to grep, rename and auto-import).
- Each package exposes its public API through `src/index.ts`. Other packages import only from the package name
  (`@larkcode/schema`), never from another package's internal paths.
- No circular imports between modules or packages. Dependency direction: `schema` ← `core` ← `cli` / desktop / UI.
- Respect the architecture boundaries: core is headless and transport-agnostic; the UI package has no Electron
  imports; the model never writes to the project directly.
- Keep files focused (aim for under ~300 lines). Colocate tests next to code: `store.ts` + `store.test.ts`.
- Use the `node:` prefix for built-ins (`node:fs/promises`, `node:path`).
- Keep side effects out of module top level (no I/O or global mutation on import), except in entry points.
- Add a dependency only when it pulls its weight; prefer the standard library and existing deps. Pin through the
  lockfile and use `pnpm add` in the right package.

## 9. Node, file system and cross-platform

CI runs on Linux, macOS and Windows, so:

- Build paths with `node:path` (`join`, `resolve`, `relative`), never string concatenation with `/`.
- Store project-relative paths in the state folder in POSIX form; convert at the file-system boundary.
- Don't assume case-sensitive file systems, `\n` line endings in user files, or a particular shell.
- Use async `fs/promises` APIs in library code. Sync APIs are fine only in CLI startup or tests.
- Write files atomically (write temp, then `rename`) when a partial file would corrupt state, as `HarnessStore` does.
- Spawn processes with an argument array (`execFile`, `spawn`), never a shell-interpolated string.
- Read config from env vars in one place, parse with zod, and pass values down; don't read `process.env` deep in
  core logic.

## 10. Security

- **Never commit or log secrets.** API keys live in the OS keychain or env, never in the state folder, fixtures, logs or
  error messages.
- **Treat model output as untrusted input.** Parse it with a schema, check paths stay inside the project root (no `..`
  or absolute paths, no symlink escapes), enforce line budgets, and never `eval` it or pass it to a shell.
- Validate all external input at the boundary (§6). Prefer allow-lists to deny-lists.
- In Electron (M6): `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, a minimal typed preload
  bridge, a strict CSP, and no remote content in privileged windows.
- Keep dependencies current; review new dependencies for maintenance and size.

## 11. Testing

Tool: **vitest**. Tests live next to the code (`*.test.ts`). `pnpm test:changed` runs the ones your
changes affect, `pnpm test` all of them.

- **Every behaviour change ships with tests.** Every bug fix starts with a test that fails without the fix.
- **Test behaviour, not implementation.** Assert on public outputs and observable effects (returned values, files
  written, events emitted), not private methods or call order. A refactor that keeps behaviour should not break tests.
- Weight: many fast unit tests for pure logic; integration tests for real fs and git in temp dirs (the
  `useTempDirs()` helper); a few end-to-end CLI tests. Prefer real dependencies over mocks when they are fast and
  deterministic (a temp git repo is better than a mocked `simple-git`).
- **Mock only at boundaries you don't control:** model providers (use a scripted fake `ModelProvider`), the network,
  the clock, randomness. Restore mocks after each test (`vi.restoreAllMocks()`).
- **Deterministic:** no real network or model calls, no sleeps (use `vi.useFakeTimers()`), no dependence on test
  order, the developer's machine, time zone or git config. Set what you need explicitly.
- Structure as **Arrange, Act, Assert**, one behaviour per test. Names read as specs:
  `it("rejects a plan with duplicate chunk ids")`, not `it("works")`.
- Cover the edges: empty input, one item, many items, invalid input, error paths, Windows-style paths, unicode.
- Make assertions specific: `toEqual` on the full value, `rejects.toThrow(HarnessValidationError)`, not just
  `toBeTruthy()`. Small inline snapshots are fine; large opaque snapshots are not.
- Shared setup goes in small named helpers (`repoWithCommit()`), not deep `beforeEach` chains.
- Schema changes get tests for both valid and invalid examples.
- Never skip, delete or loosen a test to get green; fix the code or explain in the PR why the test was wrong.
- Model-dependent behaviour is covered by evals (see PLAN §10), not by unit tests against live models.

## 12. React (desktop UI, M6 onwards)

- Function components and hooks only. Components are `PascalCase`, one exported component per file.
- Follow the Rules of Hooks; keep the hooks lint rules on.
- **You probably don't need an effect.** Derive values during render instead of syncing state; handle user events in
  event handlers; use effects only to synchronise with something outside React (subscriptions, the IPC bridge, DOM
  APIs), and always clean up.

  ```tsx
  // Don't
  const [fullName, setFullName] = useState("");
  useEffect(() => setFullName(`${first} ${last}`), [first, last]);
  // Do
  const fullName = `${first} ${last}`;
  ```

- Keep state minimal and as close as possible to where it's used; lift only when shared. One source of truth per
  piece of data (the core session, via RPC, owns session state; the UI renders it).
- Stable, unique `key`s from data ids, never array indexes for dynamic lists.
- Props are typed with a `type Props = {...}`; avoid `React.FC`. Don't spread unknown props onto DOM elements.
- Memoise (`useMemo`, `useCallback`, `memo`) only after measuring a real problem.
- Accessibility: semantic elements (`button`, not clickable `div`), labels for inputs, keyboard navigation, visible
  focus, sufficient contrast.
- Test with Testing Library from the user's point of view: query by role and label (`getByRole("button", { name:
  "Approve" })`), use `user-event`, avoid test ids unless there's no accessible alternative.

### Text and languages

- Wrap every text a user reads: t`Approved **${title}**.`, or `rich` in the UI for a text with elements in it. Write
  whole sentences; other languages put the words in another order.
- A constant can't be translated when the module loads: use `msg("...")` and `textOf` where it is shown.
- Text in a document that follows the project's conversation language uses a tag named `say`, from
  `translator(language)`.
- Add the Japanese to `packages/i18n/src/ja/` in the same change (`ja.test.ts` lists what is missing). です・ます in
  sentences, short noun phrases on buttons. A sentence that names a `larkcode` command stands on its own, as the app
  leaves it out.
- Don't translate what models or programs read: prompts, tool results, ids, logs. Never branch on a translated text.

## 13. Performance

- Measure before optimising; optimise the hot path only. Readability wins elsewhere.
- Watch for accidental O(n²) (nested `find` inside `map`; use a `Map`/`Set`), repeated file reads, and unbounded
  memory (stream large files, cap logs).
- Never block the Electron main process or the event loop with heavy sync work.

## 14. Formatting, linting and git

- **Biome** formats and lints (2-space indent, double quotes, 120 columns, organised imports). Run `pnpm format`;
  don't hand-format or fight the formatter. Don't disable a lint rule inline without a `// biome-ignore <rule>: <reason>`.
- Before every commit: `pnpm lint && pnpm build && pnpm typecheck && pnpm test:changed` pass locally. The full
  `pnpm test` is for CI and releases.
- Small, focused commits with imperative subject lines (`Add plan schema validation`), a body explaining why when it
  isn't obvious. One logical change per commit; no unrelated reformatting.
- Branch per milestone or feature; keep `main` green.

## 15. Working as a coding agent

- **Read before you write.** Look at neighbouring files, existing helpers and tests, and follow their patterns. Search
  for an existing utility before writing a new one.
- **Don't invent APIs.** Check the installed version's types or docs for any library call you're not sure of.
- **Keep diffs minimal and on-task.** Don't rename, reformat or "improve" unrelated code.
- **Verify, don't assume.** Run the build, typecheck and tests yourself; report real output. If something can't be
  verified, say so.
- **Never silence problems** to finish faster: no `any`, `as unknown as`, `@ts-ignore`, empty catches, skipped tests or
  disabled lint rules as a shortcut.
- Ask (or leave a clear note in the PR) when requirements are ambiguous instead of guessing silently at something
  irreversible.
- Update `docs/PLAN.md`, the README and the manual test plan when behaviour or scope changes.

---

## Review checklist

Copy into a PR or use when reviewing a branch.

**Correctness and design**

- [ ] Does what the milestone/issue asks, nothing more; edge cases handled
- [ ] Respects architecture boundaries (headless core, schema-first state folder, no Electron in UI, model never writes
      directly)
- [ ] Functions small, single-purpose, well named; no flag parameters; no hidden side effects
- [ ] No duplicated knowledge (constants, schemas, rules)

**TypeScript**

- [ ] No `any`, unjustified `as`, `!`, `@ts-ignore`, `enum`, `namespace`, or default exports
- [ ] External data parsed with zod; types derived from schemas
- [ ] Unions handled exhaustively (`assertNever`)
- [ ] Exported functions have explicit return types and TSDoc
- [ ] `import type` for type-only imports; `.js` extensions on relative imports

**Errors and async**

- [ ] No swallowed errors; errors are `Error` subclasses with useful messages and `cause`
- [ ] Every promise awaited/returned/handled; independent work parallelised; long operations abortable
- [ ] Resources cleaned up in `finally`

**Safety and portability**

- [ ] No secrets in code, logs, fixtures or the state folder
- [ ] Model output and paths validated; no shell string interpolation
- [ ] Paths built with `node:path`; works on Windows

**Tests and docs**

- [ ] New behaviour tested; bug fixes have a regression test
- [ ] Tests deterministic, behaviour-focused, with specific assertions; no skipped tests
- [ ] Every text a user reads is wrapped for translation, and has its Japanese
- [ ] Manual test plan updated for user-visible changes
- [ ] Docs and TSDoc updated
- [ ] `pnpm lint && pnpm build && pnpm typecheck && pnpm test:changed` pass

---

## Sources

- Robert C. Martin, _Clean Code_ and the SOLID principles; Kent Beck, _Tidy First?_; Martin Fowler, _Refactoring_.
- [Google TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html)
- [Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)
- [typescript-eslint: no-floating-promises](https://typescript-eslint.io/rules/no-floating-promises) and
  [Biome noFloatingPromises](https://biomejs.dev/linter/rules/no-floating-promises/)
- [Node.js Best Practices (goldbergyoni)](https://github.com/goldbergyoni/nodebestpractices)
- Alexis King, "Parse, don't validate"
- [React: You Might Not Need an Effect](https://react.dev/learn/you-might-not-need-an-effect)
- [Kent C. Dodds: Common mistakes with React Testing Library](https://kentcdodds.com/blog/common-mistakes-with-react-testing-library)
  and the testing trophy
- [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security)
