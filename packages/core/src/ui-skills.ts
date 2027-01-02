import { extname } from "node:path";
import { msg } from "@larkcode/i18n";
import { isHeading } from "./document-language.js";

/**
 * The built-in design skills a task with a user interface always follows, whether or not the planner chose them:
 * the fundamentals, the visual direction and, for the web, the interface rules. A planner that leaves the skills
 * out (as weaker models do) would otherwise design and build the UI with no design guidance at all.
 */
export const UI_SKILLS = ["ui-design-fundamentals", "frontend-design"] as const;
/** The design skills that only apply to web interfaces: the interface rules, setting up a kit and tokens, and drawing SVG. */
export const WEB_UI_SKILLS = ["web-interface-guidelines", "design-system-setup", "svg-illustration"] as const;

/** The heading of the High Level Design's design direction in `spec.md` (see `renderSpec`). */
export const DESIGN_DIRECTION_HEADING = msg("## Design direction");

/** What kind of user interface a task has, if any. */
export type UiKind = "web" | "native" | "terminal" | undefined;

const WEB_WORDS =
  /\b(?:web ?sites?|web ?apps?|web ?pages?|landing pages?|front[- ]?end|browsers?|html|css|tailwind|next\.?js|vue|nuxt|svelte|angular|astro|electron)\b/i;
/** Case-sensitive, so "react to events" isn't React. */
const REACT = /\bReact\b/;
const NATIVE_WORDS =
  /\b(?:ios|ipad ?os|iphone|ipad|android|swift ?ui|uikit|app ?kit|jetpack compose|flutter|react native|mobile apps?|desktop apps?|wpf|winui|gtk|qt)\b/i;
/** Programs that draw their interface in a terminal; a plain command-line tool isn't one. */
const TERMINAL_WORDS =
  /\b(?:tui|terminal[- ](?:based )?(?:apps?|ui|games?|interfaces?|dashboards?|screens?|menus?|art)|text-based|ascii|n?curses|ratatui|bubble ?tea)\b/i;
const UI_WORDS =
  /\b(?:ui|ux|gui|user interfaces?|visual design|redesign|look and feel|screens?|dashboards?|styling|dark mode|buttons?|modals?|games?)\b/i;

/** Extensions of files that hold a web UI's markup or styles. */
export const WEB_EXTENSIONS: ReadonlySet<string> = new Set([
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".jsx",
  ".tsx",
  ".vue",
  ".svelte",
  ".astro",
  ".erb",
  ".ejs",
  ".hbs",
  ".njk",
  ".liquid",
  ".pug",
  ".haml",
  ".slim",
  ".mustache",
  ".jinja",
  ".jinja2",
  ".j2",
  ".twig",
  ".phtml",
  ".jsp",
  ".cshtml",
  ".razor",
  ".heex",
  ".eex",
  ".gohtml",
  ".templ",
]);
const NATIVE_EXTENSIONS = new Set([".swift", ".storyboard", ".xib", ".xaml", ".dart"]);

/** The kind of UI a request, spec or feedback describes, judged by its words. */
export function uiKindOfText(text: string): UiKind {
  if (WEB_WORDS.test(text) || REACT.test(text)) return "web";
  if (NATIVE_WORDS.test(text)) return "native";
  if (TERMINAL_WORDS.test(text)) return "terminal";
  return UI_WORDS.test(text) ? "web" : undefined;
}

/** The kind of UI a set of project files is, judged by their extensions. */
export function uiKindOfFiles(paths: readonly string[]): UiKind {
  const extensions = paths.map((path) => extname(path).toLowerCase());
  if (extensions.some((ext) => WEB_EXTENSIONS.has(ext))) return "web";
  return extensions.some((ext) => NATIVE_EXTENSIONS.has(ext)) ? "native" : undefined;
}

/** The first kind that is set: web wins over the others, since a web view usually sits in a native shell. */
export function combineUiKinds(...kinds: UiKind[]): UiKind {
  if (kinds.includes("web")) return "web";
  return kinds.find((kind) => kind !== undefined);
}

/** The design skills for a kind of UI; none without one. */
export function uiSkillsFor(kind: UiKind): string[] {
  if (kind === undefined) return [];
  return kind === "web" ? [...UI_SKILLS, ...WEB_UI_SKILLS] : [...UI_SKILLS];
}

/** Whether a `spec.md` has a design direction, which only a task with a UI gets. */
export function specHasDesignDirection(spec: string): boolean {
  return spec.split("\n").some((line) => isHeading(line, DESIGN_DIRECTION_HEADING));
}
