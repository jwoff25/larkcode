import { setLanguage } from "@larkcode/i18n";
import { scriptedProvider } from "@larkcode/providers/testing";
import { afterEach, describe, expect, it } from "vitest";
import { languageRule, withConversationLanguage } from "./conversation-language.js";
import { conversationLanguage } from "./document-language.js";
import { initHarness } from "./init.js";
import { HarnessStore } from "./store.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
afterEach(() => setLanguage("en"));

/** The system prompt a model gets when `role` asks it something in a project with this conversation language. */
async function systemPromptFor(language: "en" | "ja" | undefined, role: "planner" | "chunker" = "chunker") {
  const root = await tempDir();
  await initHarness(root);
  const store = new HarnessStore(root);
  await store.writeConfig({ ...(await store.readConfig()), ...(language && { language }) });
  const { provider, requests } = scriptedProvider(["ok"]);
  const speaking = withConversationLanguage(provider, role, root);
  await speaking.generateText({ system: "Plan it.", messages: [{ role: "user", content: "hi" }] });
  return { system: requests[0]?.system ?? "", extraTokens: await speaking.capabilities.addedPromptTokens?.() };
}

describe("conversationLanguage", () => {
  it("is the system language unless the project has its own", () => {
    expect(conversationLanguage({})).toBe("en");
    setLanguage("ja");
    expect(conversationLanguage({})).toBe("ja");
    expect(conversationLanguage({ language: "en" })).toBe("en");
  });
});

describe("withConversationLanguage", () => {
  it("adds nothing when everything is in English", async () => {
    expect(await systemPromptFor(undefined)).toEqual({ system: "Plan it.", extraTokens: 0 });
  });

  it("has the model write in the system language when the project sets none", async () => {
    setLanguage("ja");
    const { system, extraTokens } = await systemPromptFor(undefined);
    expect(system).toMatch(/^Plan it\.\n\n# Language\n\nThe user chose Japanese \(日本語\)/);
    expect(system).toContain("comments and doc comments in the code");
    expect(extraTokens).toBeGreaterThan(0);
  });

  it("has the project's own language win over the system language", async () => {
    expect((await systemPromptFor("ja")).system).toContain("Write everything a person reads in Japanese");
    setLanguage("ja");
    expect((await systemPromptFor("en")).system).toContain("Write everything a person reads in English");
  });
});

describe("languageRule", () => {
  it("tells the planner the names on screen, which follow the system language and not the conversation's", () => {
    expect(languageRule("ja", "planner")).not.toContain("own screen");
    setLanguage("ja");
    expect(languageRule("en", "planner")).toContain("LarkCode's own screen is in Japanese");
    expect(languageRule("en", "planner")).toContain("Approve = 承認");
    expect(languageRule("en", "chunker")).not.toContain("own screen");
  });
});
