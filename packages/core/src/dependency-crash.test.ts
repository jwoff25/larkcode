import { describe, expect, it } from "vitest";
import type { CheckOutcome } from "./checks.js";
import { DependencyCrashWatch, findDependencyCrash } from "./dependency-crash.js";

const NEXT_FONT_CRASH = `Failed to compile.

TypeError: Cannot read properties of null (reading '1')
    at /tmp/larkcode-check-x/node_modules/next/dist/compiled/@next/font/dist/google/loader.js:122:78
    at process.processTicksAndRejections (node:internal/process/task_queues:103:5)
    at async Promise.all (index 3)
    at async nextFontGoogleFontLoader (/tmp/larkcode-check-x/node_modules/next/dist/compiled/@next/font/dist/google/loader.js:104:33)
    at Object.<anonymous> (/tmp/larkcode-check-x/node_modules/next/dist/build/webpack/loaders/css-loader/src/index.js??ruleSet[1]!/tmp/larkcode-check-x/node_modules/next/font/google/target.css?{"path":"src/app/layout.tsx"}:1:7)

> Build failed because of webpack errors`;

describe("findDependencyCrash", () => {
  it("blames the package when every frame of a JavaScript trace is inside node_modules", () => {
    expect(findDependencyCrash(NEXT_FONT_CRASH)).toEqual({
      name: "next",
      registry: "npm",
      version: undefined,
      error: "TypeError: Cannot read properties of null (reading '1')",
      frame: "at /tmp/larkcode-check-x/node_modules/next/dist/compiled/@next/font/dist/google/loader.js:122:78",
    });
  });

  it("reads a scoped package and its version from a pnpm path", () => {
    const output =
      "TypeError: x is not a function\n    at f (/p/node_modules/.pnpm/@scope+pkg@2.1.0_react@19/node_modules/@scope/pkg/dist/a.js:1:2)";
    expect(findDependencyCrash(output)).toMatchObject({ name: "@scope/pkg", version: "2.1.0" });
  });

  it("never blames a package when the trace passes through the project's code", () => {
    const output = `TypeError: Cannot read properties of undefined (reading 'map')
    at render (/p/node_modules/react-dom/cjs/react-dom.js:10:3)
    at Page (/p/src/app/page.tsx:12:20)`;
    expect(findDependencyCrash(output)).toBeUndefined();
  });

  it("needs a trace: an error with no source locations blames nobody", () => {
    expect(findDependencyCrash("src/app/layout.tsx\nTypeError: Cannot read properties of null")).toBeUndefined();
  });

  it("takes the innermost frame of a Python traceback, which comes last", () => {
    const output = `Traceback (most recent call last):
  File "/usr/lib/python3.12/runpy.py", line 198, in _run_module_as_main
  File "/p/.venv/lib/python3.12/site-packages/uvicorn/main.py", line 4, in run
  File "/p/.venv/lib/python3.12/site-packages/starlette/routing.py", line 9, in app
AttributeError: 'NoneType' object has no attribute 'scope'`;
    expect(findDependencyCrash(output)).toMatchObject({
      name: "starlette",
      registry: "pypi",
      error: "AttributeError: 'NoneType' object has no attribute 'scope'",
    });
  });

  it("blames a crate whose own code fails to compile, with its version", () => {
    const output = `error[E0425]: cannot find function \`old_api\` in this scope
   --> /home/u/.cargo/registry/src/index.crates.io-6f17d22bba15001f/foo-0.3.1/src/lib.rs:10:5
error: could not compile \`foo\` (lib) due to 1 previous error`;
    expect(findDependencyCrash(output)).toMatchObject({ name: "foo", registry: "crates", version: "0.3.1" });
  });

  it("leaves a Rust error in the project's own code to the chunk", () => {
    expect(findDependencyCrash("error[E0425]: cannot find value `x`\n --> src/main.rs:3:5")).toBeUndefined();
  });

  it("blames a Go module from the module cache", () => {
    const output = `panic: runtime error: invalid memory address or nil pointer dereference
goroutine 1 [running]:
github.com/acme/kit.(*Client).Do(...)
\t/home/u/go/pkg/mod/github.com/acme/kit@v1.4.0/client.go:42 +0x1d
\t/usr/local/go/src/runtime/proc.go:271 +0x29`;
    expect(findDependencyCrash(output)).toMatchObject({
      name: "github.com/acme/kit",
      registry: undefined,
      version: "v1.4.0",
    });
  });

  it("blames a gem", () => {
    const output = `NoMethodError: undefined method 'call' for nil
/u/.gem/ruby/3.3.0/gems/rack-3.0.1/lib/rack/builder.rb:12:in 'run'`;
    expect(findDependencyCrash(output)).toMatchObject({ name: "rack", registry: "rubygems", version: "3.0.1" });
  });
});

describe("findDependencyCrash in PHP and Java", () => {
  it("blames a Composer package when the PHP trace stays in vendor/", () => {
    const output = `PHP Fatal error:  Uncaught TypeError: Illuminate\\Support\\Str::of(): Argument #1 must be of type string in /app/vendor/laravel/framework/src/Illuminate/Support/Str.php:12
#0 /app/vendor/laravel/framework/src/Illuminate/Foundation/Application.php(98): Str::of(NULL)
#1 {main}`;
    expect(findDependencyCrash(output)).toMatchObject({ name: "laravel/framework", registry: "packagist" });
  });

  it("leaves a PHP trace through the app's own code to the chunk", () => {
    const output = `PHP Fatal error:  Uncaught TypeError: bad in /app/vendor/laravel/framework/src/Str.php:12
#0 /app/app/Http/Controllers/HomeController.php(20): Str::of(NULL)`;
    expect(findDependencyCrash(output)).toBeUndefined();
  });

  it("blames a jar when every Java frame outside the JDK names one", () => {
    const output = `java.lang.NullPointerException: Cannot invoke "Object.toString()"
\tat org.springframework.core.io.Resource.read(Resource.java:44) ~[spring-core-6.1.2.jar:6.1.2]
\tat java.base/java.lang.Thread.run(Thread.java:1583) ~[na:na]`;
    expect(findDependencyCrash(output)).toMatchObject({ name: "spring-core", version: "6.1.2", registry: undefined });
  });

  it("never blames a jar when a Java frame is the project's", () => {
    const output = `java.lang.NullPointerException: boom
\tat org.springframework.core.io.Resource.read(Resource.java:44) ~[spring-core-6.1.2.jar:6.1.2]
\tat com.acme.App.main(App.java:12) ~[classes/:na]`;
    expect(findDependencyCrash(output)).toBeUndefined();
  });

  it("names a Maven artifact from the local repository", () => {
    const output =
      "error: cannot access Foo\n  bad class file: /home/u/.m2/repository/com/acme/kit/2.1.0/kit-2.1.0.jar(com/acme/Foo.class)\n" +
      "  at com.acme.Foo.load(/home/u/.m2/repository/com/acme/kit/2.1.0/kit-2.1.0.jar:1:1)";
    expect(findDependencyCrash(output)).toMatchObject({ name: "com.acme:kit", registry: "maven", version: "2.1.0" });
  });
});

describe("DependencyCrashWatch", () => {
  const outcome: Extract<CheckOutcome, { ok: false }> = {
    ok: false,
    step: "build",
    command: ["npm", "run", "build"],
    result: { exitCode: 1, timedOut: false, output: NEXT_FONT_CRASH },
  };
  const crash = findDependencyCrash(NEXT_FONT_CRASH);

  it("first asks for an upgrade the registry has, then stops on the same crash", async () => {
    if (crash === undefined) throw new Error("no crash");
    const watch = new DependencyCrashWatch(async (_registry, name) => (name === "next" ? "16.5.3" : undefined));

    const first = await watch.judge(outcome, crash, "^15.1.0");
    expect(first.issue).toContain("The build crashes inside the package next, not in this chunk's code");
    expect(first.issue).toContain("next 16.5.3 is out and the project asks for ^15.1.0: upgrade next");
    expect(first.stop).toBeUndefined();

    const second = await watch.judge(outcome, crash, "^15.1.0");
    expect(second.issue).toBeUndefined();
    expect(second.stop).toContain("Rewriting the code didn't change it, so LarkCode stopped.");
    expect(second.stop).toContain("next 16.5.3 is out, so upgrading it is the likeliest fix.");
  });

  it("says upgrading won't help when the package is already current", async () => {
    if (crash === undefined) throw new Error("no crash");
    const watch = new DependencyCrashWatch(async () => "16.5.3");
    expect((await watch.judge(outcome, crash, "^16.5.3")).issue).toContain("16.5.3 is its newest release");
  });
});
