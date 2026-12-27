import { describe, expect, it } from "vitest";
import { fileLinks } from "./file-links.js";

const linksOf = (path: string, content: string, others: readonly string[]) => [
  ...(fileLinks([{ path, content }, ...others.map((other) => ({ path: other, content: "" }))]).get(path) ?? []),
];

describe("fileLinks", () => {
  it.each([
    ["a relative import", "src/a.ts", 'import { b } from "./lib/b.js";', "src/lib/b.ts"],
    ["a parent folder", "src/x/a.ts", 'require("../b")', "src/b.js"],
    ["an index file by its folder", "src/a.ts", 'import x from "./lib";', "src/lib/index.ts"],
    ["a path alias", "app/a.tsx", 'import x from "@/lib/api";', "src/lib/api.ts"],
    ["a script on a page", "index.html", '<script src="/src/main.jsx"></script>', "src/main.jsx"],
    ["a Python module", "run.py", "from app.models import User", "app/models.py"],
    ["a Python package", "run.py", "from app.models import User", "app/models/__init__.py"],
    ["a Rust module", "src/main.rs", "use crate::shop::cart::Cart;", "src/shop/cart.rs"],
    ["a Java class", "src/App.java", "import com.shop.Cart;", "src/main/java/com/shop/Cart.java"],
  ])("follows %s", (_name, path, content, target) => {
    expect(linksOf(path, content, [target, "other/unrelated.ts"])).toEqual([target]);
  });

  it("doesn't take a package for a file with the same name", () => {
    expect(linksOf("src/a.ts", 'import React from "react";', ["src/vendor/react.ts"])).toEqual([]);
  });
});
