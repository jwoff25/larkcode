import { describe, expect, it } from "vitest";
import { dependencyFolders, isInFolders } from "./dependency-folders.js";

/** A `FolderReader` over a fixed listing of each folder's names. */
function folders(listing: Record<string, string[]>) {
  return async (folder: string) => listing[folder] ?? [];
}

describe("dependencyFolders", () => {
  it("finds installed packages, caches and build output of many languages, at any depth", async () => {
    const untracked = [
      "node_modules/react/index.js",
      "client/node_modules/vite/package.json",
      "app/__pycache__/main.cpython-312.pyc",
      "env/pyvenv.cfg",
      "env/lib/python3.12/site-packages/x.py",
      "ios/Pods/Manifest.lock",
      "android/.gradle/8.0/checksums.lock",
      "web/.next/build-manifest.json",
      "pkg.egg-info/PKG-INFO",
      "cache/CACHEDIR.TAG",
      "cache/data",
      "src/main.py",
    ];
    expect(await dependencyFolders(untracked, folders({}))).toEqual([
      "android/.gradle",
      "app/__pycache__",
      "cache",
      "client/node_modules",
      "env",
      "ios/Pods",
      "node_modules",
      "pkg.egg-info",
      "web/.next",
    ]);
  });

  it("counts common names such as target, build and bin only beside the tool's manifest", async () => {
    const untracked = [
      "target/debug/app",
      "build/icon.png",
      "android/build/outputs/app.apk",
      "api/bin/Debug/api.dll",
      "api/obj/project.assets.json",
      "scripts/bin/run.sh",
      "vendor/autoload.php",
    ];
    const listing = {
      "": ["Cargo.toml", "composer.json", "build", "target", "vendor"],
      android: ["build.gradle", "build"],
      api: ["Api.csproj", "bin", "obj"],
      scripts: ["bin"],
    };
    expect(await dependencyFolders(untracked, folders(listing))).toEqual([
      "android/build",
      "api/bin",
      "api/obj",
      "target",
      "vendor",
    ]);
  });

  it("lists only the top-most folder and leaves the user's own files alone", async () => {
    const untracked = ["node_modules/a/node_modules/b/index.js", "src/app.ts", "README.md"];
    expect(await dependencyFolders(untracked, folders({}))).toEqual(["node_modules"]);
    expect(await dependencyFolders(["src/app.ts", "docs/build/notes.md"], folders({}))).toEqual([]);
  });
});

describe("isInFolders", () => {
  it("matches a folder and what is inside it, not a sibling with a longer name", () => {
    expect(isInFolders("node_modules/a.js", ["node_modules"])).toBe(true);
    expect(isInFolders("node_modules", ["node_modules"])).toBe(true);
    expect(isInFolders("node_modules_backup/a.js", ["node_modules"])).toBe(false);
  });
});
