import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ProviderRequestError } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { DesignSystemSchema } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { withActivity } from "./activity.js";
import { DESIGN_CODE_RULE } from "./design-code.js";
import { designDirectionOf, viewportsFor } from "./design-review.js";
import { DESKTOP_VIEWPORT, MOBILE_VIEWPORT, type PageAudit, type PageRenderer } from "./page-audit.js";
import { renderMocks } from "./screen-mocks.js";
import { HARNESS_FILES } from "./store.js";
import {
  explanationReply,
  filesReply,
  item,
  justInTimeProject,
  LLD_DESIGN,
  logicReply,
  outlined,
  presentChunk,
  skippingExplore,
  textStyle,
} from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const SYSTEM = DesignSystemSchema.parse({
  kit: "plain CSS: tokens as custom properties in one stylesheet",
  colors: [
    { name: "Paper", hex: "#ffffff", role: "background" },
    { name: "Ink", hex: "#1f2937", role: "text" },
    { name: "Lark", hex: "#b45309", role: "primary" },
  ],
  fonts: { heading: "Inter", body: "Inter", mono: null },
  typeScale: [14, 16, 20, 28],
  spacing: [4, 8, 16, 24],
  radius: [6],
});

const AUDIT: PageAudit = {
  width: 390,
  scrollWidth: 390,
  textLength: 40,
  mediaCount: 0,
  lowContrast: [],
  smallTargets: [],
  imagesWithoutAlt: 0,
  colors: { "#ffffff": 3, "#1f2937": 2 },
  fonts: { Inter: 3 },
  fontSizes: { "16": 3 },
  radii: {},
  spacings: { "16": 2 },
  texts: [],
};

const SPEC_DESIGN =
  "## Design direction\n\nCalm and paper-like.\n\n### Design system\n\n**Kit:** plain CSS\n\n## Architecture\n";

describe("designDirectionOf", () => {
  it("takes the design direction section, up to the next section", () => {
    expect(designDirectionOf(`# T\n\n${SPEC_DESIGN}`)).toBe(
      "Calm and paper-like.\n\n### Design system\n\n**Kit:** plain CSS",
    );
    expect(designDirectionOf("# T\n\n## Architecture\n")).toBe("");
  });
});

describe("viewportsFor", () => {
  it("checks phones too, except for desktop apps", () => {
    expect(viewportsFor("A web app for teachers")).toEqual([DESKTOP_VIEWPORT, MOBILE_VIEWPORT]);
    expect(viewportsFor("Built with Electron")).toEqual([DESKTOP_VIEWPORT]);
    expect(viewportsFor("Move the lamps, also on tablets")).toHaveLength(3);
  });

  it("checks the views the HLD lists, whatever kind of app it is", () => {
    const names = (spec: string) => viewportsFor(spec).map((viewport) => viewport.name);
    expect(names("**Views:** desktop, tablet, mobile")).toEqual(["desktop", "tablet", "mobile"]);
    expect(names("A web app.\n\n**Views:** desktop\n")).toEqual(["desktop"]);
    expect(names("**Views:** terminal")).toEqual(["desktop", "mobile"]);
  });
});

/** A just-in-time project whose first chunk writes the page `index.html`, with a design in its HLD. */
async function uiProject(
  detail = "score page",
  pageAtStart?: string,
): Promise<{ root: string; store: Awaited<ReturnType<typeof justInTimeProject>>["store"] }> {
  const dir = await tempDir();
  if (pageAtStart !== undefined) await writeFile(join(dir, "index.html"), pageAtStart);
  const project = await justInTimeProject(dir, {
    design: LLD_DESIGN,
    chunks: [outlined("001", ["index.html"], [item(detail, "index.html")])],
  });
  const spec = await project.store.readText(HARNESS_FILES.spec);
  await project.store.writeText(HARNESS_FILES.spec, spec.replace("## Architecture", SPEC_DESIGN));
  await project.store.writeDesign({ system: SYSTEM, references: [] });
  // Only the design review is under test here.
  await project.store.writeConfig({
    ...(await project.store.readConfig()),
    chunks: { loop: true, review: false, lean: false },
  });
  return project;
}

/** A renderer that serves each audit in turn, and records the URLs it opened. */
function renderer(audits: Partial<PageAudit>[]): PageRenderer & { urls: string[]; folders: (string | undefined)[] } {
  const urls: string[] = [];
  const folders: (string | undefined)[] = [];
  return {
    urls,
    folders,
    capture: async (url, { viewports, folder }) => {
      urls.push(url);
      folders.push(folder);
      const audit = { ...AUDIT, ...audits.shift() };
      return viewports.map((viewport) => ({
        viewport,
        screenshot: { mediaType: "image/png", data: viewport.name },
        audit: { ...audit, width: viewport.width },
        consoleErrors: [],
      }));
    },
  };
}

const PAGE_V1 = '<main style="color: #1f2937">Score <span style="color: #3b82f6">7</span></main>\n';
const PAGE_V2 = '<main style="color: #1f2937">Score <strong style="color: #b45309">7</strong></main>\n';

describe("the design review of a just-in-time UI chunk", () => {
  it("screenshots the page, sends what the checks and the reviewer found back once, and keeps the fix", async () => {
    const { root } = await uiProject();
    const chunker = scriptedProvider([
      JSON.stringify(filesReply({ "index.html": PAGE_V1 })),
      JSON.stringify(filesReply({ "index.html": PAGE_V2 })),
    ]);
    const planner = scriptedProvider([
      JSON.stringify({
        summary: "A plain score page; the score doesn't stand out.",
        problems: [
          { where: "the score", problem: "It is body-sized.", fix: "Set it at 28px in Lark.", severity: "major" },
          { where: "the margin", problem: "Slightly tight.", fix: "Use 24px.", severity: "minor" },
        ],
      }),
    ]);
    const explainer = scriptedProvider([explanationReply("index.html", 1, false)]);
    const page = renderer([
      {
        lowContrast: [
          { element: "span", text: "7", color: "#3b82f6", background: "#ffffff", ratio: 3.68, needed: 4.5 },
        ],
      },
    ]);

    await presentChunk(root, {
      providerFor: (role) =>
        role === "explainer"
          ? explainer.provider
          : skippingExplore(role === "planner" ? planner.provider : chunker.provider),
      env: process.env,
      renderPage: page,
    });

    expect(await readFile(join(root, "index.html"), "utf8")).toBe(PAGE_V2);
    expect(page.urls).toHaveLength(1);
    expect(page.urls[0]).toMatch(/^file:.*\/index\.html$/);
    // The page may load files of the project it was opened in, and no others.
    expect(pathToFileURL(join(page.folders[0] ?? "", "index.html")).href).toBe(page.urls[0]);
    const review = planner.requests[0];
    expect(review?.messages[0]?.images?.map((image) => image.data)).toEqual(["desktop", "mobile"]);
    expect(review?.messages[0]?.content).toContain("Calm and paper-like.");
    expect(review?.system).toContain("A screen or part that a later chunk removes or replaces only has to stay usable");
    const fix = chunker.requests[1]?.messages.at(-1)?.content ?? "";
    expect(fix).toContain("index.html uses colours that aren't in the design system's palette: #3b82f6.");
    expect(fix).toContain("Text is too faint to read at the mobile width (390px)");
    expect(fix).toContain("Design review, the score: It is body-sized. Fix: Set it at 28px in Lark.");
    expect(fix).not.toContain("Slightly tight");
  });

  it("checks only the code without a page renderer, and stays out of the way when all is well", async () => {
    const { root } = await uiProject();
    const chunker = scriptedProvider([JSON.stringify(filesReply({ "index.html": PAGE_V2 }))]);
    const explainer = scriptedProvider([explanationReply("index.html", 1, false)]);

    await presentChunk(root, {
      providerFor: (role) => (role === "explainer" ? explainer.provider : skippingExplore(chunker.provider)),
      env: process.env,
    });

    expect(chunker.requests).toHaveLength(1);
    expect(await readFile(join(root, "index.html"), "utf8")).toBe(PAGE_V2);
  });

  it("is skipped when the design review is turned off", async () => {
    const { root, store } = await uiProject();
    await store.writeConfig({ ...(await store.readConfig()), design: { review: false } });
    const chunker = scriptedProvider([JSON.stringify(filesReply({ "index.html": PAGE_V1 }))]);
    const explainer = scriptedProvider([explanationReply("index.html", 1, false)]);
    const page = renderer([]);

    await presentChunk(root, {
      providerFor: (role) => (role === "explainer" ? explainer.provider : skippingExplore(chunker.provider)),
      env: process.env,
      renderPage: page,
    });

    expect(page.urls).toEqual([]);
    expect(await readFile(join(root, "index.html"), "utf8")).toBe(PAGE_V1);
  });

  it("measures the page against the HLD's mock without the reviewer, and again after the fix", async () => {
    const { root, store } = await uiProject();
    await store.writeConfig({ ...(await store.readConfig()), design: { review: false } });
    const mock = renderMocks([{ screen: "Score", views: ["desktop"], caption: "The score.", html: PAGE_V2 }]);
    const spec = await store.readText(HARNESS_FILES.spec);
    await store.writeText(HARNESS_FILES.spec, spec.replace("## Architecture", `${mock}\n\n## Architecture`));
    const versions = ["9px", "12px", "16px"].map((size) => `<main style="font-size: ${size}">Score</main>\n`);
    const chunker = scriptedProvider(versions.map((page) => JSON.stringify(filesReply({ "index.html": page }))));
    const explainer = scriptedProvider([explanationReply("index.html", 1, false)]);
    const texts = (size: number) => ["Score", "Home team", "Away team"].map((text) => textStyle({ text, size }));
    const page = renderer([{ texts: texts(9) }, { texts: texts(16) }, { texts: texts(12) }]);

    await presentChunk(root, {
      providerFor: (role) => {
        if (role === "planner") throw new Error("the planner shouldn't be used");
        return role === "explainer" ? explainer.provider : skippingExplore(chunker.provider);
      },
      env: process.env,
      renderPage: page,
    });

    expect(chunker.requests).toHaveLength(3);
    expect(chunker.requests[0]?.messages[0]?.content).toContain(
      `${DESIGN_CODE_RULE}\n\nThe design code:\n\n### Mock 1`,
    );
    expect(chunker.requests[1]?.messages.at(-1)?.content).toContain("font size is 9px, should be 16px");
    expect(chunker.requests[2]?.messages.at(-1)?.content).toContain("font size is 12px, should be 16px");
    expect(await readFile(join(root, "index.html"), "utf8")).toBe(versions[2]);
  });

  it.each([
    { keep: "after", bugs: 0, kept: 2 },
    { keep: "before", bugs: 0, kept: 1 },
    { keep: "before then after", bugs: 0, kept: 3 },
    { keep: "before", bugs: 1, kept: 2 },
    { keep: "before then after", bugs: 1, kept: 3 },
  ])(
    "with a lean start, fixes both reviews' findings at once, looks again, and keeps the page $keep the last fix ($bugs bugs left)",
    async ({ keep, bugs, kept }) => {
      const { root, store } = await uiProject();
      await store.writeConfig({ ...(await store.readConfig()), chunks: { loop: true, review: true, lean: true } });
      const mock = renderMocks([{ screen: "Score", views: ["desktop"], caption: "The score.", html: PAGE_V2 }]);
      const spec = await store.readText(HARNESS_FILES.spec);
      await store.writeText(HARNESS_FILES.spec, spec.replace("## Architecture", `${mock}\n\n## Architecture`));
      const versions = ["1", "2", "3", "4"].map((n) => `<main>Score ${n}</main>\n`);
      const chunker = scriptedProvider(versions.map((page) => JSON.stringify(filesReply({ "index.html": page }))));
      // Once ahead, while the first version is reviewed, and once for the last one.
      const explanation = explanationReply("index.html", 1, false);
      const explainer = scriptedProvider([explanation, explanation]);
      const problem = (where: string, severity: string) => ({
        where,
        problem: "It is off.",
        fix: "Move it.",
        severity,
      });
      const compared: string[] = [];
      const verdicts = keep.split(" then ");
      const looks = [[problem("the margin", "minor")], [problem("the lamp", "major"), problem("the shadow", "minor")]];
      const reviewed: string[] = [];
      const planner = scriptedProvider([]);
      planner.provider.generateText = async (request) => {
        if (request.json?.name === "design_compare") {
          compared.push(request.messages[0]?.content ?? "");
          return {
            text: JSON.stringify({
              widths: [],
              keep: verdicts.shift() ?? keep,
              spoiled: ["The lamp is gone."],
              stillWrong: ["No floor on the phone."],
            }),
            usage: {},
            finishReason: "stop",
            warnings: [],
          };
        }
        const isLogic = request.json?.name === "logic_review";
        const content = request.messages[0]?.content ?? "";
        const isSecondLook = content.includes("This is your second look.");
        reviewed.push(isLogic ? `logic${isSecondLook ? " again" : ""}` : content);
        const bug = { kind: "missing", file: "index.html", quote: "", problem: "No total.", evidence: "the intent" };
        const text = isLogic
          ? logicReply(request, isSecondLook && bugs === 0 ? [] : [bug])
          : JSON.stringify({ widths: [], summary: "Fine.", problems: looks.shift() ?? [] });
        return { text, usage: {}, finishReason: "stop", warnings: [] };
      };
      const at = (y: number) => ({
        texts: ["Score", "Home team", "Away team"].map((text) => textStyle({ text })),
        places: ["Score", "Home team", "Away team"].map((label, i) => ({
          ...{ key: `text|${label}`, label, x: 0, y: i === 0 ? y : i * 300, width: 50, height: 20, isSized: false },
        })),
      });
      // The page, its mock, and the page after each fix.
      const page = renderer([at(90), at(10), at(10), at(10), at(10)]);

      const notes: string[] = [];
      await withActivity(
        (activity) => activity.isNote && notes.push(activity.message),
        () =>
          presentChunk(root, {
            providerFor: (role) =>
              role === "explainer"
                ? explainer.provider
                : skippingExplore(role === "planner" ? planner.provider : chunker.provider),
            env: process.env,
            renderPage: page,
          }),
      );

      expect(notes.some((note) => note.includes("- No floor on the phone."))).toBe(keep !== "before");
      expect(chunker.requests).toHaveLength(keep === "after" ? 3 : 4);
      if (keep !== "after") expect(chunker.requests[3]?.messages.at(-1)?.content).toContain("worse: The lamp is gone.");
      const [first, second] = chunker.requests.slice(1).map((request) => request.messages.at(-1)?.content);
      for (const found of ["No total.", "80px too low", "the margin: It is off."]) expect(first).toContain(found);
      expect(second).toContain("the lamp: It is off.");
      expect(second).toContain("This is the last round");
      expect(second).not.toContain("the shadow");
      expect(reviewed.filter((review) => review.startsWith("logic"))).toEqual(["logic", "logic again"]);
      const secondLook = reviewed.filter((review) => !review.startsWith("logic")).at(-1);
      expect(secondLook).toContain("This is your second look.");
      expect(secondLook).toContain("the margin: It is off.");
      expect(await readFile(join(root, "index.html"), "utf8")).toBe(versions[kept]);
      expect(compared).toHaveLength(keep !== "after" ? 2 : 1);
      expect(compared[0]).toContain("After the changes, at the mobile width (390px)");
    },
  );

  it("opens the states the first page doesn't show on a throwaway page, looks again only at what it sent back, and never delivers it", async () => {
    const { root, store } = await uiProject();
    await writeFile(join(root, "index.html"), "<main>Home</main>\n");
    await writeFile(join(root, "game.js"), "// nothing yet\n");
    const plan = await store.readPlan();
    await store.writePlan({ chunks: plan.chunks.map((chunk) => ({ ...chunk, files: ["index.html", "game.js"] })) });
    await store.writeConfig({ ...(await store.readConfig()), chunks: { loop: true, review: false, lean: true } });
    const chunker = scriptedProvider([
      JSON.stringify(filesReply({ "game.js": "// Live debate\n" })),
      JSON.stringify(filesReply({ "game.js": "// Live debate, wider\n" })),
    ]);
    const preview = (content: string) => ({
      preview: {
        files: [{ path: "larkcode-preview.html", content }],
        states: [{ name: "live debate", path: "larkcode-preview.html?state=live" }],
      },
    });
    const previews = [preview("<main></main>"), preview("<main>Live stage</main>")];
    const problems = [[{ where: "the stage", problem: "Too narrow.", fix: "Widen it.", severity: "major" }], []];
    const asked: { name: string; content: string }[] = [];
    const planner = scriptedProvider([]);
    planner.provider.generateText = async (request) => {
      const name = request.json?.name ?? "";
      asked.push({ name, content: request.messages[0]?.content ?? "" });
      const reply =
        name === "state_preview"
          ? previews.shift()
          : { widths: [], summary: "Looked.", problems: problems.shift() ?? [] };
      return { text: JSON.stringify(reply), usage: {}, finishReason: "stop", warnings: [] };
    };
    const explanation = explanationReply("game.js", 1, false);
    const urls: string[] = [];
    // Shows the text of whichever file is opened.
    const page: PageRenderer = {
      capture: async (url, { viewports }) => {
        urls.push(url);
        const { pathname } = new URL(url);
        const text = /<main>(.*)<\/main>/.exec(await readFile(fileURLToPath(`file://${pathname}`), "utf8"))?.[1] ?? "";
        return viewports.map((viewport) => ({
          viewport,
          screenshot: { mediaType: "image/png", data: text },
          audit: { ...AUDIT, width: viewport.width, texts: text === "" ? [] : [textStyle({ text })] },
          consoleErrors: text === "" ? ["stage is not defined"] : [],
        }));
      },
    };

    await presentChunk(root, {
      providerFor: (role) =>
        role === "explainer"
          ? scriptedProvider([explanation, explanation]).provider
          : skippingExplore(role === "planner" ? planner.provider : chunker.provider),
      env: process.env,
      renderPage: page,
    });

    const named = (name: string) => asked.filter((request) => request.name === name).map(({ content }) => content);
    expect(named("state_preview")).toHaveLength(2);
    expect(named("state_preview")[1]).toContain("- stage is not defined");
    expect(named("design_review")).toHaveLength(2);
    expect(named("design_review")[1]).toContain("Report the ones that are still wrong; nothing else.");
    expect(named("design_compare")).toHaveLength(0);
    expect(named("design_review")[0]).toContain("1. Screenshot of the state “live debate”, opened on its own");
    expect(named("design_review")[0]).not.toContain("The page before this chunk");
    expect(chunker.requests.at(-1)?.messages.at(-1)?.content).toContain("the stage: Too narrow.");
    expect(urls.filter((url) => url.endsWith("larkcode-preview.html?state=live"))).toHaveLength(3);
    expect(await readFile(join(root, "game.js"), "utf8")).toBe("// Live debate, wider\n");
    await expect(readFile(join(root, "larkcode-preview.html"))).rejects.toThrow();
  });

  /** A chunk behind a match, whose review opens a page made for it, and what the chunker is asked after the review. */
  async function reviewedOnMadeUpPage(problems: object[], fix?: string) {
    const { root, store } = await uiProject();
    await writeFile(join(root, "index.html"), "<main>Home</main>\n");
    await writeFile(join(root, "game.js"), "// nothing yet\n");
    const plan = await store.readPlan();
    await store.writePlan({ chunks: plan.chunks.map((chunk) => ({ ...chunk, files: ["index.html", "game.js"] })) });
    await store.writeConfig({ ...(await store.readConfig()), chunks: { loop: true, review: false, lean: true } });
    const written = "// Live debate\n";
    const chunker = scriptedProvider([
      JSON.stringify(filesReply({ "game.js": written })),
      JSON.stringify(filesReply({ "game.js": fix ?? written })),
    ]);
    const planner = scriptedProvider([]);
    let reviews = 0;
    planner.provider.generateText = async (request) => {
      const isPreview = request.json?.name === "state_preview";
      if (!isPreview) reviews += 1;
      const preview = {
        files: [{ path: "larkcode-preview.html", content: "<main>Live stage</main>" }],
        states: [{ name: "live debate", path: "larkcode-preview.html" }],
      };
      const reply = isPreview ? { preview } : { widths: [], summary: "Looked.", problems };
      return { text: JSON.stringify(reply), usage: {}, finishReason: "stop", warnings: [] };
    };
    const page: PageRenderer = {
      capture: async (url, { viewports }) =>
        viewports.map((viewport) => {
          const isMadeUp = url.includes("larkcode-preview");
          return {
            viewport,
            screenshot: { mediaType: "image/png", data: url },
            audit: { ...AUDIT, texts: [textStyle({ text: isMadeUp ? "Live stage" : "Home" })] },
            consoleErrors: isMadeUp ? ["A tree hydrated but some attributes didn't match"] : [],
          };
        }),
    };
    const notes: string[] = [];
    const explanation = explanationReply("game.js", 1, false);
    await withActivity(
      ({ message }) => void notes.push(message),
      () =>
        presentChunk(root, {
          providerFor: (role) =>
            role === "explainer"
              ? scriptedProvider([explanation, explanation]).provider
              : skippingExplore(role === "planner" ? planner.provider : chunker.provider),
          env: process.env,
          renderPage: page,
        }),
    );
    return { fixes: chunker.requests.slice(1), notes: notes.join("\n"), reviews };
  }

  const STAGE = { where: "the stage", problem: "Too narrow.", fix: "Widen it.", severity: "major" };

  it("doesn't send back the faults of a page it made up itself", async () => {
    const { fixes, reviews } = await reviewedOnMadeUpPage([{ ...STAGE, isFromThrowawayPage: true }]);
    expect(reviews).toBe(1);
    expect(fixes).toHaveLength(0);
  });

  it("tells the chunker about the made-up page, and doesn't ask again when it finds nothing to change", async () => {
    const { fixes, notes, reviews } = await reviewedOnMadeUpPage([STAGE]);
    const asked = fixes[0]?.messages.at(-1)?.content ?? "";
    expect(asked).toContain("the stage: Too narrow.");
    expect(asked).toContain("That page isn't in the project");
    expect(asked).not.toContain("hydrated");
    expect(fixes).toHaveLength(1);
    expect(reviews).toBe(1);
    expect(notes).toContain("found nothing to change in this chunk for the design review");
    expect(notes).toContain("- Design review, the stage: Too narrow.");
    expect(notes).not.toContain("- The project's first page doesn't show");
  });

  it.each([
    { what: "look", limits: { designLookMs: 1_000, designMs: 60_000, totalMs: 60_000 }, note: "took too long to look" },
    { what: "fix", limits: { designLookMs: 60_000, designMs: 3_000, totalMs: 60_000 }, note: "the score: Too small." },
  ])("shows the chunk as it passed its checks when the $what takes too long", async ({ what, limits, note }) => {
    const { root } = await uiProject();
    /** A reply that never comes, until the request is stopped. */
    const never = (signal: AbortSignal | undefined) =>
      new Promise<never>((_, reject) => {
        // On a slow computer the limit can pass before the request is made.
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    const chunker = scriptedProvider([JSON.stringify(filesReply({ "index.html": PAGE_V2 }))]);
    const write = chunker.provider.generateText.bind(chunker.provider);
    let writes = 0;
    chunker.provider.generateText = (request) => (writes++ === 0 ? write(request) : never(request.signal));
    const planner = scriptedProvider([
      JSON.stringify({
        summary: "Small.",
        problems: [{ where: "the score", problem: "Too small.", fix: "28px.", severity: "major" }],
      }),
    ]);
    if (what === "look") planner.provider.generateText = (request) => never(request.signal);
    const notes: string[] = [];

    await withActivity(
      ({ message }) => void notes.push(message),
      () =>
        presentChunk(root, {
          providerFor: (role) =>
            role === "explainer"
              ? scriptedProvider([explanationReply("index.html", 1, false)]).provider
              : skippingExplore(role === "planner" ? planner.provider : chunker.provider),
          env: process.env,
          renderPage: renderer([]),
          reviewLimits: limits,
        }),
    );

    expect(await readFile(join(root, "index.html"), "utf8")).toBe(PAGE_V2);
    expect(notes.join("\n")).toContain(note);
    expect(writes).toBe(what === "look" ? 1 : 2);
  });

  it("never sends back what the page already looked like before the chunk, such as the user's own edits", async () => {
    const { root, store } = await uiProject();
    await writeFile(join(root, "index.html"), '<main style="color: #7c3aed">Score</main>\n');
    await store.writeConfig({ ...(await store.readConfig()), design: { review: false } });
    const mock = renderMocks([{ screen: "Score", views: ["desktop"], caption: "The score.", html: PAGE_V2 }]);
    const spec = await store.readText(HARNESS_FILES.spec);
    await store.writeText(HARNESS_FILES.spec, spec.replace("## Architecture", `${mock}\n\n## Architecture`));
    const written = '<main style="color: #7c3aed">Score, home, away</main>\n';
    const chunker = scriptedProvider([JSON.stringify(filesReply({ "index.html": written }))]);
    const explainer = scriptedProvider([explanationReply("index.html", 1, false)]);
    const texts = (color: string) => ["Score", "Home team", "Away team"].map((text) => textStyle({ text, color }));
    const page = renderer([{ texts: texts("#7c3aed") }, { texts: texts("#1f2937") }, { texts: texts("#7c3aed") }]);

    await presentChunk(root, {
      providerFor: (role) => (role === "explainer" ? explainer.provider : skippingExplore(chunker.provider)),
      env: process.env,
      renderPage: page,
    });

    expect(page.urls).toHaveLength(3);
    expect(chunker.requests).toHaveLength(1);
    expect(await readFile(join(root, "index.html"), "utf8")).toBe(written);
  });

  it("shows the reviewer the page before the chunk, and accepts the colours it had", async () => {
    const { root } = await uiProject();
    await writeFile(join(root, "index.html"), '<main style="color: #7c3aed">Score</main>\n');
    const written = '<main style="color: #7c3aed">Score 7</main>\n';
    const chunker = scriptedProvider([JSON.stringify(filesReply({ "index.html": written }))]);
    const planner = scriptedProvider([JSON.stringify({ summary: "Fine.", problems: [] })]);
    const explainer = scriptedProvider([explanationReply("index.html", 1, false)]);
    const purple = { colors: { "#ffffff": 1, "#7c3aed": 2 } };

    await presentChunk(root, {
      providerFor: (role) =>
        role === "explainer"
          ? explainer.provider
          : skippingExplore(role === "planner" ? planner.provider : chunker.provider),
      env: process.env,
      renderPage: renderer([purple, purple]),
    });

    const review = planner.requests[0]?.messages[0];
    expect(review?.content).toContain("3. The page before this chunk, at the desktop width");
    expect(review?.content).toContain("The automatic checks found nothing.");
    expect(review?.images).toHaveLength(4);
    expect(chunker.requests).toHaveLength(1);
  });

  it("accepts the colours a page had when the task began, when the task keeps the project's look", async () => {
    const page = '<main style="color: #7c3aed">Score</main>\n';
    const { root, store } = await uiProject("score page", page);
    await store.writeDesign({ system: SYSTEM, references: [], isContinued: true });
    const written = page.replace("Score", "Score 7");
    const chunker = scriptedProvider([JSON.stringify(filesReply({ "index.html": written }))]);
    const planner = scriptedProvider([JSON.stringify({ summary: "Fine.", problems: [] })]);
    const explainer = scriptedProvider([explanationReply("index.html", 1, false)]);
    const purple = { colors: { "#ffffff": 1, "#7c3aed": 2 } };

    await presentChunk(root, {
      providerFor: (role) =>
        role === "explainer"
          ? explainer.provider
          : skippingExplore(role === "planner" ? planner.provider : chunker.provider),
      env: process.env,
      renderPage: renderer([purple, purple, purple]),
    });

    const review = planner.requests[0]?.messages[0]?.content;
    expect(review).toContain("The automatic checks found nothing.");
    expect(review).toContain("The project's whole design system, which its screens may use:");
    expect(chunker.requests).toHaveLength(1);
  });

  it("accepts the colours of a stylesheet the chunk doesn't change, when the task keeps the project's look", async () => {
    const { root, store } = await uiProject();
    await store.writeDesign({ system: SYSTEM, references: [], isContinued: true });
    await mkdir(join(root, "styles"));
    await writeFile(join(root, "styles", "globals.css"), ":root { --pool: #7bb5a5; }\n");
    const chunker = scriptedProvider([JSON.stringify(filesReply({ "index.html": PAGE_V2 }))]);
    const planner = scriptedProvider([JSON.stringify({ summary: "Fine.", problems: [] })]);
    const explainer = scriptedProvider([explanationReply("index.html", 1, false)]);

    await presentChunk(root, {
      providerFor: (role) =>
        role === "explainer"
          ? explainer.provider
          : skippingExplore(role === "planner" ? planner.provider : chunker.provider),
      env: process.env,
      renderPage: renderer([{ colors: { "#ffffff": 1, "#7bb5a5": 2 } }]),
    });

    expect(planner.requests[0]?.messages[0]?.content).toContain("The automatic checks found nothing.");
    expect(chunker.requests).toHaveLength(1);
  });

  it("shows the reviewer the approved mock next to the page", async () => {
    const { root, store } = await uiProject();
    const mock = renderMocks([{ screen: "Score", views: ["mobile"], caption: "The score.", html: PAGE_V2 }]);
    const spec = await store.readText(HARNESS_FILES.spec);
    await store.writeText(HARNESS_FILES.spec, spec.replace("## Architecture", `${mock}\n\n## Architecture`));
    const chunker = scriptedProvider([JSON.stringify(filesReply({ "index.html": PAGE_V2 }))]);
    const planner = scriptedProvider([JSON.stringify({ summary: "Like the mock.", problems: [] })]);
    const explainer = scriptedProvider([explanationReply("index.html", 1, false)]);
    const texts = ["Score", "Home team", "Away team"].map((text) => textStyle({ text }));

    await presentChunk(root, {
      providerFor: (role) =>
        role === "explainer"
          ? explainer.provider
          : skippingExplore(role === "planner" ? planner.provider : chunker.provider),
      env: process.env,
      renderPage: renderer([{ texts }, { texts }]),
    });

    const review = planner.requests[0]?.messages[0];
    expect(review?.images?.map((image) => image.data)).toEqual(["desktop", "mobile", "mobile"]);
    expect(review?.content).toContain("3. The approved mock “Score” at the mobile width");
    expect(chunker.requests).toHaveLength(1);
  });

  it("says which of the chunk's mocked screens the opened page didn't show", async () => {
    const { root, store } = await uiProject("The pages of mocks 1 and 2");
    const mock = (screen: string) => ({ screen, views: ["desktop" as const], caption: "A screen.", html: PAGE_V2 });
    const mocks = renderMocks([mock("Score"), mock("Room settings")]);
    const spec = await store.readText(HARNESS_FILES.spec);
    await store.writeText(HARNESS_FILES.spec, spec.replace("## Architecture", `${mocks}\n\n## Architecture`));
    const chunker = scriptedProvider([JSON.stringify(filesReply({ "index.html": PAGE_V2 }))]);
    const planner = scriptedProvider([JSON.stringify({ summary: "Like the mock.", problems: [] })]);
    const explainer = scriptedProvider([explanationReply("index.html", 1, false)]);
    const page = ["Score", "Home team", "Away team"].map((text) => textStyle({ text }));
    const room = ["Room settings", "Rounds", "Timer"].map((text) => textStyle({ text }));
    const said: string[] = [];

    await withActivity(
      (activity) => {
        said.push(activity.message);
      },
      () =>
        presentChunk(root, {
          providerFor: (role) =>
            role === "explainer"
              ? explainer.provider
              : skippingExplore(role === "planner" ? planner.provider : chunker.provider),
          env: process.env,
          renderPage: renderer([{ texts: page }, { texts: page }, { texts: room }]),
        }),
    );

    expect(said.filter((text) => text.includes("wasn't measured"))).toEqual([
      expect.stringContaining("doesn't show “Room settings”, so"),
    ]);
  });

  it("keeps the chunk as it was when the reviewer can't read images", async () => {
    const { root } = await uiProject();
    const chunker = scriptedProvider([JSON.stringify(filesReply({ "index.html": PAGE_V2 }))]);
    const planner = {
      ...scriptedProvider([]).provider,
      generateText: () => Promise.reject(new ProviderRequestError("fake:model", "image input is not supported")),
    };
    const explainer = scriptedProvider([explanationReply("index.html", 1, false)]);

    await presentChunk(root, {
      providerFor: (role) =>
        role === "explainer" ? explainer.provider : skippingExplore(role === "planner" ? planner : chunker.provider),
      env: process.env,
      renderPage: renderer([]),
    });

    expect(chunker.requests).toHaveLength(1);
    expect(await readFile(join(root, "index.html"), "utf8")).toBe(PAGE_V2);
  });
});
