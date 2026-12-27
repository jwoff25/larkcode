import { describe, expect, it } from "vitest";
import { harnessView, planChunk } from "../test-fixtures.js";
import { parseSlashCommand, suggestSlashCommands } from "./slash-commands.js";

const idle = harnessView({ phase: "SPEC", presented: null, chunkId: null, request: null, quiz: null });
const deciding = harnessView({ phase: "AWAIT_DECISION" });
const names = (...args: Parameters<typeof suggestSlashCommands>) => suggestSlashCommands(...args).map((c) => c.name);

describe("suggestSlashCommands", () => {
  it("lists what can run now after a slash, and narrows as a name is typed", () => {
    expect(names("/", idle, false)).toContain("compact");
    expect(names("/", idle, false)).not.toContain("approve");
    expect(names("/", deciding, false)).toEqual(expect.arrayContaining(["approve", "reject", "back", "new"]));
    expect(names("/co", idle, false)).toEqual(["compact", "context", "code", "settings"]);
    expect(names("/MOD", idle, false)).toEqual(["settings"]);
  });

  it("lists nothing for a message, a path or a command with its argument", () => {
    for (const text of ["", "fix a/b", "/usr/bin", "/compact the", "/zzz"])
      expect(names(text, idle, false)).toEqual([]);
  });

  it("offers only what can run or wait while LarkCode works, and nothing that writes in Explain mode", () => {
    const busy = names("/", deciding, true);
    expect(busy).toEqual(expect.arrayContaining(["compact", "clear", "stop", "settings"]));
    expect(busy).not.toContain("approve");
    expect(busy).not.toContain("plan");
    const reading = names("/", { ...deciding, chatMode: "explain" }, false);
    expect(reading).toEqual(expect.arrayContaining(["compact", "code"]));
    expect(reading).not.toContain("approve");
    expect(reading).not.toContain("new");
  });
});

describe("parseSlashCommand", () => {
  const parse = (text: string, harness = idle, isBusy = false) => parseSlashCommand(text, harness, isBusy);

  it("reads a command, its other names and its argument", () => {
    expect(parse("/compact")).toMatchObject({ command: { name: "compact" }, argument: "" });
    expect(parse("/Compact keep the API\nnames ")).toMatchObject({
      command: { name: "compact" },
      argument: "keep the API\nnames",
    });
    expect(parse("/model")).toMatchObject({ command: { name: "settings" } });
  });

  it("leaves ordinary messages alone, also those that start with a slash", () => {
    for (const text of ["compact", "/usr/bin/env fails", "/tmp is full", "/settings page is broken", "/ hello"]) {
      expect(parse(text)).toBeUndefined();
    }
  });

  it("says why a command can't run", () => {
    expect(parse("/compcat")).toEqual({ problem: "There's no /compcat command. Type / to see them all." });
    expect(parse("/approve")).toEqual({ problem: "/approve doesn't apply at this step." });
    expect(parse("/approve", deciding, true)).toEqual({ problem: "/approve has to wait until LarkCode is free." });
    expect(parse("/back", { ...deciding, chatMode: "explain" })).toEqual({
      problem: expect.stringContaining("Explain mode"),
    });
    expect(parse("/stop")).toEqual({ problem: "/stop has nothing to stop." });
  });

  it("moves on from an approved chunk with /next, not /approve", () => {
    const chunk = { ...planChunk("001"), status: "approved" as const };
    const revisiting = harnessView({
      phase: "AWAIT_DECISION",
      chunkId: chunk.id,
      plan: { ...deciding.plan, chunks: [chunk] },
    });

    expect(parse("/next", revisiting)).toMatchObject({ command: { effect: { type: "action", id: "approve" } } });
    expect(parse("/approve", revisiting)).toEqual({ problem: "/approve doesn't apply at this step." });
  });

  it("holds /approve back while gated manual tests are unchecked", () => {
    const verifying = harnessView({
      phase: "VERIFY",
      manualTests: {
        mode: "gated",
        note: null,
        prerequisites: [],
        testData: [],
        isWritten: false,
        tests: [],
      },
    });

    expect(parse("/approve", verifying)).toHaveProperty("problem");
    expect(parse("/skip-tests", verifying)).toHaveProperty("problem");
    expect(parse("/tests", verifying)).toHaveProperty("command");
  });
});
