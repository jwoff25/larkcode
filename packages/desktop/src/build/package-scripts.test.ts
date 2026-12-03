import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const packageJson = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
const PackageSchema = z.object({
  scripts: z.record(z.string(), z.string()),
  devDependencies: z.record(z.string(), z.string()),
});

async function desktopPackage() {
  return PackageSchema.parse(JSON.parse(await readFile(packageJson, "utf8")));
}

describe("the desktop package scripts", () => {
  // Electron 45 has no install script: its binary downloads the first time something requires the electron package.
  // electron-vite only reads the path file the download writes, so after a fresh `pnpm install` it fails with
  // "Electron uninstall" unless the binary is fetched first. install-electron does nothing when it is already there.
  it.each(["dev", "start"])("%s downloads the Electron binary before electron-vite runs", async (name) => {
    const { scripts, devDependencies } = await desktopPackage();
    expect(scripts[name]).toMatch(/^install-electron && electron-vite /);
    expect(devDependencies.electron).toBeDefined();
  });
});
