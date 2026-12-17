import { describe, expect, it } from "vitest";
import { ECOSYSTEMS } from "./dependency-ecosystems.js";
import { undeclaredPackageIssues, undeclaredPackages } from "./undeclared-packages.js";

const project =
  (files: Record<string, string>) =>
  async (path: string): Promise<string | undefined> =>
    files[path];

const added = (path: string, after: string, before?: string) => ({ path, before, after });

function importsOf(path: string, text: string): string[] {
  return ECOSYSTEMS.find((e) => e.sourceFile.test(path))?.imports(text) ?? [];
}

describe("imports, by language", () => {
  it("JavaScript and TypeScript: every import form, without paths, builtins, URLs or aliases", () => {
    const text = [
      'import { io } from "socket.io-client";',
      "import React, { useState } from 'react';",
      'import "./styles.css";',
      'export { x } from "@scope/pkg/sub";',
      'const fs = require("fs");',
      'const path = require("node:path");',
      'const lazy = await import("lodash-es/debounce");',
      'import z from "@/components/z";',
      'import cdn from "https://esm.sh/preact";',
      'import { a } from "#internal";',
    ].join("\n");
    expect(importsOf("a.tsx", text)).toEqual(["socket.io-client", "react", "@scope/pkg", "lodash-es"]);
  });

  it("Python: top-level modules, without the standard library or relative imports", () => {
    const text = [
      "import os, sys",
      "import numpy as np",
      "from flask import Flask",
      "from . import views",
      "from .models import User",
      "import yaml.loader",
      "from __future__ import annotations",
      "    import requests  # inside a function",
    ].join("\n");
    expect(importsOf("app.py", text)).toEqual(["numpy", "flask", "yaml", "requests"]);
  });

  it("Go: module paths, without the standard library", () => {
    const text = 'package main\n\nimport (\n\t"fmt"\n\t"net/http"\n\tmux "github.com/gorilla/mux"\n)\nimport "C"\n';
    expect(importsOf("main.go", text)).toEqual(["github.com/gorilla/mux"]);
  });

  it("Rust: crates in use and extern crate, without std, crate, self or super", () => {
    const text =
      "use std::io;\nuse serde::Deserialize;\npub use tokio::sync;\nuse crate::db;\nuse super::x;\nextern crate rand;\n";
    expect(importsOf("src/main.rs", text)).toEqual(["serde", "tokio", "rand"]);
  });
});

describe("undeclaredPackages", () => {
  it("JavaScript: names each new import the nearest package.json doesn't list", async () => {
    const read = project({
      "package.json": JSON.stringify({
        name: "app",
        dependencies: { react: "^18" },
        devDependencies: { vitest: "^5" },
      }),
      "server/package.json": JSON.stringify({ dependencies: { express: "^4" } }),
    });
    const found = await undeclaredPackages(
      [
        added("client/src/socket.js", 'import { io } from "socket.io-client";\nimport { useState } from "react";\n'),
        added("server/index.js", 'const express = require("express");\nrequire("cors");\n'),
        added("tests/a.test.js", 'import { it } from "vitest";\nimport { self } from "app";\n'),
      ],
      read,
      ["package.json", "server/package.json", "client/src/socket.js", "server/index.js", "tests/a.test.js"],
    );

    expect(found.map((f) => [f.file, f.name, f.manifest])).toEqual([
      ["client/src/socket.js", "socket.io-client", "package.json"],
      ["server/index.js", "cors", "server/package.json"],
    ]);
    expect(undeclaredPackageIssues(found)[0]).toBe(
      'client/src/socket.js imports "socket.io-client", but package.json doesn\'t declare it, so a fresh install ' +
        "can't find it. Add it to package.json under dependencies (devDependencies for a test or build tool), or " +
        "don't import it.",
    );
  });

  it("Python: reads requirements files and pyproject.toml, knows renamed distributions, and skips local packages", async () => {
    const read = project({
      "requirements.txt": "Flask>=3.0\nPyYAML==6.0  # config\n-r requirements-dev.txt\n",
      "requirements-dev.txt": "pytest\n",
      "svc/pyproject.toml":
        '[project]\nname = "svc"\ndependencies = [\n  "httpx>=0.27",\n  "pydantic[email]",\n]\n\n' +
        '[tool.poetry.group.dev.dependencies]\nruff = "^0.6"\n',
    });
    const found = await undeclaredPackages(
      [
        added("app.py", "import flask\nimport yaml\nimport pytest\nimport mypkg.util\nimport numpy\n"),
        added("svc/main.py", "import httpx\nimport pydantic\nimport ruff\nimport redis\n"),
      ],
      read,
      ["requirements.txt", "app.py", "src/mypkg/util.py", "svc/pyproject.toml", "svc/main.py"],
    );

    expect(found.map((f) => [f.file, f.name, f.manifest])).toEqual([
      ["app.py", "numpy", "requirements.txt"],
      ["svc/main.py", "redis", "svc/pyproject.toml"],
    ]);
  });

  it("Python: stays silent beside a setup.py, whose dependencies it can't read", async () => {
    const read = project({ "setup.py": "from setuptools import setup\nsetup(install_requires=['numpy'])\n" });
    expect(await undeclaredPackages([added("a.py", "import numpy\nimport pandas\n")], read, ["setup.py"])).toEqual([]);
  });

  it("Go: accepts the module's own packages and required modules' subpackages", async () => {
    const read = project({
      "go.mod":
        "module example.com/app\n\ngo 1.23\n\nrequire (\n\tgithub.com/gorilla/mux v1.8.1\n)\nrequire golang.org/x/sync v0.8.0\n",
    });
    const code =
      'import (\n\t"example.com/app/internal/db"\n\t"github.com/gorilla/mux"\n\t"golang.org/x/sync/errgroup"\n' +
      '\t"github.com/google/uuid"\n)\n';
    const found = await undeclaredPackages([added("cmd/main.go", code)], read, ["go.mod", "cmd/main.go"]);
    expect(found.map((f) => [f.name, f.manifest])).toEqual([["github.com/google/uuid", "go.mod"]]);
  });

  it("Rust: reads every dependency table, with dashes as underscores, and skips local modules", async () => {
    const read = project({
      "Cargo.toml":
        '[package]\nname = "my-app"\nversion = "0.1.0"\n\n[dependencies]\nserde = { version = "1", features = ["derive"] }\n' +
        'serde-json = "1"\ntokio.workspace = true\n\n[dev-dependencies.pretty_assertions]\nversion = "1"\n',
    });
    const code =
      "mod config;\nuse config::Settings;\nuse serde::Deserialize;\nuse serde_json::Value;\nuse tokio::fs;\n" +
      "use pretty_assertions::assert_eq;\nuse my_app::run;\nuse reqwest::Client;\n";
    const found = await undeclaredPackages([added("src/main.rs", code)], read, ["Cargo.toml", "src/main.rs"]);
    expect(found.map((f) => f.name)).toEqual(["reqwest"]);
  });

  it("leaves alone imports the file already had, and files with no manifest above them", async () => {
    const read = project({ "package.json": "{}" });
    expect(
      await undeclaredPackages(
        [added("src/a.ts", 'import "legacy-lib";\nimport "new-lib";\n', 'import "legacy-lib";\n')],
        read,
        ["package.json", "src/a.ts"],
      ),
    ).toEqual([expect.objectContaining({ name: "new-lib" })]);
    expect(await undeclaredPackages([added("a.go", 'import "github.com/x/y"\n')], read, ["a.go"])).toEqual([]);
  });
});
