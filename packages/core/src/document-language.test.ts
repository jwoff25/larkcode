import { setLanguage } from "@larkcode/i18n";
import { scriptedProvider } from "@larkcode/providers/testing";
import { afterEach, describe, expect, it } from "vitest";
import { mockSections } from "./design-code.js";
import { initHarness } from "./init.js";
import { leanDesigns } from "./lean-start.js";
import { withoutCliGuidance } from "./phases.js";
import { withAddition } from "./plan-addition.js";
import { withDecisions } from "./review-outcome.js";
import { renderMocks, renderViews, viewsOf } from "./screen-mocks.js";
import { renderSpec, SpecDraftSchema, writeSpec } from "./spec.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { specDraftFixture, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
afterEach(() => setLanguage("en"));

const draft = SpecDraftSchema.parse(specDraftFixture());

describe("documents in Japanese", () => {
  it("renders the HLD with Japanese headings, and leaves what the model wrote", () => {
    const spec = renderSpec(draft, "count words", [], "ja");
    const headings = spec.split("\n").filter((line) => line.startsWith("## "));
    expect(headings.slice(0, 3)).toEqual(["## 説明", "## 背景", "## 技術スタックの提案"]);
    expect(spec).not.toMatch(/^#+ (Description|Background|Requirements|Architecture|Decisions log)/m);
    expect(spec).toContain("- Words are runs of characters between whitespace.");
  });

  it("writes spec.md in the project's conversation language, also when LarkCode is in English", async () => {
    const root = await tempDir();
    await initHarness(root);
    const store = new HarnessStore(root);
    await store.writeConfig({ ...(await store.readConfig()), language: "ja" });
    const { provider } = scriptedProvider([JSON.stringify({ questions: [] }), JSON.stringify(draft)]);
    await writeSpec(
      root,
      { kind: "request", request: "count words" },
      { providerFor: () => provider, ask: async () => "" },
    );
    expect(await store.readText(HARNESS_FILES.spec)).toContain("\n## 背景\n");
  });

  it("finds the parts of a document in the language it was written in, whatever LarkCode's is", () => {
    const spec = renderSpec(draft, "count words", [], "ja");
    const { designs, heldBack } = leanDesigns({
      spec,
      lld: "## ファイル構成\n\na.ts\n\n## 概要\n\nAll of it.",
      designCode: "",
    });
    expect(designs.spec).not.toContain("## 背景");
    expect(designs.spec).toContain("## 要件");
    expect(designs.lld).toBe("## 概要\n\nAll of it.");
    expect(heldBack.length).toBeGreaterThan(1);

    expect(viewsOf(renderViews(["desktop", "mobile"], "ja"))).toEqual(["desktop", "mobile"]);
  });

  it("finds the mocks under Japanese headings", () => {
    const mock = { screen: "ログイン", views: ["desktop" as const], html: "<p>hi</p>", caption: "最初の画面。" };
    const sections = mockSections(renderMocks([mock, { ...mock, screen: "一覧" }], "ja"));
    expect(sections.map(({ screen }) => screen)).toEqual(["ログイン", "一覧"]);
  });

  it("adds decisions to the log a document has, or starts one in the conversation language", () => {
    expect(withDecisions("# X\n\n## 決定事項\n\n- a\n", "保存", ["JSON にする。"], "ja")).toBe(
      "# X\n\n## 決定事項\n\n- a\n- **「保存」での変更**: JSON にする。\n",
    );
    // The project's language changed after the document was written: one log, not two.
    expect(withDecisions("# X\n\n## 決定事項\n\n- a\n", "Save", ["b"], "en").match(/^## /gm)).toHaveLength(1);
    expect(withDecisions("# X\n", "保存", ["b"], "ja")).toContain("## 決定事項");
  });

  it("puts an addition before the decisions log", () => {
    const added = withAddition("# X\n\n## 決定事項\n\n- a\n", "検索", "本文", {
      request: "検索を追加",
      language: "ja",
    });
    expect(added).toBe("# X\n\n## 追加：検索\n\n> 依頼：検索を追加\n\n本文\n\n## 決定事項\n\n- a\n");
  });
});

describe("withoutCliGuidance in Japanese", () => {
  it("drops the sentences that name a command, and keeps the rest", () => {
    setLanguage("ja");
    expect(
      withoutCliGuidance('計画にチャンクがありません。"larkcode plan --feedback <変更内容>" を実行してください。'),
    ).toBe("計画にチャンクがありません。");
    expect(withoutCliGuidance("計画はすでに作成されています。変更するには --feedback を付けてください。")).toBe(
      "計画はすでに作成されています。",
    );
  });
});
