import { fileKind } from "@larkcode/schema";

/** Files whose declarations the check reads: TypeScript and JavaScript. Other languages are not checked. */
const CHECKED_FILE_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/**
 * Exported declarations of support code: types, interfaces, enums and SCREAMING_CASE constants. Functions and classes
 * are left out, because a library's API is exported for callers outside the project.
 */
const SUPPORT_DECLARATION_PATTERN =
  /^\s*export\s+(?:declare\s+)?(const\s+enum|enum|interface|type|const)\s+([A-Za-z_$][\w$]*)/gm;

/** Lines that name a symbol without using it: imports and re-exports. */
const NAMING_ONLY_LINE_PATTERN = /^\s*(?:import\b.*\bfrom\b|export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\b).*$/gm;

/** A chunk's file before and after the chunk; `before` is undefined for a file the chunk creates. */
export interface ChunkFileChange {
  path: string;
  before: string | undefined;
  after: string;
}

/** A support declaration a chunk adds that no code in the chunk uses. */
export interface UnusedSupport {
  name: string;
  kind: string;
  path: string;
}

/**
 * The types, interfaces, enums and SCREAMING_CASE constants a chunk newly exports that nothing else in the chunk's
 * program code uses (tests don't count). Those belong to the first chunk whose code needs them: delivering them
 * earlier is designing from above instead of building forwards. Pure; only TypeScript and JavaScript files are read.
 */
export function unusedSupport(files: readonly ChunkFileChange[]): UnusedSupport[] {
  const code = files.filter((file) => CHECKED_FILE_PATTERN.test(file.path) && fileKind(file.path) !== "test");
  const usable = code.map((file) => file.after.replace(NAMING_ONLY_LINE_PATTERN, "")).join("\n");
  return code.flatMap((file) => {
    const before = new Set(declarations(file.before ?? "").map((d) => d.name));
    return declarations(file.after)
      .filter((d) => !before.has(d.name))
      .filter((d) => d.kind !== "const" || /^[A-Z][A-Z0-9_]*$/.test(d.name))
      .filter((d) => occurrences(usable, d.name) < 2)
      .map((d) => ({ ...d, path: file.path }));
  });
}

/** One line for the chunker per unused declaration: what it is, and where it belongs instead. */
export function unusedSupportIssues(unused: readonly UnusedSupport[]): string[] {
  return unused.map(
    (u) =>
      `${u.name} (${u.kind} in ${u.path}) is new in this chunk but no code in the chunk uses it. Leave it for the ` +
      "first chunk whose code needs it, or use it here.",
  );
}

function declarations(content: string): { name: string; kind: string }[] {
  return [...content.matchAll(SUPPORT_DECLARATION_PATTERN)].flatMap((match) => {
    const [, kind, name] = match;
    return kind === undefined || name === undefined ? [] : [{ kind: kind.replace(/\s+/, " "), name }];
  });
}

function occurrences(text: string, name: string): number {
  const escaped = name.replace(/[$]/g, "\\$");
  return text.match(new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, "g"))?.length ?? 0;
}
