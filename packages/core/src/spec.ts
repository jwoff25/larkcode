import { resolve } from "node:path";
import { LANGUAGES, type Language, msg, type TextTag, t, textOf, translator } from "@larkcode/i18n";
import type { Message, MessageImage, ModelProvider } from "@larkcode/providers";
import {
  type CheckCommands,
  CheckCommandsSchema,
  type DesignReference,
  type DesignSystem,
  DesignSystemSchema,
  MAX_ACTIVE_SKILLS,
  MOCK_VIEWS,
  PICTURES_FOLDER_VARIABLE,
  paletteProblems,
  type Role,
  SkillNameSchema,
} from "@larkcode/schema";
import { z } from "zod";
import { narrate } from "./activity.js";
import { HLD_CHANGES_RULE, hasProgram } from "./changes-only.js";
import { mocksOf } from "./design-code.js";
import { collectDesignReferences, loadReferenceImages } from "./design-references.js";
import {
  continuedDesignSystem,
  DESIGN_REFERENCE_RULE,
  DESIGN_SYSTEM_RULE,
  keepsLook,
  renderDesignSystem,
} from "./design-system.js";
import { conversationLanguage, isHeading } from "./document-language.js";
import { LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import { aboutLanguages, taskLanguages } from "./language-guides.js";
import { reviewMocks } from "./mock-review.js";
import type { PageRenderer } from "./page-audit.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { type ProjectExplorer, snapshotExplorer, workingTreeSource } from "./project-tools.js";
import { assertNotReadOnly } from "./read-only.js";
import { type RolePrompt, runRole } from "./roles.js";
import {
  MAX_SCREEN_MOCKS,
  mockProblems,
  renderMocks,
  renderViews,
  SCREEN_MOCK_RULES,
  ScreenMockSchema,
  VIEWS_QUESTION_RULE,
  VIEWS_RULE,
  viewsOf,
} from "./screen-mocks.js";
import { readProjectSnapshot, renderSnapshot, workingTreeReader } from "./snapshot.js";
import { snapshotFor } from "./snapshot-fit.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { DESIGN_DIRECTION_HEADING, uiKindOfText, uiSkillsFor } from "./ui-skills.js";
import { writingGuide } from "./writing-guide.js";

/** At most this many clarifying questions are asked before the spec is written. */
export const MAX_SPEC_QUESTIONS = 5;

/** At most this many suggested answers come with a clarifying question. */
export const MAX_SUGGESTED_ANSWERS = 4;

/** A clarifying question with the answers the planner suggests, most likely first (empty for an open question). */
export const SpecQuestionSchema = z.strictObject({
  question: z.string().min(1),
  suggestions: z.array(z.string().trim().min(1).max(200)).max(MAX_SUGGESTED_ANSWERS),
});
export type SpecQuestion = z.infer<typeof SpecQuestionSchema>;

/** The planner's clarifying questions about a request. An empty list means the request is clear enough. */
export const SpecQuestionsSchema = z.strictObject({
  questions: z.array(SpecQuestionSchema).max(MAX_SPEC_QUESTIONS),
  /** Which views a user interface should support; null for work without one, or when that is already clear. */
  views: SpecQuestionSchema.nullable().default(null),
});
export type SpecQuestions = z.infer<typeof SpecQuestionsSchema>;

/** At most this many diagrams go in a spec. */
export const MAX_SPEC_DIAGRAMS = 8;

/**
 * The kinds of diagram a spec's design can hold: the architecture (components and how they connect) and UML
 * diagrams of how things happen (sequence, activity, state) or how types relate (class).
 */
export const DIAGRAM_KINDS = ["architecture", "sequence", "activity", "state", "class"] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];

/** The Mermaid diagram types each kind may be drawn with, by the source's first word. */
const MERMAID_TYPES: Record<DiagramKind, readonly string[]> = {
  architecture: ["flowchart", "graph"],
  sequence: ["sequenceDiagram"],
  activity: ["flowchart", "graph"],
  state: ["stateDiagram-v2", "stateDiagram"],
  class: ["classDiagram"],
};

/** The diagram kinds that show a flow: what happens, step by step, when someone uses the feature. */
export const FLOW_DIAGRAM_KINDS: readonly DiagramKind[] = ["sequence", "activity", "state"];

/** The Mermaid diagram type `source` declares: its first word, skipping blank lines and `%%` comments. */
export function mermaidType(source: string): string | undefined {
  const line = source.split("\n").find((l) => l.trim() !== "" && !l.trim().startsWith("%%"));
  return line?.trim().split(/\s+/)[0];
}

/** A diagram in the spec's design, written as Mermaid source. */
export const SpecDiagramSchema = z
  .strictObject({
    kind: z.enum(DIAGRAM_KINDS),
    title: z.string().trim().min(1).max(100),
    /** One or two sentences on what the diagram shows. */
    caption: z.string().trim().min(1),
    mermaid: z.string().trim().min(1),
  })
  .superRefine((diagram, ctx) => {
    const type = mermaidType(diagram.mermaid);
    const allowed = MERMAID_TYPES[diagram.kind];
    if (type === undefined || !allowed.includes(type)) {
      ctx.addIssue({
        code: "custom",
        path: ["mermaid"],
        message: `A ${diagram.kind} diagram must start with ${allowed.map((t) => `"${t}"`).join(" or ")}, not "${type ?? ""}".`,
      });
    }
    if (diagram.mermaid.includes("```")) {
      ctx.addIssue({ code: "custom", path: ["mermaid"], message: "Give the bare Mermaid source, without ``` fences." });
    }
  });
export type SpecDiagram = z.infer<typeof SpecDiagramSchema>;

/** One choice in the suggested tech stack, such as a framework, database or hosting service. */
export const TechChoiceSchema = z.strictObject({
  /** What the choice is for, such as "Web framework" or "Database". */
  area: z.string().trim().min(1),
  choice: z.string().trim().min(1),
  reason: z.string().trim().min(1),
});
export type TechChoice = z.infer<typeof TechChoiceSchema>;

/** A risk to the project and how the design limits it. */
export const RiskSchema = z.strictObject({
  risk: z.string().trim().min(1),
  mitigation: z.string().trim().min(1),
});
export type Risk = z.infer<typeof RiskSchema>;

/** At most this many architecture diagrams go in a High Level Design. */
export const MAX_HLD_DIAGRAMS = 2;

/**
 * The planner's High Level Design (HLD), which core renders into `spec.md`: what is built and why, the suggested
 * tech stack, the requirements, the architecture and the risks. It names no code or files; implementation details
 * belong to the Low Level Design (the plan).
 */
export const SpecDraftSchema = z.strictObject({
  title: z.string().min(1).max(100),
  /** What is being built and the problem it solves. */
  description: z.string().min(1),
  /** The context: who it is for, what exists today, and why the work matters now. */
  background: z.string().min(1),
  /** For a project that already has code, the stack the work builds on unchanged, in a sentence; empty otherwise. */
  existingStack: z.string().trim().default(""),
  /** The whole suggested stack of a new project, or only what the work changes in an existing one's. */
  techStack: z.array(TechChoiceSchema),
  /** What users need to be able to do, in their terms. */
  userRequirements: z.array(z.string().min(1)),
  /** What the system must do to meet them: behaviour, data, limits, quality. */
  functionalRequirements: z.array(z.string().min(1)),
  /**
   * For work with a user interface, the look and feel every chunk follows (Markdown): the feel, type, palette,
   * spacing, layouts and states. Empty for work without one.
   */
  designDirection: z.string().default(""),
  /** For work with a user interface, the component kit and design tokens every chunk builds from; null otherwise. */
  designSystem: DesignSystemSchema.nullable().default(null),
  /** For work with a user interface, the views it supports, each designed and checked; empty otherwise. */
  views: z.array(z.enum(MOCK_VIEWS)).default([]),
  /** For work with a user interface, a styled HTML mock of each main screen; empty otherwise. */
  mocks: z.array(ScreenMockSchema).max(MAX_SCREEN_MOCKS).default([]),
  /** The architecture: the components and how they connect, numbered as figures in this order. */
  diagrams: z
    .array(
      SpecDiagramSchema.refine((diagram) => diagram.kind === "architecture", {
        message: "The High Level Design only has architecture diagrams; flows belong to the Low Level Design.",
        path: ["kind"],
      }),
    )
    .max(MAX_HLD_DIAGRAMS),
  risks: z.array(RiskSchema),
  assumptions: z.array(z.string().min(1)),
  outOfScope: z.array(z.string().min(1)),
  decisions: z.array(z.strictObject({ decision: z.string().min(1), reason: z.string().min(1) })),
  checks: CheckCommandsSchema,
  /** The user's skills (listed in the planner's instructions) whose instructions the task follows. */
  skills: z.array(SkillNameSchema).max(MAX_ACTIVE_SKILLS).default([]),
});
export type SpecDraft = z.infer<typeof SpecDraftSchema>;

/** A clarifying question and the user's answer. */
/** The answer recorded for a question the user left to the planner. */
const NO_ANSWER = "(no answer: use your judgement and record it as an assumption)";

export interface QuestionAndAnswer {
  question: string;
  answer: string;
}

/** Input to the spec prompts. */
export interface SpecPromptInput {
  request: string;
  /** The project as prompt text (see `renderSnapshot`). */
  project: string;
  /** Empty when the planner had no questions or nobody was there to answer them. */
  answers: readonly QuestionAndAnswer[];
  /**
   * Set when revising: the current `spec.md` and check commands (either possibly edited by the user) and what the
   * user wants changed. `previous` is the draft behind that `spec.md`, when the user hasn't edited it: the planner
   * then sends only corrections to it.
   */
  revision?: { spec: string; checks: CheckCommands | undefined; feedback: string; previous?: SpecDraft };
  /** The check commands LarkCode already runs in the project, for a new task in it. */
  checks?: CheckCommands;
  /** The design system the project got in an earlier task, for a new task in it. */
  designSystem?: DesignSystem | null;
  /** True when the project already has a program, so the HLD describes only what changes (see `HLD_CHANGES_RULE`). */
  isExisting?: boolean;
  /** True for a quick change from the chat: a short spec, approved without review. */
  quick?: boolean;
  /** Set when the planner's draft left out required diagrams: that draft, and what is missing. */
  missing?: { draft: SpecDraft; problem: string };
  /** What the planner is told about the design references (see `collectDesignReferences`); "" or unset for none. */
  references?: string;
}

const PLANNER_INTRO =
  "You are the planner in LarkCode, a coding harness that does the opposite of vibe coding: it designs the whole " +
  "solution first, then delivers it to a human in small, reviewed chunks of up to about 200 lines, with explanations.";

/** How the planner draws the High Level Design's architecture diagram. */
const HLD_DIAGRAM_RULES =
  "diagrams holds the architecture, written as Mermaid source (no ``` fences): one diagram (two at most) of kind " +
  "architecture, a Mermaid flowchart TD (top to bottom, so it fits a narrow panel) of the components (the parts " +
  "of the system, the services and stores it uses, the people and outside systems it talks to) and how they " +
  "connect, with each arrow labelled by what flows along it. Name components by their role, not by file or " +
  "class. Keep it small enough to read (about 12 nodes at most). Put labels with spaces or punctuation in double " +
  'quotes, such as A["Web app (browser)"]; never leave parentheses, brackets or semicolons in an unquoted label.';

/** How the planner draws diagrams in a design document; shared with the Low Level Design prompt. */
export const DIAGRAM_RULES =
  "diagrams illustrate the design, written as Mermaid source (no ``` fences). They are numbered as figures in " +
  "the order given. Include:\n" +
  "- One architecture diagram first: a Mermaid flowchart TD (top to bottom, so it fits a narrow panel) of the " +
  "components (modules, files, services, stores, external systems) and how they connect, with each arrow " +
  "labelled by what flows along it. Group related parts in subgraphs. Show the new or changed parts and only the " +
  "existing parts they touch.\n" +
  "- A UML diagram for each user flow: something a person does with the feature from start to finish (running a " +
  "command, filling in a form, calling an API). Use a sequenceDiagram when several components exchange " +
  "messages, with the user as the first participant; an activity diagram (a flowchart from start to end, with " +
  "decisions as {diamond} nodes) when the flow is mostly steps and branches; a stateDiagram-v2 when something " +
  "moves through states. Show the main path and the important error paths. If the change has no user-facing flow " +
  "(an internal library, say), draw its main call flow instead.\n" +
  "- A classDiagram only when new types and their relationships are central to the design.\n" +
  "Keep each diagram small enough to read (about 12 nodes or participants at most; split a bigger one). Use the " +
  "same names as the design text. Put labels with spaces or punctuation in double quotes, such as " +
  'A["Parse input (CLI)"]; never leave parentheses, brackets or semicolons in an unquoted label.';

/** Asks the planner what it needs to know before writing a spec. */
export const specQuestionsPrompt: RolePrompt<Omit<SpecPromptInput, "answers" | "revision">, SpecQuestions> = {
  role: "planner",
  name: "spec_questions",
  system:
    `${PLANNER_INTRO}\n\nBefore writing a spec, list the clarifying questions whose answers would change the design ` +
    `(at most ${MAX_SPEC_QUESTIONS}). Ask about scope, interfaces, inputs and outputs, and constraints, not about ` +
    "details you can sensibly decide yourself. Each question should be answerable in a sentence. Ask one thing per " +
    `question. For each, suggest 2 to ${MAX_SUGGESTED_ANSWERS} short answers the user can pick from (a few words ` +
    "each, distinct from each other, the one you would choose first); the user can always type their own instead. " +
    "Leave suggestions empty only when no sensible answer can be guessed, such as a name only the user knows. If " +
    "the request is already clear, return an empty list.\n\n" +
    `${VIEWS_QUESTION_RULE}\n\n` +
    writingGuide("questions"),
  schema: SpecQuestionsSchema,
  render: ({ request, project }) => [{ role: "user", content: `Request: ${request}\n\n${project}` }],
};

/** Has a design revised by corrections, everywhere the feedback reaches; shared with the Low Level Design prompt. */
export const REVISE_IN_PLACE_RULE =
  "Correct your answer to address all of it. Follow each point through to every part it touches, so that nothing " +
  "left as it was contradicts it. Leave out everything the feedback doesn't affect: it stays as it is.";

/** Asks the planner for the spec, or for a revised spec when `revision` is set. */
export const specDraftPrompt: RolePrompt<SpecPromptInput, SpecDraft> = {
  role: "planner",
  name: "spec",
  system:
    `${PLANNER_INTRO}\n\nWrite the High Level Design (HLD) for the request. The human approves it before anything ` +
    "else is planned, and the Low Level Design (the chunk plan, with the files, functions, data schemas and user " +
    "flows) and every chunk follow it. The HLD is the general spec, not the implementation: never name code, " +
    "files, folders, functions, classes or variables, and include no code. Write:\n" +
    "- description: what is being built and the problem it solves.\n" +
    "- background: who it is for, what exists today, and why the work matters.\n" +
    "- techStack: the suggested languages, frameworks, libraries, stores and services, each with what it is for " +
    "and why. Fit what the existing project already uses.\n" +
    "- existingStack: empty for a new project.\n" +
    "- userRequirements: what users need to be able to do, in their terms; functionalRequirements: what the " +
    "system must do to meet them (behaviour, data it keeps, limits, errors, performance, security), each one " +
    "specific and checkable, the must-haves first.\n" +
    "- risks: what could go wrong (technical, security, scope, outside services) and how the design limits it.\n" +
    "- designDirection: for work with a user interface (a website, a web, desktop or mobile app, a game's screens, a full-screen or decorated terminal " +
    "program), " +
    "the look and feel every chunk will follow, in Markdown, so the UI is designed once rather than improvised " +
    "chunk by chunk: the feel in a sentence or two, drawn from the subject and the audience; the typefaces, a type " +
    "scale and the body size; a palette of 4 to 6 named hex colours with their roles, with text on each background " +
    "meeting WCAG AA contrast; the spacing and corner-radius scales; the layout of each main screen in a sentence or " +
    "two (the mocks show it); and the states each screen needs (empty, loading, error). Turn any style the " +
    "request names into specific, high-quality choices rather than the obvious default, and avoid the generic look " +
    "of generated pages. Where the project already has a look, describe it and keep to it. Follow the design skills " +
    "under Skills when they are in use. Leave it empty for work without a user interface.\n" +
    `${DESIGN_SYSTEM_RULE}\n` +
    `${DESIGN_REFERENCE_RULE}\n` +
    `${VIEWS_RULE}\n` +
    `- ${SCREEN_MOCK_RULES}\n` +
    "Keep the scope to what was asked; list sensible extras under outOfScope rather than building them. Read the " +
    "request's own words for its size: something simple, small or a first version gets the plainest behaviour that does " +
    "everything asked. Recovery, resuming, backups, comparisons, limits and settings nobody asked for are extras too, " +
    "unless leaving one out would lose the user's work or expose a secret. Record " +
    "each assumption you made and each real design choice (with the reason) in decisions.\n\n" +
    `${HLD_DIAGRAM_RULES}\n\n` +
    "checks are the project's own commands, each a program and its arguments with no shell (for example " +
    '["npm", "test"]): setup installs dependencies in a fresh copy of the project, build compiles or type-checks ' +
    "it, test runs the tests. Use the commands the project already has where they exist. Leave one out only when " +
    "the project has no such step. preview, only for work with a web interface, tells LarkCode how to open the UI " +
    'to screenshot and check it: {"url": "index.html"} for a page that opens straight from its file, or a dev ' +
    'server, such as {"command": ["npx", "vite", "--port", "{port}", "--strictPort"], "url": ' +
    '"http://localhost:{port}/"}, where {port} is replaced with a free port. pictures, only for a program with screens that are neither web pages nor terminal text (a game, a desktop or ' +
    "phone app), lets LarkCode see its screens: a command that draws each main screen to its own PNG file, named " +
    `after the screen, in the folder the environment variable ${PICTURES_FOLDER_VARIABLE} names, and exits without ` +
    "opening a window, reading input or needing a display. It is a small development-only program of the project's " +
    "own that calls the real drawing code with typical data, or that has the platform's own tool for testing how " +
    "screens look write its pictures there. For example, " +
    '["cargo", "run", "--quiet", "--example", "pictures"] or ["python3", "tools/pictures.py"]; the first chunk that draws a screen builds it. Leave it ' +
    "out when the drawing code can't run without a window.\n\n" +
    "skills names the user's skills, from the list under Skills if there is one, that the task should follow: " +
    "only those whose descriptions fit this work, and none when there is no list or none fits.\n\n" +
    writingGuide("spec"),
  schema: SpecDraftSchema,
  draftOf: ({ missing, revision }) => missing?.draft ?? revision?.previous,
  render: ({ request, project, answers, revision, checks, designSystem, isExisting, quick, missing, references }) => {
    const parts = [`Request: ${request}`, project, ...(references ? [references] : [])];
    if (isExisting) parts.push(HLD_CHANGES_RULE);
    if (quick) {
      parts.push(
        "This is a quick change the user asked for in chat, delivered in a few small chunks without a " +
          "spec review. Keep the HLD short (a few lines per section) and the change as small as the request allows. " +
          "The architecture diagram is optional for a quick change: add one only if it makes the change clearer, " +
          "and leave mocks empty.",
      );
    }
    if (answers.length > 0) {
      parts.push(`Clarifying questions and the user's answers:\n${answers.map(formatAnswer).join("\n")}`);
    }
    if (!revision && checks && Object.keys(checks).length > 0) {
      parts.push(
        "LarkCode already runs these check commands in the project. Return them as they are, word for word, unless the " +
          `request changes how the project is built, tested or started: ${JSON.stringify(checks)}`,
      );
    }
    if (!revision && designSystem) {
      parts.push(
        "The project already has this design system, which the user approved. If the work changes how a screen looks, " +
          "return as designSystem only the parts of it those screens use, word for word, with at most what the request " +
          "adds to it: LarkCode keeps the rest. Return another one only when the request asks for a new look: " +
          JSON.stringify(designSystem),
      );
    }
    if (revision && !revision.previous) {
      parts.push(
        `The current spec (the user may have edited it; keep their edits unless the feedback says otherwise):\n` +
          `${revision.spec}\n\nThe current check commands (the user may have edited them too; keep them unless the ` +
          `feedback says otherwise): ${JSON.stringify(revision.checks ?? {})}\n\n` +
          `Revise it to address this feedback: ${revision.feedback}`,
      );
    }
    const messages: Message[] = [{ role: "user", content: parts.join("\n\n") }];
    if (revision?.previous) {
      messages.push(
        { role: "assistant", content: JSON.stringify(revision.previous) },
        {
          role: "user",
          content: `The user read your HLD. Their feedback: ${revision.feedback}\n\n${REVISE_IN_PLACE_RULE}`,
        },
      );
    }
    if (!missing) return messages;
    return [
      ...messages,
      { role: "assistant", content: JSON.stringify(missing.draft) },
      {
        role: "user",
        content: `${missing.problem} Fix that, and leave the rest of the HLD as it is.`,
      },
    ];
  },
};

/**
 * Code spans, fenced code and file paths, which a High Level Design must not contain. Product names such as Node.js
 * or Next.js are not file names.
 */
const CODE_REFERENCE_PATTERN =
  /`[^`\n]+`|```|(?:^|[\s(])(?![A-Z][a-z]*\.js\b)[\w.-]+(?:\/[\w.-]+)*\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|cs|swift|json|ya?ml|toml|sql|prisma|css|html)\b/m;

/**
 * What is wrong with a full HLD that a retry may fix: no architecture diagram, or prose that names code or files.
 * Undefined when nothing is. Work in an existing project (`isExisting`) may leave its architecture as it is, so there
 * the diagram isn't missed.
 */
export function missingDiagrams(draft: SpecDraft, isExisting: boolean): string | undefined {
  const problems: string[] = [];
  if (!isExisting && !draft.diagrams.some((d) => d.kind === "architecture")) {
    problems.push("The HLD needs an architecture diagram of the components and how they connect.");
  }
  const prose = [
    draft.description,
    draft.background,
    draft.existingStack,
    ...draft.userRequirements,
    ...draft.functionalRequirements,
    ...draft.risks.flatMap((r) => [r.risk, r.mitigation]),
  ];
  if (prose.some((text) => CODE_REFERENCE_PATTERN.test(text))) {
    problems.push(
      "The HLD names code or files (a code span, a code block or a file name); describe the parts by their role " +
        "instead and leave files and code to the Low Level Design.",
    );
  }
  return problems.length === 0 ? undefined : problems.join(" ");
}

/** What is wrong with a draft's design system: text colours below WCAG AA contrast on their backgrounds. */
export function designSystemProblem(draft: SpecDraft): string | undefined {
  const problems = draft.designSystem === null ? [] : paletteProblems(draft.designSystem);
  return problems.length === 0 ? undefined : `The design system's palette fails contrast: ${problems.join(" ")}`;
}

/** What to write the spec from: a new request, or feedback on the current spec. */
export type SpecSource = { kind: "request"; request: string } | { kind: "feedback"; feedback: string };

/** Options for `writeSpec`. */
export interface WriteSpecOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /**
   * Asks the user one clarifying question, with the planner's suggested answers to offer as numbered choices, and
   * returns the answer: a suggestion's text, the user's own words, or "" to let the planner decide (a bare choice
   * number such as "2" is read as that suggestion). Leave unset when nobody can answer (not a terminal); the planner
   * then records its assumptions in the spec instead.
   */
  ask?: (question: string, suggestions: readonly string[]) => Promise<string>;
  /** Called once the phase allows the step, before any model call, so a client can say what is happening. */
  onStart?: () => void;
  /** True for a quick change from the chat: no clarifying questions, and a short spec (see `startSplitChange`). */
  quick?: boolean;
  /**
   * Images the user attached to the request or the feedback, such as a mockup or a screenshot of a bug. The planner
   * sees them while it asks its questions and writes the spec, so the spec has to say what they show: later steps
   * only read the spec.
   */
  images?: readonly MessageImage[];
  /**
   * Opens and screenshots the pages the user links as design references (the desktop app passes one in). Without one,
   * links stay text and only attached pictures are references.
   */
  renderPage?: PageRenderer;
}

/** What `writeSpec` wrote. */
export interface WriteSpecResult {
  draft: SpecDraft;
  /** The questions the user answered; empty when there were none or nobody could answer. */
  answers: QuestionAndAnswer[];
  specPath: string;
}

/**
 * Runs the SPEC phase: asks the planner's clarifying questions (new requests only), writes `spec.md`,
 * `request.md` and the proposed `checks` in `config.json`, then moves to SPEC_REVIEW. A new request is allowed at
 * SPEC or SPEC_REVIEW (starting the spec over); feedback only at SPEC_REVIEW.
 * @throws LarkCodeError at the wrong phase, or when the planner model fails.
 */
export async function writeSpec(
  projectRoot: string,
  source: SpecSource,
  options: WriteSpecOptions,
): Promise<WriteSpecResult> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), t`write the spec`);
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  if (source.kind === "request") requirePhase(cursor, ["SPEC", "SPEC_REVIEW"], t`write a spec`);
  else requirePhase(cursor, ["SPEC_REVIEW"], t`revise the spec`);
  options.onStart?.();

  const git = new GitHelper(root, { signal: options.signal });
  const [config, snapshot] = await Promise.all([
    store.readConfig(),
    git.listFiles().then((paths) => readProjectSnapshot(paths, workingTreeReader(root))),
  ]);

  const language = conversationLanguage(config);
  const { timeoutMs: _timeoutMs, ...checks } = config.checks ?? {};
  let request: string;
  let revision: SpecPromptInput["revision"];
  if (source.kind === "request") {
    request = source.request;
  } else {
    const [savedRequest, spec] = await Promise.all([
      store.readText(HARNESS_FILES.request),
      store.readText(HARNESS_FILES.spec),
    ]);
    request = savedRequest.trim();
    const previous = await draftBehind(store, spec, request);
    revision = {
      spec,
      checks,
      feedback: source.feedback,
      ...(previous ? { previous: { ...previous, checks } } : {}),
    };
  }
  /** The planner, given the guides of the languages the task is known to be in by now. */
  const plannerFor = (answers: readonly QuestionAndAnswer[]) =>
    aboutLanguages(
      options.providerFor("planner"),
      taskLanguages({
        request: [request, ...answers.map((a) => a.answer), revision?.feedback ?? ""].join("\n"),
        techStack: revision?.previous?.techStack.map((t) => t.choice) ?? [],
        planned: [],
        project: snapshot.paths,
      }),
    );
  const shown = await snapshotFor(
    snapshot,
    [plannerFor([])],
    revision ? { text: revision.feedback, background: `${request}\n${revision.spec}` } : { text: request },
  );
  const explorer = snapshotExplorer((paths) => workingTreeSource(git, root, paths), shown);
  const project = renderSnapshot(shown);
  const answers: QuestionAndAnswer[] = revision
    ? await askForViews(revision, options.ask)
    : options.quick
      ? []
      : await askQuestions(plannerFor([]), { request, project }, { ...options, explorer });

  const planner = plannerFor(answers);
  if (revision) narrate(t`Revising the HLD with your feedback: “${clip(revision.feedback, 200)}”.`);
  else if (answers.length > 0) narrate(answersNote(answers));
  // A task with a user interface gets the design skills while the planner designs it, not only afterwards.
  const designSkills = uiSkillsFor(
    uiKindOfText([request, ...answers.map((a) => a.answer), revision?.spec ?? "", revision?.feedback ?? ""].join("\n")),
  );
  const design = await designReferencesFor(store, {
    isUi: designSkills.length > 0,
    isRevision: revision !== undefined,
    text: revision?.feedback ?? request,
    images: options.images ?? [],
    renderPage: options.renderPage,
    signal: options.signal,
  });
  const earlier = await store.readDesign();
  // A revision builds on its draft, but the parts of the project's look the draft left out must outlive it too.
  const known = revision && !earlier.isContinued ? null : earlier.system;
  const isExisting = hasProgram(snapshot.paths);
  const roleOptions = { signal: options.signal, images: design.images, explorer };
  const input: SpecPromptInput = {
    request,
    project,
    answers,
    revision,
    checks,
    designSystem: known,
    isExisting,
    quick: options.quick,
    references: design.note,
  };
  if (designSkills.length > 0) {
    const chosen = await store.readActiveSkills();
    await store.writeActiveSkills({ active: withSkills(chosen.active, designSkills) });
  }
  let { value: draft } = await runRole(planner, specDraftPrompt, input, roleOptions);
  const problem = joinProblems(
    options.quick ? undefined : missingDiagrams(draft, isExisting),
    designSystemProblem(draft),
    options.quick ? undefined : mockProblems(draft),
  );
  if (problem) {
    narrate(t`The first draft isn't quite right: ${lowerFirst(problem)} I'm asking the planner to fix that.`);
    // One more try for the diagrams, the palette and the mocks; a spec without them is still worth reviewing, so keep the first
    // one if it fails.
    try {
      const retry = await runRole(planner, specDraftPrompt, { ...input, missing: { draft, problem } }, roleOptions);
      draft = retry.value;
    } catch (err) {
      if (!(err instanceof LarkCodeError) || options.signal?.aborted) throw err;
    }
  }
  if (!options.quick && options.renderPage) {
    draft = await withReviewedMocks(draft, {
      renderPage: options.renderPage,
      planner,
      signal: options.signal,
      fix: async (problem) =>
        (await runRole(planner, specDraftPrompt, { ...input, missing: { draft, problem } }, roleOptions)).value,
    });
  }
  // The planner may leave the design skills out; a task with a user interface follows them anyway.
  const uiSkills =
    draft.designDirection.trim() === ""
      ? designSkills
      : uiSkillsFor(
          uiKindOfText(
            [request, draft.designDirection, draft.existingStack, ...draft.techStack.map((t) => t.choice)].join("\n"),
          ) ?? "native",
        );
  draft = { ...draft, skills: withSkills(draft.skills, uiSkills) };
  if (!options.quick) narrate(hldNote(draft));
  await Promise.all([
    store.writeText(HARNESS_FILES.request, `${request}\n`),
    store.writeText(HARNESS_FILES.spec, renderSpec(draft, request, userWords(answers, revision, language), language)),
    writeSpecChecks(store, draft.checks),
    // The models that write the task get these skills in full (see `loadProjectGuidance`).
    store.writeActiveSkills({ active: draft.skills }),
    store.writeDesign({
      // A task without a user interface leaves the project's look for the next one that has it.
      system: continuedDesignSystem(known, draft.designSystem) ?? known,
      references: design.references,
      ...((!revision || earlier.isContinued) && keepsLook(earlier.system, draft.designSystem)
        ? { isContinued: true }
        : {}),
    }),
    // An LLD kept from before belongs to the HLD this one replaces.
    store.writeDesignDrafts({ hld: draft }),
  ]);
  if (cursor.phase === "SPEC") await moveTo(store, cursor, "SPEC_REVIEW", { now });
  return { draft, answers, specPath: store.path(HARNESS_FILES.spec) };
}

/**
 * `draft` with what is wrong with its mocks fixed, once the planner has seen them (see `reviewMocks`). What a fix leaves
 * wrong is told to the user, who approves the mocks next.
 */
async function withReviewedMocks(
  draft: SpecDraft,
  {
    renderPage,
    planner,
    signal,
    fix,
  }: {
    renderPage: PageRenderer;
    planner: ModelProvider;
    signal: AbortSignal | undefined;
    fix: (problem: string) => Promise<SpecDraft>;
  },
): Promise<SpecDraft> {
  if (draft.mocks.length === 0) return draft;
  const context = { renderPage, direction: draft.designDirection, signal };
  const issues = await reviewMocks(draft.mocks, { ...context, reviewer: planner });
  if (issues.length === 0) return draft;
  const listed = (found: readonly string[]) => found.map((issue) => `- ${issue}`).join("\n");
  narrate(t`I looked at the mocks in every view, and the planner is putting these right:\n${listed(issues)}`);
  try {
    const fixed = await fix(
      `The mocks were opened in each of their views. This is wrong with them:\n${listed(issues)}\n` +
        "Change only what settles these, in the view each is about.",
    );
    if (mockProblems(fixed) !== undefined) return draft;
    const left = await reviewMocks(fixed.mocks, context);
    if (left.length > 0) narrate(t`Still open in the mocks, so look at these before you approve:\n${listed(left)}`);
    return fixed;
  } catch (err) {
    if (!(err instanceof LarkCodeError) || signal?.aborted) throw err;
    narrate(t`The planner couldn't fix the mocks, so look at the points above before you approve.`);
    return draft;
  }
}

/** The draft that `spec.md` was rendered from, or undefined when none was kept or the user has edited the file. */
async function draftBehind(store: HarnessStore, spec: string, request: string): Promise<SpecDraft | undefined> {
  const draft = SpecDraftSchema.safeParse((await store.readDesignDrafts()).hld);
  if (!draft.success) return undefined;
  const said = userWordsIn(spec);
  const isRendered = LANGUAGES.some((language) => renderSpec(draft.data, request, said, language) === spec);
  return isRendered ? draft.data : undefined;
}

/**
 * Saves the new spec's check commands, keeping a timeout the user set. Reads the config again first: the user may have
 * changed the settings while the spec was being written.
 */
async function writeSpecChecks(store: HarnessStore, checks: CheckCommands): Promise<void> {
  const config = await store.readConfig();
  await store.writeConfig({ ...config, checks: { ...checks, timeoutMs: config.checks?.timeoutMs } });
}

/** Joins the problems found with a draft, or undefined when there are none. */
function joinProblems(...problems: (string | undefined)[]): string | undefined {
  const found = problems.filter((problem) => problem !== undefined);
  return found.length === 0 ? undefined : found.join(" ");
}

/** Most earlier design references shown to the planner again when it revises the HLD. */
const MAX_REFERENCES_SHOWN_AGAIN = 3;

/**
 * The design references the planner sees for this message, and the ones the task keeps. A task with a user interface
 * keeps the pictures attached to its request and feedback and the pages they link (see `collectDesignReferences`);
 * a revision keeps the earlier ones too and shows them again. Other tasks keep what they had, and their pictures go
 * to the planner as they are.
 */
async function designReferencesFor(
  store: HarnessStore,
  message: {
    isUi: boolean;
    isRevision: boolean;
    text: string;
    images: readonly MessageImage[];
    renderPage: PageRenderer | undefined;
    signal: AbortSignal | undefined;
  },
): Promise<{ references: DesignReference[]; images: MessageImage[]; note: string }> {
  const existing = message.isRevision ? (await store.readDesign()).references : [];
  if (!message.isUi) return { references: existing, images: [...message.images], note: "" };
  const collected = await collectDesignReferences({
    store,
    existing,
    images: message.images,
    text: message.text,
    renderPage: message.renderPage,
    signal: message.signal,
  });
  const shownAgain = await loadReferenceImages(
    store,
    collected.references.filter((reference) => existing.includes(reference)),
    MAX_REFERENCES_SHOWN_AGAIN,
  );
  return {
    references: collected.references,
    images: [...shownAgain, ...message.images, ...collected.screenshots],
    note: collected.note,
  };
}

/** Words of feedback that already say which views to support. */
const VIEW_WORDS = /\b(?:desktops?|tablets?|ipads?|phones?|mobile|responsive|views?)\b/i;

/**
 * Asks which views to support when an HLD is revised that doesn't say, as one written before LarkCode asked: a new
 * request gets that question from the planner, but a revision gets no questions.
 */
async function askForViews(
  { spec, feedback }: { spec: string; feedback: string },
  ask: WriteSpecOptions["ask"],
): Promise<QuestionAndAnswer[]> {
  const mocks = mocksOf(spec);
  const hasScreens = mocks.some((mock) => !mock.views.includes("terminal"));
  if (!ask || !hasScreens || viewsOf(spec).length > 0 || VIEW_WORDS.test(feedback)) return [];
  const question = "This design doesn't say which screen sizes it is for. Which should it support?";
  const suggestions = ["Desktop and phone", "Desktop, tablet and phone", "Desktop only", "Phone only"];
  return [{ question, answer: resolveSuggestedAnswer(await ask(question, suggestions), suggestions) || NO_ANSWER }];
}

async function askQuestions(
  planner: ModelProvider,
  input: { request: string; project: string },
  options: WriteSpecOptions & { explorer: ProjectExplorer },
): Promise<QuestionAndAnswer[]> {
  const { ask } = options;
  if (!ask) return [];
  const { value } = await runRole(planner, specQuestionsPrompt, input, {
    signal: options.signal,
    images: options.images,
    explorer: options.explorer,
  });
  const answers: QuestionAndAnswer[] = [];
  // One at a time: each question waits for the user.
  for (const { question, suggestions } of [...value.questions, ...(value.views ? [value.views] : [])]) {
    const answer = resolveSuggestedAnswer(await ask(question, suggestions), suggestions);
    answers.push({ question, answer: answer || NO_ANSWER });
  }
  return answers;
}

/** `chosen` with `added` after it, without repeats, cut to the most skills a task can use. */
function withSkills(chosen: readonly string[], added: readonly string[]): string[] {
  return [...new Set([...chosen, ...added])].slice(0, MAX_ACTIVE_SKILLS);
}

/**
 * The answer the user meant: a bare choice number ("2", "2.", "(2)") picks that suggestion; anything else is the
 * user's own answer, trimmed. "" means no answer.
 */
export function resolveSuggestedAnswer(answer: string, suggestions: readonly string[]): string {
  const trimmed = answer.trim();
  const choice = /^\(?(\d{1,2})[.)]?$/.exec(trimmed);
  if (!choice) return trimmed;
  return suggestions[Number(choice[1]) - 1] ?? trimmed;
}

/** The heading over what the user said while the HLD was written. */
const USER_WORDS_HEADING = msg("## What you asked for since");

/** Most of one answer or one round of feedback that is kept in the HLD. */
const MAX_USER_WORDS_CHARS = 1_000;

/**
 * What the user has said about the task besides the request, in the order they said it: the answers to the planner's
 * questions and their feedback on the HLD. It stays in the HLD word for word, because everything after it (the LLD, the
 * chunks, the reviews) reads only that: an answer the planner took over loosely used to be lost there.
 */
function userWords(
  answers: readonly QuestionAndAnswer[],
  revision: SpecPromptInput["revision"],
  language: Language,
): string[] {
  const say = translator(language);
  return [
    ...(revision === undefined ? [] : userWordsIn(revision.spec)),
    ...answers
      .filter(({ answer }) => answer !== NO_ANSWER)
      .map(({ question, answer }) => `${clip(question, MAX_USER_WORDS_CHARS)} “${clip(answer, MAX_USER_WORDS_CHARS)}”`),
    ...(revision === undefined ? [] : [say`Feedback on the HLD: “${clip(revision.feedback, MAX_USER_WORDS_CHARS)}”`]),
  ];
}

/** The entries `userWords` left in an HLD, as they are there now: the user may have edited them. */
function userWordsIn(spec: string): string[] {
  const lines = spec.split(/\r?\n/);
  const start = lines.findIndex((line) => isHeading(line, USER_WORDS_HEADING));
  if (start === -1) return [];
  const length = lines.slice(start + 1).findIndex((line) => line.startsWith("## "));
  return lines
    .slice(start + 1, length === -1 ? undefined : start + 1 + length)
    .flatMap((line) => (line.startsWith("- ") ? [line.slice(2)] : []));
}

/**
 * Renders a High Level Design draft as the Markdown in `spec.md`, with what the user `said` besides the request.
 * The headings are in `language`, which the draft was written in.
 */
export function renderSpec(
  draft: SpecDraft,
  request: string,
  said: readonly string[] = [],
  language: Language = "en",
): string {
  const say = translator(language);
  const quoted = request
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return [
    `# ${draft.title}`,
    `_${say`High Level Design (HLD)`}_`,
    `> **${say`Request`}**\n>\n${quoted}`,
    ...(said.length === 0 ? [] : [`${textOf(USER_WORDS_HEADING, language)}\n\n${bullets(said, say)}`]),
    `${say`## Description`}\n\n${draft.description.trim()}`,
    `${say`## Background`}\n\n${draft.background.trim()}`,
    `${say`## Suggested tech stack`}\n\n${renderTechStack(draft, say)}`,
    `${say`## Requirements`}\n\n${say`### User requirements`}\n\n${bullets(draft.userRequirements, say)}\n\n` +
      `${say`### Functional requirements`}\n\n${bullets(draft.functionalRequirements, say)}`,
    ...renderDesign(draft, language),
    renderFigures(say`## Architecture`, draft.diagrams, language),
    `${say`## Risks`}\n\n${bullets(
      draft.risks.map((r) => `**${r.risk}** ${r.mitigation}`),
      say,
    )}`,
    `${say`## Assumptions`}\n\n${bullets(draft.assumptions, say)}`,
    `${say`## Out of scope`}\n\n${bullets(draft.outOfScope, say)}`,
    `${say`## Checks`}\n\n${say`These run in a temporary copy of the project to check that every chunk builds. Change them in LarkCode's settings (\`checks\` in \`config.json\`).`}\n\n${renderChecks(draft.checks, say)}`,
    `${say`## Decisions log`}\n\n${bullets(
      draft.decisions.map((d) => `**${d.decision}**: ${d.reason}`),
      say,
    )}`,
    ...(draft.skills.length === 0
      ? []
      : [
          `${say`## Skills`}\n\n${say`The task follows these skills:`}\n\n${bullets(
            draft.skills.map((name) => `**${name}**`),
            say,
          )}`,
        ]),
  ]
    .join("\n\n")
    .concat("\n");
}

/** The HLD's design direction with its design system and screen mocks, or nothing for work without a user interface. */
function renderDesign(draft: SpecDraft, language: Language): string[] {
  const parts = [
    draft.designDirection.trim(),
    draft.designDirection.trim() === "" && draft.mocks.length === 0 ? "" : renderViews(draft.views, language),
    ...(draft.designSystem === null ? [] : [renderDesignSystem(draft.designSystem, language)]),
    renderMocks(draft.mocks, language),
  ].filter((part) => part !== "");
  return parts.length === 0 ? [] : [[textOf(DESIGN_DIRECTION_HEADING, language), ...parts].join("\n\n")];
}

/** Diagrams as numbered figures in ```mermaid blocks, under a heading. */
export function renderFigures(heading: string, diagrams: readonly SpecDiagram[], language: Language): string {
  const say = translator(language);
  if (diagrams.length === 0) return `${heading}\n\n_${say`None.`}_`;
  const figures = diagrams.map(
    (d, i) =>
      `${say`### Figure ${i + 1}: ${d.title}`}\n\n\`\`\`mermaid\n${d.mermaid.trim()}\n\`\`\`\n\n_${textOf(DIAGRAM_LABELS[d.kind], language)}._ ${d.caption}`,
  );
  return [heading, ...figures].join("\n\n");
}

function renderTechStack(
  { existingStack, techStack }: Pick<SpecDraft, "existingStack" | "techStack">,
  say: TextTag,
): string {
  const table = techStack.length === 0 ? undefined : renderTechChoices(techStack, say);
  if (existingStack === "") return table ?? `_${say`None.`}_`;
  return `**${say`Already in the project, unchanged:`}** ${existingStack}\n\n${table ?? say`This work adds nothing to it.`}`;
}

function renderTechChoices(stack: readonly TechChoice[], say: TextTag): string {
  return [
    say`| Area | Choice | Why |`,
    "| --- | --- | --- |",
    ...stack.map((t) => `| ${t.area} | ${t.choice} | ${t.reason} |`),
  ].join("\n");
}

const DIAGRAM_LABELS = {
  architecture: msg("Architecture"),
  sequence: msg("Sequence diagram"),
  activity: msg("Activity diagram"),
  state: msg("State diagram"),
  class: msg("Class diagram"),
};

function renderChecks(checks: CheckCommands, say: TextTag): string {
  const commands = (["setup", "build", "test"] as const).map((step) => {
    const command = checks[step];
    return `- ${step}: ${command ? `\`${command.join(" ")}\`` : say`not set`}`;
  });
  const { preview, pictures } = checks;
  if (pictures !== undefined) {
    commands.push(
      say`- pictures (each screen drawn to a PNG file for the design review, built with the first chunk that draws one and extended with every screen): ${`\`${pictures.join(" ")}\``}`,
    );
  }
  if (preview === undefined) return commands.join("\n");
  const opened = preview.command
    ? say`${`\`${preview.command.join(" ")}\``}, then ${`\`${preview.url}\``}`
    : `\`${preview.url}\``;
  return [...commands, say`- preview (screenshotted for the design review): ${opened}`].join("\n");
}

function bullets(items: readonly string[], say: TextTag): string {
  return items.length === 0 ? `_${say`None.`}_` : items.map((item) => `- ${item}`).join("\n");
}

function formatAnswer({ question, answer }: QuestionAndAnswer): string {
  return `Q: ${question}\nA: ${answer}`;
}

/** The note that says what the HLD decided: its title, the stack it builds on or adds to, and its main decisions with why. */
export function hldNote(draft: SpecDraft): string {
  const stack = draft.techStack.map((t) => t.choice).slice(0, 5);
  const choices = listText(stack);
  const builtOn = draft.existingStack === "" ? t` It builds on ${choices}.` : t` New in the tech stack: ${choices}.`;
  const opening = t`The HLD is ready: **${draft.title}**.` + (stack.length > 0 ? builtOn : "");
  const decisions = draft.decisions.slice(0, 3).map((d) => `- ${d.decision}: ${lowerFirst(d.reason)}`);
  return decisions.length === 0 ? opening : `${opening}\n\n${t`The main decisions:`}\n${decisions.join("\n")}`;
}

/** "a", "a and b", "a, b and c". */
function listText(items: readonly string[]): string {
  return items.length <= 1 ? items.join("") : t`${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** `text` starting with a lower-case letter, unless it starts with an acronym or a name in capitals. */
function lowerFirst(text: string): string {
  return /^[A-Z][a-z]/.test(text) ? `${text[0]?.toLowerCase()}${text.slice(1)}` : text;
}

/**
 * The note that confirms the user's answers before the HLD is written: each answer in their words (cut short when
 * long), the questions they left to the planner, and that the HLD is being written now.
 */
export function answersNote(answers: readonly QuestionAndAnswer[]): string {
  const given = answers.filter((a) => a.answer !== NO_ANSWER).map((a) => `- ${clip(a.answer, 160)}`);
  const left = answers.filter((a) => a.answer === NO_ANSWER).map((a) => `- ${clip(a.question, 160)}`);
  const parts: string[] = [];
  if (given.length > 0) parts.push(`${t`Got it, going with:`}\n${given.join("\n")}`);
  if (left.length > 0)
    parts.push(
      `${t`You left ${left.length === 1 ? "this" : "these"} to me, so I'll decide and note it as an assumption:`}\n${left.join("\n")}`,
    );
  parts.push(t`Writing the HLD now: the design, the tech stack, the risks and the checks it will run.`);
  return parts.join("\n\n");
}

/** `text` on one line, cut to about `max` characters at a word. */
function clip(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${space > max / 2 ? cut.slice(0, space) : cut}…`;
}
