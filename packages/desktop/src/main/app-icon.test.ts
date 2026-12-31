import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { sourceRunIconPath } from "./app-icon.js";

describe("sourceRunIconPath", () => {
  const mainDir = pathToFileURL(`${resolve("/repo/packages/desktop/out/main")}/`);

  it("points at build/icon.png when running from source", () => {
    expect(sourceRunIconPath(false, mainDir, () => true)).toBe(resolve("/repo/packages/desktop/build/icon.png"));
  });

  it("leaves a packaged app's icon to the installer", () => {
    expect(sourceRunIconPath(true, mainDir, () => true)).toBeUndefined();
  });

  it("gives up quietly when the icon file is missing", () => {
    expect(sourceRunIconPath(false, mainDir, () => false)).toBeUndefined();
  });

  it("finds the real icon from this package's out/main folder", () => {
    const realMainDir = new URL("../../out/main/", import.meta.url);
    const path = sourceRunIconPath(false, realMainDir);
    expect(path && existsSync(path)).toBe(true);
  });
});
