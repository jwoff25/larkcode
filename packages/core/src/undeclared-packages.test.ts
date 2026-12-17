import { describe, expect, it } from "vitest";
import { importedPackages, undeclaredPackageIssues, undeclaredPackages } from "./undeclared-packages.js";

const manifests =
  (files: Record<string, unknown>) =>
  async (path: string): Promise<string | undefined> =>
    path in files ? JSON.stringify(files[path]) : undefined;

describe("importedPackages", () => {
  it("finds packages in every import form, leaving out paths, builtins, URLs and aliases", () => {
    const text = [
      'import { io } from "socket.io-client";',
      "import React, { useState } from 'react';",
      'import "./styles.css";',
      'export { x } from "@scope/pkg/sub";',
      'const fs = require("fs");',
      'const path = require("node:path");',
      'const lazy = await import("lodash-es/debounce");',
      'import y from "../y.js";',
      'import z from "@/components/z";',
      'import cdn from "https://esm.sh/preact";',
      'import { a } from "#internal";',
      'import express from "express";',
      'import express2 from "express";',
    ].join("\n");

    expect(importedPackages(text)).toEqual(["socket.io-client", "react", "@scope/pkg", "express", "lodash-es"]);
  });
});

describe("undeclaredPackages", () => {
  const read = manifests({
    "package.json": { name: "app", dependencies: { react: "^18" }, devDependencies: { vitest: "^5" } },
    "server/package.json": { dependencies: { express: "^4" } },
  });

  it("names each new import that the nearest package.json doesn't list", async () => {
    const found = await undeclaredPackages(
      [
        {
          path: "client/src/socket.js",
          before: undefined,
          after: 'import { io } from "socket.io-client";\nimport { useState } from "react";\n',
        },
        {
          path: "server/index.js",
          before: undefined,
          after: 'const express = require("express");\nrequire("cors");\n',
        },
        { path: "tests/a.test.js", before: undefined, after: 'import { it } from "vitest";\n' },
      ],
      read,
      new Set(["client", "server", "tests", "package.json"]),
    );

    expect(found).toEqual([
      { file: "client/src/socket.js", name: "socket.io-client", manifest: "package.json" },
      { file: "server/index.js", name: "cors", manifest: "server/package.json" },
    ]);
    expect(undeclaredPackageIssues(found)[0]).toBe(
      "client/src/socket.js imports \"socket.io-client\", but package.json doesn't list it, so a fresh install can't " +
        "find it. Add it to package.json's dependencies (devDependencies for a test or build tool), or don't import it.",
    );
  });

  it("leaves alone imports the file already had, path aliases, the package itself, and projects without a package.json", async () => {
    const found = await undeclaredPackages(
      [
        { path: "src/a.ts", before: 'import "legacy-lib";\n', after: 'import "legacy-lib";\nimport "src/util";\n' },
        { path: "src/b.ts", before: undefined, after: 'import { self } from "app";\n' },
        { path: "src/c.py", before: undefined, after: "import requests\n" },
      ],
      read,
      new Set(["src", "package.json"]),
    );
    expect(found).toEqual([]);
    expect(
      await undeclaredPackages([{ path: "a.js", before: undefined, after: 'import "x";\n' }], manifests({}), new Set()),
    ).toEqual([]);
  });
});
