import { resolve } from "node:path";
import { estimateTokens, type ModelProvider, type TextRequest, type TextResponse } from "@larkcode/providers";
import { type ActiveSkills, builtinSkillsOn, chatFileStandIn, type Role } from "@larkcode/schema";
import { z } from "zod";
import { listChatFiles } from "./chat-files.js";
import { withConversationLanguage } from "./conversation-language.js";
import { GitHelper } from "./git.js";
import { type InstructionFile, type InstructionsOptions, loadInstructions } from "./instructions.js";
import { type LanguageId, renderLanguageGuides, taskLanguages } from "./language-guides.js";
import { discoverSkills, PROJECT_SKILLS_DIR, readSkillBody, SKILL_FILE, type Skill } from "./skills.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import {
  combineUiKinds,
  specHasDesignDirection,
  type UiKind,
  uiKindOfFiles,
  uiKindOfText,
  uiSkillsFor,
} from "./ui-skills.js";

/**
 * The roles that get the project's instructions and skills: the ones that design, write and review code. The
 * explainer and the quizmaster explain code that already follows them.
 */
export const GUIDED_ROLES: readonly Role[] = ["planner", "chunker", "reconciler"];

/** A skill the current task uses, with its instructions. */
export interface ActiveSkill {
  skill: Skill;
  body: string;
}

/** What the user's instruction files and skills tell the models about a project. */
export interface ProjectGuidance {
  instructions: InstructionFile[];
  skills: Skill[];
  /**
   * The skills the current task uses that still exist: the ones the planner chose (`skills.json`), and the
   * design skills when the task has a user interface (see `taskUiKind`).
   */
  active: ActiveSkill[];
  /** The names of the files the user sent in the chat, which code can bring into the project. */
  chatFiles: string[];
  /** The languages of the current task, or of the project without one, whose guides the models get. */
  languages: readonly LanguageId[];
  /** Whether LarkCode adds its language guides: they go off with its built-in skills. */
  hasGuides: boolean;
  /** Files that couldn't be read or were left out, one sentence each. */
  problems: string[];
}

const NO_ACTIVE_SKILLS: ActiveSkills = { active: [] };

/** What there is to tell a task's languages by when there is no task. */
const NO_TASK = { request: "", techStack: [], planned: [] };

/** The part of the kept High Level Design that names the languages. */
const DraftStackSchema = z.looseObject({
  existingStack: z.string().default(""),
  techStack: z.array(z.looseObject({ choice: z.string() })),
});

/** Reads the project's and the user's instruction files and skills, and the skills the current task uses. */
export async function loadProjectGuidance(projectRoot: string, options: InstructionsOptions): Promise<ProjectGuidance> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const git = new GitHelper(root);
  const hasHarness = await store.exists();
  const files = await git.listFiles();
  const [config, chosen, uiKind, languages] = await Promise.all([
    hasHarness ? store.readConfig() : undefined,
    hasHarness ? store.readActiveSkills() : NO_ACTIVE_SKILLS,
    hasHarness ? taskUiKind(store) : undefined,
    hasHarness ? languagesOfTask(store, files) : taskLanguages({ ...NO_TASK, project: files }),
  ]);
  const builtin = config === undefined || builtinSkillsOn(config);
  const discovered = await discoverSkills(root, { ...options, builtin });
  const instructions = await loadInstructions(root, files, options);
  const inUse = new Set([...chosen.active, ...uiSkillsFor(uiKind)]);
  const activeSkills = discovered.skills.filter((skill) => inUse.has(skill.name));
  const active = await Promise.all(activeSkills.map(async (skill) => ({ skill, body: await readSkillBody(skill) })));
  return {
    instructions: instructions.files,
    skills: discovered.skills,
    active,
    chatFiles: await listChatFiles(root),
    hasGuides: builtin,
    languages: builtin ? languages : [],
    problems: [...instructions.problems, ...discovered.problems],
  };
}

/**
 * The kind of user interface the current task has, from the files its plan touches, the design direction in
 * `spec.md`, or the words of its request; undefined when it has none or there is no task yet.
 */
export async function taskUiKind(store: HarnessStore): Promise<UiKind> {
  const [plan, spec, request] = await Promise.all([
    store.readPlan().catch(() => undefined),
    store.readText(HARNESS_FILES.spec).catch(() => ""),
    store.readText(HARNESS_FILES.request).catch(() => ""),
  ]);
  const files = plan?.chunks.flatMap((chunk) => chunk.files) ?? [];
  const textKind = uiKindOfText(request);
  return combineUiKinds(
    uiKindOfFiles(files),
    textKind,
    // A design direction without telling words or files (a native app described plainly) still means a UI.
    specHasDesignDirection(spec) ? (textKind ?? uiKindOfText(spec) ?? "native") : undefined,
  );
}

/** The languages of the current task, from its plan, tech stack and request, and the project's `files`. */
async function languagesOfTask(store: HarnessStore, files: readonly string[]): Promise<LanguageId[]> {
  const [plan, drafts, request] = await Promise.all([
    store.readPlan().catch(() => undefined),
    store.readDesignDrafts().catch(() => undefined),
    store.readText(HARNESS_FILES.request).catch(() => ""),
  ]);
  return taskLanguages({
    request,
    techStack: techStackOf(drafts?.hld),
    planned: plan?.chunks.flatMap((chunk) => chunk.files) ?? [],
    project: files,
  });
}

/** The tech stack, unchanged and new, in a kept High Level Design; none when it has another shape. */
export function techStackOf(hld: unknown): string[] {
  const draft = DraftStackSchema.safeParse(hld);
  if (!draft.success) return [];
  const { existingStack, techStack } = draft.data;
  return [...(existingStack === "" ? [] : [existingStack]), ...techStack.map(({ choice }) => choice)];
}

/** Where a new skill goes, for every guided role, since a request can ask for one in a project that has none yet. */
const NEW_SKILLS_GUIDE =
  "# New skills\n\n" +
  "When the user asks you to make a skill (an Agent Skill: reusable instructions for AI coding agents), its files go " +
  `in the project at ${PROJECT_SKILLS_DIR}/<name>/, with a ${SKILL_FILE} that starts with YAML front matter giving ` +
  "its name and a description of when to use it. Never put a new skill anywhere else, such as .claude/skills.";

/** The guidance as text for the end of a role's system prompt. */
export function renderProjectGuidance(
  guidance: Omit<ProjectGuidance, "languages"> & { languages: readonly string[] },
): string {
  return [
    renderInstructions(guidance.instructions),
    renderSkills(guidance),
    NEW_SKILLS_GUIDE,
    renderChatFiles(guidance.chatFiles),
    renderLanguageGuides(guidance.languages),
  ]
    .filter((part) => part !== undefined)
    .join("\n\n");
}

/** The files the user sent in the chat, and how a model puts one in the project without writing it out. */
function renderChatFiles(names: readonly string[]): string | undefined {
  if (names.length === 0) return undefined;
  return (
    "# Files the user sent\n\n" +
    `These files came with the chat, sent by the user or fetched for them: ${names.join(", ")}. They are ` +
    "kept outside the project, so code can't refer to them there. When the task needs one in the project (a logo a page shows, a data file it loads), add it " +
    "where the project keeps such files (public/logo.png, say) like any other file it needs, and give as that file's " +
    `whole content its stand-in and nothing else, such as \`${chatFileStandIn(names[0] ?? "")}\`. LarkCode writes the ` +
    "real file in its place. Only bring in files the task uses, and never redraw or retype one."
  );
}

function renderInstructions(files: readonly InstructionFile[]): string | undefined {
  if (files.length === 0) return undefined;
  const blocks = files.map((file) => {
    const notes = [
      file.scope === "user" ? "the user's own, for every project" : undefined,
      file.appliesTo ? `applies to files under ${file.appliesTo}/` : undefined,
      file.importedBy ? `imported by ${file.importedBy}` : undefined,
    ].filter((note) => note !== undefined);
    const heading = notes.length === 0 ? file.label : `${file.label} (${notes.join("; ")})`;
    return `<instructions file="${heading}">\n${file.text}\n</instructions>`;
  });
  return (
    "# The project's instructions\n\n" +
    "The user keeps these instruction files (AGENTS.md, CLAUDE.md) for the coding agents that work on this " +
    "project. Follow their conventions, commands and constraints in everything you design and write for it; a file " +
    "about a folder applies to the files under that folder, and a later, more specific file wins over an earlier " +
    "one. Where they conflict with LarkCode's rules above (your output, the chunks and their line budget, what you " +
    "may change), LarkCode's rules win. Steps they give an agent for its own workflow, such as committing, pushing " +
    "or running tools, aren't yours to take.\n\n" +
    blocks.join("\n\n")
  );
}

function renderSkills(guidance: Pick<ProjectGuidance, "skills" | "active">): string | undefined {
  if (guidance.skills.length === 0) return undefined;
  const activeNames = new Set(guidance.active.map((a) => a.skill.name));
  const listed = guidance.skills.map(
    (skill) =>
      `- ${skill.name}${activeNames.has(skill.name) ? " (in use)" : ""}: ${skill.description} ` +
      (skill.scope === "builtin" ? "[built-in skill]" : `[${skill.scope} skill, ${skill.file}]`),
  );
  const active = guidance.active.map(({ skill, body }) =>
    skill.scope === "builtin"
      ? `<skill name="${skill.name}">\n${body}\n</skill>`
      : `<skill name="${skill.name}" folder="${skill.dir}">\n${body}\n</skill>\n` +
        `Paths in the ${skill.name} skill are relative to its folder.`,
  );
  return [
    "# Skills\n\n" +
      "Skills are folders of instructions (a SKILL.md, sometimes with scripts, references and assets) for a kind of " +
      "work. The user has these:\n" +
      listed.join("\n") +
      "\n\nWhen you design a task, choose the skills whose descriptions fit it. The skills in use for the current " +
      "task are given in full below: follow them like the project's instructions. To read a skill that isn't in use, " +
      "or a file a skill refers to, read it at the path shown, if you have a tool that reads files.",
    ...active,
  ].join("\n\n");
}

/** What of a request decides which guidance goes with it. */
type GuidedRequest = Pick<TextRequest, "omitSkills" | "languages">;

/**
 * `provider` with the project's guidance (see `loadProjectGuidance`) added to the end of each request's system
 * prompt. `load` is called on every request, so edits to the files, and the skills chosen for a new task, reach
 * the next model call. It is given the request, for its `omitSkills` and `languages`.
 */
export function withProjectGuidance(
  provider: ModelProvider,
  load: (request?: GuidedRequest) => Promise<string | undefined>,
): ModelProvider {
  return {
    id: provider.id,
    capabilities: {
      ...provider.capabilities,
      addedPromptTokens: async () => {
        const inner = (await provider.capabilities.addedPromptTokens?.()) ?? 0;
        return inner + estimateTokens((await load()) ?? "");
      },
    },
    async generateText(request: TextRequest): Promise<TextResponse> {
      const guidance = await load(request);
      return provider.generateText(guidance ? { ...request, system: `${request.system}\n\n${guidance}` } : request);
    },
  };
}

/**
 * `providerFor`, with each role in `GUIDED_ROLES` given the project's instructions and skills, and every role told which
 * language to write in (see `withConversationLanguage`). The one wrapping both
 * the CLI and the desktop app use.
 */
export function guidedProviders(
  projectRoot: string,
  providerFor: (role: Role) => ModelProvider,
  options: InstructionsOptions,
): (role: Role) => ModelProvider {
  const load = async ({ omitSkills = [], languages }: GuidedRequest = {}) => {
    const guidance = await loadProjectGuidance(projectRoot, options);
    // Only LarkCode's own: a skill the user wrote is theirs to have followed, whatever its name.
    const isOmitted = ({ skill }: ActiveSkill) => skill.scope === "builtin" && omitSkills.includes(skill.name);
    return renderProjectGuidance({
      ...guidance,
      active: guidance.active.filter((active) => !isOmitted(active)),
      // Turned off with the built-in skills, the guides stay out whatever the request is about.
      languages: guidance.hasGuides && languages !== undefined ? languages : guidance.languages,
    });
  };
  return (role) => {
    // Innermost, so the language comes last in the prompt, after instructions and skills that are mostly in English.
    const provider = withConversationLanguage(providerFor(role), role, projectRoot);
    return GUIDED_ROLES.includes(role) ? withProjectGuidance(provider, load) : provider;
  };
}
