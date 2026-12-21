import { describe, expect, it } from "vitest";
import {
  addedRequirements,
  type LatestVersionLookup,
  lowerBoundMajor,
  manifestRegistry,
  manifestRequirements,
  outdatedAddedDependencies,
  outdatedDependencyIssue,
  registryLookup,
} from "./dependency-versions.js";

const packageJson = (deps: Record<string, string>, devDeps: Record<string, string> = {}) =>
  JSON.stringify({ name: "site", dependencies: deps, devDependencies: devDeps });

describe("lowerBoundMajor", () => {
  it("reads the major version a requirement starts from, in each ecosystem's syntax", () => {
    const cases: [string, number][] = [
      ["^15.1.0", 15],
      ["~15.1", 15],
      [">=15.0.0 <17", 15],
      ["15.x", 15],
      ["0.469.0", 0],
      ["==4.2.1", 4],
      ["==4.2.*", 4],
      [">=4.2,<5", 4],
      ["~=4.2", 4],
      ["~> 7.1", 7],
      [">= 1.1, < 2", 1],
      ["1", 1],
      ["=1.0.3", 1],
    ];
    for (const [spec, major] of cases) expect(lowerBoundMajor(spec), spec).toBe(major);
  });

  it("leaves tags, URLs, links, unions, bare names and upper bounds alone", () => {
    for (const spec of [
      "",
      "latest",
      "*",
      "workspace:*",
      "github:a/b",
      "file:../x",
      "^1.0.0 || ^2.0.0",
      "1 - 2",
      "<5",
    ]) {
      expect(lowerBoundMajor(spec), spec).toBeUndefined();
    }
  });
});

describe("manifestRequirements", () => {
  it("knows each manifest's registry by its name", () => {
    expect(manifestRegistry("web/package.json")).toBe("npm");
    expect(manifestRegistry("node_modules/x/package.json")).toBeUndefined();
    expect(manifestRegistry("requirements.txt")).toBe("pypi");
    expect(manifestRegistry("requirements-dev.txt")).toBe("pypi");
    expect(manifestRegistry("pyproject.toml")).toBe("pypi");
    expect(manifestRegistry("crates/app/Cargo.toml")).toBe("crates");
    expect(manifestRegistry("Gemfile")).toBe("rubygems");
    expect(manifestRegistry("go.mod")).toBeUndefined();
  });

  it("reads requirements.txt, skipping options, URLs and comments", () => {
    const text =
      "# web\nDjango[argon2]>=4.2,<5 ; python_version >= '3.10'\n-r base.txt\nrequests==2.31.0\nPyYAML\nx @ https://e.com/x.whl\n";
    expect(manifestRequirements("requirements.txt", text)).toEqual(
      new Map([
        ["django", ">=4.2,<5"],
        ["requests", "==2.31.0"],
        ["pyyaml", ""],
      ]),
    );
  });

  it("reads pyproject.toml dependency arrays and Poetry tables", () => {
    const text = [
      "[project]",
      'dependencies = [\n  "fastapi>=0.110",\n  "pydantic~=2.6",\n]',
      "[tool.poetry.dependencies]",
      'python = "^3.11"',
      'Flask = "^2.3"',
      'sqlalchemy = { version = "^1.4", extras = ["asyncio"] }',
    ].join("\n");
    expect(manifestRequirements("pyproject.toml", text)).toEqual(
      new Map([
        ["fastapi", ">=0.110"],
        ["pydantic", "~=2.6"],
        ["flask", "^2.3"],
        ["sqlalchemy", "^1.4"],
      ]),
    );
  });

  it("reads Cargo.toml dependency tables, inline tables and per-crate tables", () => {
    const text = [
      "[package]",
      'name = "app"',
      'version = "0.1.0"',
      "[dependencies]",
      'serde = { version = "1.0", features = ["derive"] }',
      'axum = "0.6"',
      'local = { path = "../local" }',
      "[dev-dependencies]",
      'tokio = "1"',
      "[dependencies.clap]",
      'version = "3.2"',
      'features = ["derive"]',
    ].join("\n");
    expect(manifestRequirements("Cargo.toml", text)).toEqual(
      new Map([
        ["serde", "1.0"],
        ["axum", "0.6"],
        ["local", ""],
        ["tokio", "1"],
        ["clap", "3.2"],
      ]),
    );
  });

  it("reads a Gemfile", () => {
    const text = 'source "https://rubygems.org"\ngem "rails", "~> 7.0"\ngem \'pg\', \'>= 1.1\', \'< 2\'\ngem "puma"\n';
    expect(manifestRequirements("Gemfile", text)).toEqual(
      new Map([
        ["rails", "~> 7.0"],
        ["pg", ">= 1.1, < 2"],
        ["puma", ""],
      ]),
    );
  });

  it("lists only the packages a change adds", () => {
    const before = packageJson({ react: "^18.0.0" });
    const after = packageJson({ react: "^18.0.0", next: "^15.1.0" }, { vitest: "^2.1.8" });
    expect(addedRequirements("package.json", before, after)).toEqual([
      { registry: "npm", name: "next", spec: "^15.1.0" },
      { registry: "npm", name: "vitest", spec: "^2.1.8" },
    ]);
    expect(addedRequirements("package.json", undefined, "{ not json")).toEqual([]);
  });
});

describe("outdatedAddedDependencies", () => {
  const latest: Record<string, string> = {
    "npm:next": "16.5.3",
    "npm:react": "19.2.0",
    "pypi:django": "6.0.1",
    "pypi:certifi": "2025.11.12",
    "crates:axum": "0.8.4",
    "crates:clap": "4.5.0",
    "rubygems:rails": "8.1.0",
  };
  const lookup: LatestVersionLookup = async (registry, name) => latest[`${registry}:${name}`];

  it("flags new packages a major version behind, in every manifest it can read", async () => {
    const changed = [
      { path: "package.json", before: undefined, after: packageJson({ next: "^15.1.0", react: "^19.0.0" }) },
      { path: "requirements.txt", before: "", after: "Django>=4.2\ncertifi>=2023.7\n" },
      { path: "Cargo.toml", before: undefined, after: '[dependencies]\naxum = "0.6"\nclap = "3"\n' },
      { path: "Gemfile", before: undefined, after: 'gem "rails", "~> 7.1"\n' },
    ];
    expect((await outdatedAddedDependencies(changed, lookup)).map((d) => `${d.name} ${d.spec} → ${d.latest}`)).toEqual([
      "next ^15.1.0 → 16.5.3",
      "django >=4.2 → 6.0.1",
      "clap 3 → 4.5.0",
      "rails ~> 7.1 → 8.1.0",
    ]);
  });

  it("leaves packages the project already had at their old versions", async () => {
    const before = packageJson({ next: "^14.0.0" });
    const changed = [{ path: "package.json", before, after: packageJson({ next: "^14.0.0", react: "^19.0.0" }) }];
    expect(await outdatedAddedDependencies(changed, lookup)).toEqual([]);
  });

  it("names the versions and the manifest for the chunker", () => {
    const issue = outdatedDependencyIssue([
      { registry: "pypi", name: "django", spec: ">=4.2", latest: "6.0.1", manifest: "requirements.txt" },
    ]);
    expect(issue).toContain("django >=4.2 (newest 6.0.1)");
    expect(issue).toContain("in requirements.txt");
  });
});

describe("registryLookup", () => {
  it("is off when LARKCODE_NO_REGISTRY is set, as in the tests", () => {
    expect(registryLookup({ cwd: () => ".", env: {} })).toBeUndefined();
  });
});
