import { describe, expect, it } from "vitest";
import {
  describeEntryPoint,
  findEntryPoints,
  mentionsMissingEntryPoint,
  missingEntryPoints,
  renderEntryPoints,
} from "./entry-points.js";

const files = (entries: Record<string, unknown>) =>
  new Map(
    Object.entries(entries).map(([path, json]) => [path, typeof json === "string" ? json : JSON.stringify(json)]),
  );

describe("findEntryPoints", () => {
  it("finds the source files package.json scripts and bin run, relative to each package", () => {
    const found = findEntryPoints(
      files({
        "package.json": {
          scripts: { dev: "tsx watch src/server.ts", start: "node dist/server.js", lint: "biome check" },
        },
        "apps/api/package.json": {
          name: "api",
          bin: "./bin/cli.mjs",
          scripts: { seed: "NODE_ENV=dev node --import tsx ./scripts/seed.ts && echo done" },
        },
      }),
    );
    expect(found).toEqual([
      {
        path: "apps/api/scripts/seed.ts",
        packageJson: "apps/api/package.json",
        script: "seed",
        command: "NODE_ENV=dev node --import tsx ./scripts/seed.ts && echo done",
      },
      { path: "apps/api/bin/cli.mjs", packageJson: "apps/api/package.json", script: undefined, command: "api" },
      { path: "src/server.ts", packageJson: "package.json", script: "dev", command: "tsx watch src/server.ts" },
    ]);
  });

  it("skips build output, globs, URLs, paths outside the project, node_modules and broken manifests", () => {
    const found = findEntryPoints(
      files({
        "package.json": {
          scripts: {
            start: "node build/index.js",
            test: "vitest run 'src/**/*.test.ts'",
            fetch: "curl https://example.com/x.js",
            up: "node ../other/main.js",
          },
        },
        "node_modules/x/package.json": { scripts: { dev: "node src/x.js" } },
        "broken/package.json": "{ not json",
      }),
    );
    expect(found).toEqual([]);
  });
});

describe("missingEntryPoints and descriptions", () => {
  const entries = findEntryPoints(
    files({ "package.json": { scripts: { dev: "tsx src/server.ts" }, bin: { lark: "cli.js" } } }),
  );

  it("keeps only the entry points whose file isn't there", () => {
    expect(missingEntryPoints(entries, ["package.json", "cli.js"]).map((e) => e.path)).toEqual(["src/server.ts"]);
  });

  it("says which script or bin runs each file", () => {
    expect(entries.map(describeEntryPoint)).toEqual([
      'the "dev" script in package.json (tsx src/server.ts)',
      'the "lark" bin in package.json',
    ]);
    expect(renderEntryPoints(entries)).toEqual([
      '- src/server.ts: run by the "dev" script in package.json (tsx src/server.ts)',
      '- cli.js: run by the "lark" bin in package.json',
    ]);
  });
});

describe("mentionsMissingEntryPoint", () => {
  const [server] = findEntryPoints(files({ "package.json": { scripts: { dev: "tsx watch src/server.ts" } } }));
  const missing = server ? [server] : [];
  const check = (text: string, present: string[] = ["package.json", "src/auth.ts"]) =>
    mentionsMissingEntryPoint(text, missing, present)?.path;

  it("catches steps that run the missing file or a script that needs it", () => {
    expect(check("Run: pnpm dev")).toBe("src/server.ts");
    expect(check("Run `npm run dev` in a terminal")).toBe("src/server.ts");
    expect(check("Run: pnpm --filter api dev")).toBe("src/server.ts");
    expect(check("Run: npx tsx src/server.ts")).toBe("src/server.ts");
    expect(check("Start ./src/server.ts")).toBe("src/server.ts");
    expect(check("Open server.ts and start it")).toBe("src/server.ts");
  });

  it("lets other steps through", () => {
    expect(check("Run: pnpm test")).toBeUndefined();
    expect(check("Run: npm dev")).toBeUndefined();
    expect(check("Run: pnpm development")).toBeUndefined();
    expect(check("Open src/server.tsx")).toBeUndefined();
    expect(check("Open api/server.ts", ["package.json", "api/server.ts"])).toBeUndefined();
  });
});
