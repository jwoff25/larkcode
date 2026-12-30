import type { ModelProvider } from "@larkcode/providers";
import type { PlanChunk } from "@larkcode/schema";
import { LANGUAGE_GUIDE_FILES } from "./language-guides.generated.js";

/**
 * LarkCode's language guides (`language-guides/` in the core package): for each language, the commands that install,
 * build and test a project, what tends to break a setup, and the mistakes to look out for. A model gets only the guides
 * of the languages its request is about.
 */
export type LanguageId = keyof typeof LANGUAGE_GUIDE_FILES;

/** Most guides one request carries: past a few languages, they would cost more attention than they save. */
export const MAX_LANGUAGE_GUIDES = 4;

/** A language with a smaller share of a project's code than this isn't what the project is written in. */
const MIN_SHARE = 0.1;

interface Language {
  files: RegExp;
  /** The language, or a framework that implies it, in a request or a tech stack. */
  words: readonly RegExp[];
  /** Written inside other languages' files, so a chunk's words tell of it as well as its files do. */
  isEmbedded?: boolean;
}

/** What people build in a language, after its name, which tells "a Go service" from "go home". */
const THINGS =
  "\\d|apps?|programs?|projects?|code|engines?|games?|servers?|services?|backends?|apis?|clis?|tools?|modules?|" +
  "packages?|crates?|gems?|scripts?|librar(?:y|ies)|binar(?:y|ies)|workspaces?|standard library|toolchain";

/** For a name that is also an everyday word: "in go", "a Rust game", or the name by itself, as in an answer or a stack. */
function ambiguous(name: string, others?: string): RegExp {
  const forms = [`\\b(?:in|using) ${name}\\b`, `\\b${name} (?:${THINGS})\\b`, `^\\s*${name}\\s*(?:$|[,;:(+/&])`];
  return new RegExp([...forms, ...(others === undefined ? [] : [`\\b(?:${others})\\b`])].join("|"), "im");
}

const LANGUAGES: Readonly<Record<LanguageId, Language>> = {
  javascript: {
    files: /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$|(?:^|\/)(?:package|tsconfig[^/]*)\.json$/i,
    words: [
      /\b(?:typescript|javascript|node\.?js|next\.?js|nuxt|react (?:native|apps?)|sveltekit|vite)\b/i,
      /\b(?:React|Vue|Svelte|Angular|Astro|Electron|Deno|Bun|Node \d+)\b/,
    ],
  },
  python: {
    files: /\.(?:pyi?|ipynb)$|(?:^|\/)(?:pyproject\.toml|Pipfile|setup\.cfg|requirements[^/]*\.txt)$/i,
    words: [/\b(?:python3?|django|flask|fastapi|pytest|pandas|numpy|pytorch|pygame)\b/i],
  },
  go: { files: /\.go$|(?:^|\/)go\.(?:mod|work)$/, words: [ambiguous("go", "golang")] },
  rust: { files: /\.rs$|(?:^|\/)Cargo\.toml$/, words: [ambiguous("rust", "axum|tokio|macroquad|tauri|ratatui")] },
  java: { files: /\.java$|(?:^|\/)pom\.xml$/, words: [/\b(?:java|spring boot|maven|quarkus|javafx)\b/i] },
  kotlin: { files: /\.kt$|(?<!\.gradle)\.kts$/, words: [/\b(?:kotlin|jetpack compose|ktor)\b/i] },
  csharp: {
    files: /\.(?:cs|csx|csproj|razor|cshtml|slnx?)$/i,
    words: [/\bC#|(?<![\w.])\.NET\b|\b(?:csharp|dotnet|ASP\.NET|Blazor|WPF|WinForms|MAUI)\b|\bUnity\b/],
  },
  cpp: {
    files: /\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx|ino)$|(?:^|\/)CMakeLists\.txt$/i,
    words: [/\bC\+\+|\bcmake\b|\bin C(?![\w#+])|^\s*C\s*(?:$|[,;(]|\d)/m],
  },
  swift: { files: /\.swift$|\.xcodeproj\//, words: [ambiguous("swift", "swiftui|uikit|appkit|xcode")] },
  ruby: {
    files: /\.(?:rb|rake|erb|gemspec)$|(?:^|\/)(?:Gemfile|Rakefile)$/,
    words: [ambiguous("ruby", `ruby on rails|rails (?:${THINGS})|sinatra|rspec`)],
  },
  php: { files: /\.php$|(?:^|\/)composer\.json$/i, words: [/\b(?:php|laravel|symfony|wordpress)\b/i] },
  dart: { files: /\.dart$|(?:^|\/)pubspec\.yaml$/, words: [ambiguous("dart", "flutter")] },
  elixir: { files: /\.(?:exs?|heex|leex)$/, words: [/\b(?:elixir|phoenix liveview|liveview)\b/i] },
  shell: { files: /\.(?:sh|bash|zsh|bats)$/, words: [/\b(?:bash|zsh|shell scripts?)\b/i] },
  sql: {
    files: /\.(?:sql|prisma)$|(?:^|\/)migrations?\//i,
    words: [/\b(?:sql|sqlite3?|postgres(?:ql)?|mysql|mariadb|supabase)\b/i],
    isEmbedded: true,
  },
};

const LANGUAGE_IDS = Object.keys(LANGUAGES) as LanguageId[];

/**
 * The languages that files are written in, by their names, the one with the most files first.
 * @param minShare leaves out a language with a smaller share of the files that are in any language.
 */
export function languagesOfFiles(paths: readonly string[], minShare = 0): LanguageId[] {
  const counted = LANGUAGE_IDS.map((id) => ({
    id,
    count: paths.filter((path) => LANGUAGES[id].files.test(path)).length,
  }));
  const total = counted.reduce((sum, { count }) => sum + count, 0);
  return counted
    .filter(({ count }) => count > 0 && count / total >= minShare)
    .sort((a, b) => b.count - a.count)
    .map(({ id }) => id);
}

/** The languages a request, an answer or a tech stack names, itself or by a framework. */
export function languagesOfText(text: string): LanguageId[] {
  return LANGUAGE_IDS.filter((id) => LANGUAGES[id].words.some((words) => words.test(text)));
}

/** What tells a task's languages, before and after it is planned. */
export interface TaskLanguageSigns {
  /** The user's words: the request, answers, feedback. */
  request: string;
  /** The tech stack of the High Level Design, once there is one. */
  techStack: readonly string[];
  /** The files the plan's chunks touch, once there is a plan. */
  planned: readonly string[];
  /** The project's files. */
  project: readonly string[];
}

/** The languages of a task: those its plan's files are in, or without a plan those it names and the project is in. */
export function taskLanguages({ request, techStack, planned, project }: TaskLanguageSigns): LanguageId[] {
  const named = languagesOfText([request, ...techStack].join("\n"));
  const inPlan = languagesOfFiles(planned, MIN_SHARE);
  if (inPlan.length === 0) return firstGuides([...named, ...languagesOfFiles(project, MIN_SHARE)]);
  return firstGuides([...inPlan, ...named.filter((id) => LANGUAGES[id].isEmbedded)]);
}

/** The languages of one chunk; undefined when its files don't tell (it lists none, or only settings and documents). */
export function chunkLanguages(chunk: Pick<PlanChunk, "title" | "intent" | "files">): LanguageId[] | undefined {
  const inFiles = languagesOfFiles(chunk.files);
  if (inFiles.length === 0) return undefined;
  const embedded = languagesOfText(`${chunk.title}\n${chunk.intent}`).filter((id) => LANGUAGES[id].isEmbedded);
  return firstGuides([...inFiles, ...embedded]);
}

/** In a fixed order, so requests about the same languages begin alike and the provider's prompt cache holds. */
function firstGuides(ids: readonly LanguageId[]): LanguageId[] {
  const first = new Set([...new Set(ids)].slice(0, MAX_LANGUAGE_GUIDES));
  return LANGUAGE_IDS.filter((id) => first.has(id));
}

/** `provider`, with each request saying which languages it is about; undefined leaves that to the task. */
export function aboutLanguages(provider: ModelProvider, languages: readonly LanguageId[] | undefined): ModelProvider {
  if (languages === undefined) return provider;
  return {
    id: provider.id,
    capabilities: provider.capabilities,
    generateText: (request) => provider.generateText({ ...request, languages }),
  };
}

/** A language's name as people write it, from its guide's heading. */
export function languageName(id: LanguageId): string {
  return LANGUAGE_GUIDE_FILES[id].split("\n", 1)[0]?.replace(/^# /, "") ?? id;
}

/** The guides for `ids`, for the end of a system prompt; undefined without any. Ids without a guide are ignored. */
export function renderLanguageGuides(ids: readonly string[]): string | undefined {
  const known = LANGUAGE_IDS.filter((id) => ids.includes(id));
  if (known.length === 0) return undefined;
  return [
    "# Language guides\n\n" +
      "For the languages of this work: how such projects are built and tested, and what goes wrong most. The project " +
      "itself comes first: where its instructions, its check commands, the tools and versions it uses or its code " +
      "differ from a guide, follow the project. Use what applies, and don't change code only to match a guide.",
    ...known.map((id) => LANGUAGE_GUIDE_FILES[id].trim().replace(/^# /, "## ")),
  ].join("\n\n");
}
