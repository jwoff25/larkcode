import { describe, expect, it } from "vitest";
import {
  combineUiKinds,
  specHasDesignDirection,
  UI_SKILLS,
  uiKindOfFiles,
  uiKindOfText,
  uiSkillsFor,
} from "./ui-skills.js";

describe("uiKindOfText", () => {
  it("finds web, native and general UI work by its words", () => {
    expect(uiKindOfText("I want to build a simple website where two users debate")).toBe("web");
    expect(uiKindOfText("Add a settings page to the React app")).toBe("web");
    expect(uiKindOfText("An iPhone app for tracking habits")).toBe("native");
    expect(uiKindOfText("Make the dashboard look better")).toBe("web");
  });

  it("finds none in work without a user interface", () => {
    expect(uiKindOfText("Add a --json flag to the count command")).toBeUndefined();
    expect(uiKindOfText("The worker should react to queue events")).toBeUndefined();
    expect(uiKindOfText("Transform the CSV rows into records")).toBeUndefined();
  });
});

describe("uiKindOfFiles", () => {
  it("judges by extension, web first", () => {
    expect(uiKindOfFiles(["server/index.js", "client/src/App.jsx"])).toBe("web");
    expect(uiKindOfFiles(["Sources/App/ContentView.swift"])).toBe("native");
    expect(uiKindOfFiles(["src/count.ts", "README.md"])).toBeUndefined();
  });
});

describe("combineUiKinds and uiSkillsFor", () => {
  it("prefers web, and gives the web rules only to web work", () => {
    expect(combineUiKinds(undefined, "native", "web")).toBe("web");
    expect(combineUiKinds(undefined, "native")).toBe("native");
    expect(uiSkillsFor("web")).toEqual([
      "ui-design-fundamentals",
      "frontend-design",
      "web-interface-guidelines",
      "design-system-setup",
      "svg-illustration",
    ]);
    expect(uiSkillsFor("native")).toEqual(["ui-design-fundamentals", "frontend-design"]);
    expect(uiSkillsFor(undefined)).toEqual([]);
  });
});

describe("specHasDesignDirection", () => {
  it("looks for the heading on a line of its own", () => {
    expect(specHasDesignDirection("# T\n\n## Design direction\n\nInk.")).toBe(true);
    expect(specHasDesignDirection("# T\n\nNo ## Design direction here.")).toBe(false);
  });
});

describe("terminal interfaces", () => {
  it("get the design skills, but plain command-line tools don't", () => {
    expect(uiKindOfText("a terminal dashboard with ASCII art")).toBe("terminal");
    expect(uiKindOfText("a TUI for my notes")).toBe("terminal");
    expect(uiSkillsFor("terminal")).toEqual([...UI_SKILLS]);
    expect(uiKindOfText("a command-line tool that counts words")).toBeUndefined();
  });
});
