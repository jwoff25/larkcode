import { describe, expect, it } from "vitest";
import { unusedSupport } from "./support-usage.js";

describe("unusedSupport", () => {
  it("finds new types, enums and SCREAMING_CASE constants that no code in the chunk uses", () => {
    const types = [
      "export enum RoomStatus { WAITING = 'WAITING' }",
      "export interface Room { status: RoomStatus }",
      "export type Side = 'A' | 'B';",
      "export const MAX_ROOMS = 10;",
      "export const createRoom = () => ({});",
      "export function joinRoom() {}",
    ].join("\n");
    const index = 'export * from "./types";\nexport { Side } from "./types";\n';

    expect(
      unusedSupport([
        { path: "shared/src/types.ts", before: undefined, after: types },
        { path: "shared/src/index.ts", before: undefined, after: index },
      ]),
    ).toEqual([
      { name: "Room", kind: "interface", path: "shared/src/types.ts" },
      { name: "Side", kind: "type", path: "shared/src/types.ts" },
      { name: "MAX_ROOMS", kind: "const", path: "shared/src/types.ts" },
    ]);
  });

  it("accepts support code used by the chunk's code in another file, and ignores what existed and tests", () => {
    const before = "export const OLD_LIMIT = 1;\n";
    const after = `${before}export const MAX_ROOMS = 10;\nexport type Side = 'A' | 'B';\n`;
    const server = 'import { MAX_ROOMS } from "./limits";\nexport const canOpen = (n: number) => n < MAX_ROOMS;\n';
    const test = 'import type { Side } from "../limits";\nconst side: Side = "A";\n';

    expect(
      unusedSupport([
        { path: "src/limits.ts", before, after },
        { path: "src/server.ts", before: undefined, after: server },
        { path: "src/__tests__/limits.test.ts", before: undefined, after: test },
        { path: "README.md", before: undefined, after: "export type Docs = 1" },
      ]),
    ).toEqual([{ name: "Side", kind: "type", path: "src/limits.ts" }]);
  });
});
