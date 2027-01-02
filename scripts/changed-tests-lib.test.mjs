import { describe, expect, it } from "vitest";
import { testsFor } from "./changed-tests-lib.mjs";

const CORE = "packages/core/src";

/** A small repository: `a` is used by `b`, `b` by `c`, `c` by `d`, and the CLI uses `a` through the core package. */
const FILES = new Map([
  [`${CORE}/a.ts`, "export function a() {}\nexport interface Shape {}\n"],
  [`${CORE}/b.ts`, 'import {\n  a,\n} from "./a.js";\nexport const b = a;\n'],
  [`${CORE}/c.ts`, 'import { b } from "./b.js";\nexport const c = b;\n'],
  [`${CORE}/shape.ts`, 'import type { Shape } from "./a.js";\nexport const shape = {};\n'],
  [`${CORE}/test-fixtures.ts`, 'import { a } from "./a.js";\nexport const fixture = a;\n'],
  [`${CORE}/a.test.ts`, 'import { a } from "./a.js";\n'],
  [`${CORE}/b.test.ts`, 'import { b } from "./b.js";\n'],
  [`${CORE}/c.test.ts`, 'import { c } from "./c.js";\n'],
  [`${CORE}/shape.test.ts`, 'import { shape } from "./shape.js";\n'],
  [`${CORE}/fixture.test.ts`, 'import { fixture } from "./test-fixtures.js";\n'],
  ["packages/cli/src/run.ts", 'import { a } from "@larkcode/core";\nexport const run = a;\n'],
  ["packages/cli/src/run.test.ts", 'import { run } from "./run.js";\n'],
  ["packages/ui/src/styles.test.ts", 'readFileSync("src/styles.css");\n'],
]);

describe("testsFor", () => {
  it("picks tests up to two imports from a changed file, in other packages too, but not through a shared helper", () => {
    expect(testsFor([`${CORE}/a.ts`], FILES)).toEqual([
      "packages/cli/src/run.test.ts",
      `${CORE}/a.test.ts`,
      `${CORE}/b.test.ts`,
    ]);
  });

  it("picks the tests that use a shared helper when the helper itself changed", () => {
    expect(testsFor([`${CORE}/test-fixtures.ts`], FILES)).toEqual([`${CORE}/fixture.test.ts`]);
  });

  it("picks a changed test, and nothing for a deleted one", () => {
    expect(testsFor([`${CORE}/c.test.ts`, `${CORE}/gone.test.ts`], FILES)).toEqual([`${CORE}/c.test.ts`]);
  });

  it("picks the test named after a module, even when it only reaches it through a shared helper", () => {
    const files = new Map([...FILES, [`${CORE}/shape.test.ts`, 'import { fixture } from "./test-fixtures.js";\n']]);
    expect(testsFor([`${CORE}/shape.ts`], files)).toEqual([`${CORE}/shape.test.ts`]);
  });

  it("picks the tests that name a changed file that isn't code", () => {
    expect(testsFor(["packages/ui/src/styles.css"], FILES)).toEqual(["packages/ui/src/styles.test.ts"]);
    expect(testsFor(["docs/PLAN.md"], FILES)).toEqual([]);
  });

  it("picks the tests of code that reads a changed file's whole folder", () => {
    const files = new Map([
      ...FILES,
      ["packages/desktop/src/workflows.test.ts", 'readdir(join(root, ".github", "workflows"));\n'],
      [`${CORE}/c.ts`, 'readdir(join(here, "guides"));\n'],
    ]);
    expect(testsFor([".github/workflows/new.yml"], files)).toEqual(["packages/desktop/src/workflows.test.ts"]);
    expect(testsFor([`${CORE}/guides/go.md`], files)).toEqual([`${CORE}/c.test.ts`]);
  });

  it("picks the translation test for a change to any package's code, which may show a new text", () => {
    const files = new Map([...FILES, ["packages/i18n/src/ja.test.ts", ""]]);
    expect(testsFor([`${CORE}/shape.ts`], files)).toContain("packages/i18n/src/ja.test.ts");
    expect(testsFor([`${CORE}/shape.test.ts`, "scripts/x.mjs"], files)).not.toContain("packages/i18n/src/ja.test.ts");
  });

  it("picks a package's tests when its settings changed, and every test when the dependencies did", () => {
    expect(testsFor(["packages/cli/package.json"], FILES)).toEqual(["packages/cli/src/run.test.ts"]);
    expect(testsFor(["pnpm-lock.yaml"], FILES)).toHaveLength(7);
  });
});
