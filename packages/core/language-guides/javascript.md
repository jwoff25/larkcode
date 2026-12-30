# JavaScript and TypeScript

Commands

- Use the package manager whose lockfile is there. New Node project: `npm install`, then package.json scripts for build, test and typecheck, so people and tools run the same thing.
- Type-check with `tsc --noEmit` (or the framework's own command); bundlers and test runners strip types without checking them.
- Test runners must exit by themselves: `vitest run`, not `vitest`; `jest` without `--watch`. One file: `vitest run path`, `jest path`, `node --test path`.

Setup that breaks builds

- TypeScript 6 changed defaults: `types` is empty, so list what you use (`"types": ["node"]`); `rootDir` is the tsconfig's folder; `strict` is on. `baseUrl` and `moduleResolution: node` are on their way out: use `paths` alone, and `bundler` or `nodenext`.
- `"type": "module"` decides how .js files load. In ESM there is no `require` or `__dirname` (use `import.meta.dirname`), and with `nodenext` relative imports need the `.js` ending, also from .ts files.
- An alias in tsconfig `paths` works at run time only when the bundler or test runner knows it too.
- Keep packages that are released together (a framework and its plugins, a test runner and its environment) on matching majors.

Watch out for

- Every promise is awaited, returned or has its errors handled. `forEach` doesn't wait for an async callback: use `for...of` or `Promise.all`.
- `JSON.parse`, `response.json()` and `catch (err)` give values of unknown shape: check them at the boundary. `fetch` doesn't reject on 404 or 500: check `response.ok`.
- `||` replaces 0 and "" too: use `??` for missing values. `sort()` compares as text and, like `reverse()`, changes the array: pass a comparator and use `toSorted` on data you don't own.
- `Number("")` is 0 and `parseInt("12px")` is 12. Money is whole cents, never a float.
- `new Date("2026-01-05")` is UTC, `new Date("2026-01-05T00:00")` is local. `getMonth()` starts at 0.
- Clear timers and remove listeners; an open one keeps a test or a process from ending.
- No `any`, non-null `!` or `as` to silence the compiler: narrow the type.

Tests

- Fake the clock and randomness instead of waiting; restore mocks after each test. An async assertion (`expect(promise).rejects`) must be awaited or it checks nothing.
- Start servers on port 0 and close them in the teardown.

Doc comments: TSDoc or JSDoc.
