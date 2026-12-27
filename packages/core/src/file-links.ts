import { posix } from "node:path";

/** Quoted text that could name a file: `"./cart.js"`, `'@/lib/api'`, `"/src/main.jsx"`. */
const QUOTED = /["'`]([^"'`\s]{2,200})["'`]/g;

/** A line that loads code by module name: `from app.models import User`, `use crate::cart;`, `import com.shop.Cart;`. */
const IMPORT_LINE =
  /^\s*(?:import|from|use|pub\s+(?:use|mod)|mod|require(?:_relative|_once)?|include(?:_once)?|using|alias|#include|@import|@use)\s+(?:static\s+)?["'<]?([\w.:/\\-]{2,200})/gm;

/** Names that stand for their folder when it is imported. */
const FOLDER_STEMS: ReadonlySet<string> = new Set(["index", "__init__", "mod"]);

/** Leading parts of a module name that stand for the project's own source folder. */
const ROOT_ALIASES: ReadonlySet<string> = new Set(["", "@", "~", "#", "crate", "self", "super", "$lib"]);

/**
 * The project files each file loads, by path: worked out from paths and text alone, in any language, so a name two
 * files share links to both. Misses what only a compiler could know, and never throws on odd code.
 */
export function fileLinks(files: readonly { path: string; content: string }[]): Map<string, Set<string>> {
  const byModule = new Map<string, string[]>();
  const byLastPart = new Map<string, string[]>();
  for (const { path } of files) {
    for (const name of moduleNames(path)) {
      add(byModule, name, path);
      add(byLastPart, posix.basename(name), name);
    }
  }

  const resolveModule = (from: string, specifier: string): string[] => {
    if (/^\.{1,2}\//.test(specifier)) {
      const target = posix.normalize(posix.join(posix.dirname(from), specifier));
      return byModule.get(target) ?? byModule.get(withoutExtension(target)) ?? [];
    }
    const parts = specifier.split(/::|[/\\]/);
    while (parts.length > 0 && ROOT_ALIASES.has(parts[0] ?? "")) parts.shift();
    // A dot separates module names in some languages and starts the extension in others, so both are tried.
    const target = parts.join("/");
    const dotted = target.replace(/\./g, "/");
    // An imported class or function may follow its module's name (`crate::cart::Cart`).
    for (const name of [target, withoutExtension(target), dotted, posix.dirname(dotted)]) {
      const found = (byLastPart.get(posix.basename(name)) ?? []).filter(
        (module) => module === name || module.endsWith(`/${name}`),
      );
      // One bare word ("react") is a package far more often than a file, unless the file is at the top.
      const matches = name.includes("/") ? found : found.filter((module) => module === name);
      if (matches.length > 0) return matches.flatMap((module) => byModule.get(module) ?? []);
    }
    return [];
  };

  return new Map(
    files.map(({ path, content }) => {
      const specifiers = [...content.matchAll(QUOTED), ...content.matchAll(IMPORT_LINE)].flatMap((m) => m[1] ?? []);
      const targets = [...new Set(specifiers)].flatMap((specifier) => resolveModule(path, specifier));
      return [path, new Set(targets.filter((target) => target !== path))];
    }),
  );
}

/** The names other files load `path` by: with and without its extension, and its folder's for an index file. */
function moduleNames(path: string): string[] {
  const bare = withoutExtension(path);
  const names = [path, bare];
  if (FOLDER_STEMS.has(posix.basename(bare)) && bare.includes("/")) names.push(posix.dirname(bare));
  return [...new Set(names)];
}

function withoutExtension(path: string): string {
  const extension = posix.extname(path);
  return extension === "" ? path : path.slice(0, -extension.length);
}

function add(map: Map<string, string[]>, key: string, value: string): void {
  const values = map.get(key);
  if (values === undefined) map.set(key, [value]);
  else if (!values.includes(value)) values.push(value);
}
