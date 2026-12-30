import { describe, expect, it } from "vitest";
import { lockUpdatingInstall } from "./frozen-install.js";

describe("lockUpdatingInstall", () => {
  it.each([
    ["npm ci --no-audit", "npm install --no-audit"],
    ["bun ci", "bun install"],
    ["pnpm install --frozen-lockfile", "pnpm install --no-frozen-lockfile"],
    ["corepack pnpm i --frozen-lockfile", "corepack pnpm i --no-frozen-lockfile"],
    ["yarn install --immutable", "yarn install --no-immutable"],
    ["yarn --frozen-lockfile", "yarn"],
    ["uv sync --locked", "uv sync"],
  ])("lets %s update the lockfile", (command, updating) => {
    expect(lockUpdatingInstall(command.split(" "))?.join(" ")).toBe(updating);
  });

  it("leaves an install that already may, or another command, alone", () => {
    expect(lockUpdatingInstall(["npm", "install"])).toBeUndefined();
    expect(lockUpdatingInstall(["make", "setup"])).toBeUndefined();
  });
});
