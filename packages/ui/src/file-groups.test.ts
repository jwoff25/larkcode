import { describe, expect, it } from "vitest";
import { groupChangedFiles } from "./file-groups.js";

const shape = (paths: string[], tests = [] as Parameters<typeof groupChangedFiles>[1]) =>
  groupChangedFiles(paths, tests).map((g) => [g.label, g.files.map((f) => f.name)]);

describe("groupChangedFiles", () => {
  it("groups files by folder, names each folder once, and leaves off the folders they all share", () => {
    expect(
      shape([
        "src/components/ChatColumn.tsx",
        "src/components/DebateStage.tsx",
        "src/lib/config.ts",
        "src/lib/realtime/events.ts",
        "src/lib/realtime/server.ts",
        "src/lib/rooms/engine.ts",
        "src/lib/rooms/store.ts",
        "src/lib/rules/types.ts",
        "src/test/realtime/chat.test.ts",
      ]),
    ).toEqual([
      ["components", ["ChatColumn.tsx", "DebateStage.tsx"]],
      ["lib", ["config.ts"]],
      // The test's folder mirrors the code's, so it joins it.
      ["lib/realtime", ["events.ts", "server.ts", "chat.test.ts"]],
      ["lib/rooms", ["engine.ts", "store.ts"]],
      ["lib/rules", ["types.ts"]],
    ]);
  });

  it("puts a test with the code its unit tests say it checks, and remembers where it lives", () => {
    const groups = groupChangedFiles(
      ["src/rooms/store.ts", "tests/store-spec.ts", "src/rules/types.ts"],
      [
        {
          file: "tests/store-spec.ts",
          range: { startLine: 1, endLine: 4 },
          name: "keeps rooms",
          covers: { file: "src/rooms/store.ts", name: "RoomStore", range: null },
        },
      ],
    );
    expect(groups.map((g) => [g.label, g.files.map((f) => f.name)])).toEqual([
      ["rooms", ["store.ts", "store-spec.ts"]],
      ["rules", ["types.ts"]],
    ]);
    expect(groups[0]?.files[1]?.from).toBe("tests");
    expect(groups[0]?.files[0]?.from).toBeUndefined();
  });

  it("keeps a test on its own when no code folder fits it, and puts code before tests", () => {
    expect(shape(["e2e/login.test.ts", "src/a.test.ts", "src/a.ts"])).toEqual([
      ["e2e", ["login.test.ts"]],
      ["src", ["a.ts", "a.test.ts"]],
    ]);
  });

  it("names the root, and keeps the name of a folder the other groups sit inside", () => {
    expect(shape(["package.json", "src/index.ts"])).toEqual([
      ["", ["package.json"]],
      ["src", ["index.ts"]],
    ]);
    expect(shape(["src/a.ts", "src/b/c.ts"])).toEqual([
      ["src", ["a.ts"]],
      ["src/b", ["c.ts"]],
    ]);
    expect(shape(["src/lib/a.ts", "src/lib/b.ts"])).toEqual([["src/lib", ["a.ts", "b.ts"]]]);
  });
});
