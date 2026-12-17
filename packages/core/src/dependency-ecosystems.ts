import { builtinModules } from "node:module";
import { z } from "zod";

/**
 * How one language declares and imports third-party packages, for `undeclaredPackages`. Each reader errs on the side
 * of silence: an import it can't place is never reported, since a false alarm would send the chunker to add a package
 * that doesn't exist.
 */
export interface Ecosystem {
  /** The source files it reads imports from. */
  sourceFile: RegExp;
  /** Manifest file names, most important first. All of them in one folder count together. */
  manifests: readonly string[];
  /** The third-party packages a source file imports, as the code names them, without repeats. */
  imports(text: string): string[];
  /** Names a source file defines itself (Rust's `mod x;`), which its imports may use without a dependency. */
  localNames?(text: string): Set<string>;
  /** Whether a manifest declares an imported name; undefined when the manifest can't be read with confidence. */
  declared(text: string): ((name: string) => boolean) | undefined;
  /** Where in the manifest a dependency goes, for the chunker. */
  where: string;
}

const JAVASCRIPT: Ecosystem = {
  sourceFile: /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i,
  manifests: ["package.json"],
  imports: (text) =>
    unique(
      [
        /\b(?:import|export)\s[^'"`;]*?\sfrom\s*["']([^"'\n]+)["']/g,
        /\bimport\s*["']([^"'\n]+)["']/g,
        /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
        /\brequire\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
      ].flatMap((pattern) => [...text.matchAll(pattern)].map((m) => npmPackage(m[1] ?? ""))),
    ),
  declared: (text) => {
    const manifest = PackageJsonSchema.safeParse(parseJson(text));
    if (!manifest.success) return undefined;
    const { name, dependencies, devDependencies, peerDependencies, optionalDependencies } = manifest.data;
    const names = new Set([
      ...(name === undefined ? [] : [name]),
      ...[dependencies, devDependencies, peerDependencies, optionalDependencies].flatMap((d) => Object.keys(d ?? {})),
    ]);
    return (imported) => names.has(imported);
  },
  where: "dependencies (devDependencies for a test or build tool)",
};

const PackageJsonSchema = z.looseObject({
  name: z.string().optional(),
  dependencies: z.record(z.string(), z.unknown()).optional(),
  devDependencies: z.record(z.string(), z.unknown()).optional(),
  peerDependencies: z.record(z.string(), z.unknown()).optional(),
  optionalDependencies: z.record(z.string(), z.unknown()).optional(),
});

const NODE_BUILTINS: ReadonlySet<string> = new Set(builtinModules);

/** The npm package a specifier names (`@scope/name` or `name`), or undefined for a path, builtin, URL or alias. */
function npmPackage(specifier: string): string | undefined {
  if (specifier === "" || /^[./~#]/.test(specifier) || /^[a-z][a-z0-9+.-]*:/i.test(specifier)) return undefined;
  const parts = specifier.split("/");
  const isScoped = specifier.startsWith("@");
  if (isScoped && (parts.length < 2 || parts[0] === "@")) return undefined;
  const name = isScoped ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
  if (NODE_BUILTINS.has(name) || NODE_BUILTINS.has(specifier)) return undefined;
  return /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/i.test(name) ? name : undefined;
}

const PYTHON: Ecosystem = {
  sourceFile: /\.pyi?$/i,
  manifests: [
    "pyproject.toml",
    "requirements.txt",
    "requirements-dev.txt",
    "requirements-test.txt",
    "dev-requirements.txt",
    "Pipfile",
    // These run code or are rarely the whole story; when present, the check stays silent.
    "setup.py",
    "setup.cfg",
  ],
  imports: (text) =>
    unique(
      [...text.matchAll(/^[ \t]*(?:from[ \t]+([A-Za-z_][\w.]*)[ \t]+import\b|import[ \t]+([^\n#]+))/gm)].flatMap(
        (m) => {
          // `import a, b.c as d` names several modules; `from . import x` (relative) names none.
          const modules =
            m[1] !== undefined ? [m[1]] : (m[2] ?? "").split(",").map((part) => part.trim().split(/\s/)[0]);
          return modules.map((module) => pythonPackage(module ?? ""));
        },
      ),
    ),
  declared: (text) => {
    const names = pythonDeclared(text);
    if (names === undefined) return undefined;
    const normalised = new Set([...names].map(normalisePython));
    return (imported) =>
      normalised.has(normalisePython(imported)) ||
      (PYTHON_DISTRIBUTIONS[imported] ?? []).some((dist) => normalised.has(normalisePython(dist)));
  },
  where: "its dependencies (a test or dev group for a test or build tool)",
};

/** The top-level module of a Python import, or undefined for the standard library or a relative import. */
function pythonPackage(module: string): string | undefined {
  const top = module.split(".")[0] ?? "";
  if (top === "" || !/^[A-Za-z_]\w*$/.test(top) || PYTHON_STDLIB.has(top)) return undefined;
  return top;
}

/** PEP 503 normalisation, with `_` and `.` as `-`, so `PyYAML`, `pyyaml` and `py_yaml` match. */
function normalisePython(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}

/** The distribution names a Python manifest declares, or undefined for one LarkCode can't read (setup.py). */
function pythonDeclared(text: string): Set<string> | undefined {
  // setup.py and setup.cfg can't be told apart from their text alone: both are read as "unknown".
  if (/\bsetup\s*\(/.test(text) || /^\[(?:metadata|options)\]/m.test(text)) return undefined;
  const names = new Set<string>();
  const requirement = /^\s*["']?([A-Za-z0-9][A-Za-z0-9._-]*)/;
  const isToml = /^\s*\[[^\]]+\]\s*$/m.test(text);
  if (!isToml) {
    // requirements.txt: one requirement per line; options (-r, -e, --index-url) and URLs are skipped.
    for (const line of text.split("\n")) {
      if (/^\s*(?:#|-|$)/.test(line) || line.includes("://")) continue;
      const name = requirement.exec(line)?.[1];
      if (name !== undefined) names.add(name);
    }
    return names;
  }
  // pyproject.toml (PEP 621, Poetry, uv, PDM dependency groups) and Pipfile: names in dependency arrays, and keys of
  // dependency tables.
  for (const array of text.matchAll(/^\s*[\w-]*dependencies\s*=\s*\[([\s\S]*?)\]/gim)) {
    for (const item of (array[1] ?? "").matchAll(/["']([A-Za-z0-9][A-Za-z0-9._-]*)/g)) names.add(item[1] ?? "");
  }
  let isDependencyTable = false;
  for (const line of text.split("\n")) {
    const table = /^\s*\[([^\]]+)\]\s*$/.exec(line)?.[1];
    if (table !== undefined) {
      isDependencyTable =
        /(?:^|\.)(?:dependencies|dev-dependencies|packages|dev-packages|group\.[\w-]+\.dependencies)$/i.test(
          table.trim(),
        ) || /^(?:dependency-groups|project\.optional-dependencies)$/.test(table.trim());
      continue;
    }
    if (!isDependencyTable) continue;
    const key = /^\s*["']?([A-Za-z0-9][A-Za-z0-9._-]*)["']?\s*=/.exec(line)?.[1];
    if (key !== undefined) names.add(key);
    for (const item of line.matchAll(/["']([A-Za-z0-9][A-Za-z0-9._-]*)[^"']*["']/g)) names.add(item[1] ?? "");
  }
  return names;
}

/** Modules whose distribution has another name. Only well-known ones: an unknown module is matched by name. */
const PYTHON_DISTRIBUTIONS: Readonly<Record<string, readonly string[]>> = {
  yaml: ["PyYAML"],
  cv2: ["opencv-python", "opencv-python-headless", "opencv-contrib-python"],
  PIL: ["Pillow"],
  sklearn: ["scikit-learn"],
  skimage: ["scikit-image"],
  bs4: ["beautifulsoup4"],
  dotenv: ["python-dotenv"],
  jwt: ["PyJWT"],
  dateutil: ["python-dateutil"],
  attr: ["attrs"],
  Crypto: ["pycryptodome"],
  serial: ["pyserial"],
  magic: ["python-magic"],
  docx: ["python-docx"],
  pptx: ["python-pptx"],
  fitz: ["PyMuPDF"],
  OpenSSL: ["pyOpenSSL"],
  gi: ["PyGObject"],
  win32api: ["pywin32"],
  telegram: ["python-telegram-bot"],
  discord: ["discord.py"],
  MySQLdb: ["mysqlclient"],
  psycopg2: ["psycopg2-binary"],
  google: ["protobuf", "google-cloud-storage", "google-api-python-client", "google-auth", "google-generativeai"],
  jose: ["python-jose"],
  multipart: ["python-multipart"],
  socketio: ["python-socketio"],
  engineio: ["python-engineio"],
  slugify: ["python-slugify"],
  git: ["GitPython"],
  github: ["PyGithub"],
  zmq: ["pyzmq"],
  usb: ["pyusb"],
  nacl: ["PyNaCl"],
  markdown: ["Markdown"],
};

/** The standard library's top-level modules (Python 3.13, plus those removed since 3.8), and `__future__`. */
const PYTHON_STDLIB: ReadonlySet<string> = new Set(
  (
    "__future__ abc argparse array ast asynchat asyncio asyncore atexit audioop base64 bdb binascii bisect builtins " +
    "bz2 cProfile calendar cgi cgitb chunk cmath cmd code codecs codeop collections colorsys compileall concurrent " +
    "configparser contextlib contextvars copy copyreg crypt csv ctypes curses dataclasses datetime dbm decimal " +
    "difflib dis distutils doctest email encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch " +
    "fractions ftplib functools gc genericpath getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html " +
    "http idlelib imaplib imghdr imp importlib inspect io ipaddress itertools json keyword lib2to3 linecache locale " +
    "logging lzma mailbox mailcap marshal math mimetypes mmap modulefinder msilib msvcrt multiprocessing netrc nis " +
    "nntplib nt ntpath nturl2path numbers opcode operator optparse os ossaudiodev pathlib pdb pickle pickletools pipes " +
    "pkgutil platform plistlib poplib posix posixpath pprint profile pstats pty pwd py_compile pyclbr pydoc " +
    "pydoc_data pyexpat queue quopri random re readline reprlib resource rlcompleter runpy sched secrets select " +
    "selectors shelve shlex shutil signal site smtpd smtplib sndhdr socket socketserver spwd sqlite3 sre_compile " +
    "sre_constants sre_parse ssl stat statistics string stringprep struct subprocess sunau symtable sys sysconfig " +
    "syslog tabnanny tarfile telnetlib tempfile termios textwrap this threading time timeit tkinter token tokenize " +
    "tomllib trace traceback tracemalloc tty turtle turtledemo types typing unicodedata unittest urllib uu uuid venv " +
    "warnings wave weakref webbrowser winreg winsound wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo"
  ).split(" "),
);

const GO: Ecosystem = {
  sourceFile: /\.go$/,
  manifests: ["go.mod"],
  imports: (text) => {
    const paths = [
      ...[...text.matchAll(/^\s*import\s+(?:[\w.]+\s+)?"([^"]+)"/gm)].map((m) => m[1]),
      ...[...text.matchAll(/^\s*import\s*\(([\s\S]*?)\)/gm)].flatMap((block) =>
        [...(block[1] ?? "").matchAll(/^\s*(?:[\w.]+\s+)?"([^"]+)"/gm)].map((m) => m[1]),
      ),
    ];
    // The standard library's paths have no dot in their first element ("fmt", "net/http").
    return unique(paths.map((path) => (path !== undefined && path.split("/")[0]?.includes(".") ? path : undefined)));
  },
  declared: (text) => {
    const own = /^\s*module\s+(\S+)/m.exec(text)?.[1];
    if (own === undefined) return undefined;
    const required = [
      ...[...text.matchAll(/^\s*require\s+(\S+)\s+\S+/gm)].map((m) => m[1]),
      ...[...text.matchAll(/^\s*require\s*\(([\s\S]*?)\)/gm)].flatMap((block) =>
        [...(block[1] ?? "").matchAll(/^\s*(\S+)\s+v\S+/gm)].map((m) => m[1]),
      ),
    ].filter((path): path is string => path !== undefined);
    const modules = [own, ...required];
    return (imported) => modules.some((module) => imported === module || imported.startsWith(`${module}/`));
  },
  where: "require (run `go get <module>` in the setup command, or add a require line)",
};

const RUST: Ecosystem = {
  sourceFile: /\.rs$/,
  manifests: ["Cargo.toml"],
  imports: (text) =>
    unique(
      [...text.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:use\s+(?:::)?|extern\s+crate\s+)([A-Za-z_]\w*)/gm)].map((m) =>
        RUST_BUILTIN_CRATES.has(m[1] ?? "") ? undefined : m[1],
      ),
    ),
  localNames: (text) =>
    new Set([...text.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)/gm)].map((m) => m[1] ?? "")),
  declared: (text) => {
    if (!/^\s*\[package\]|^\s*\[workspace\]/m.test(text)) return undefined;
    const names = new Set<string>();
    const own = /^\s*\[package\][^[]*?^\s*name\s*=\s*"([^"]+)"/ms.exec(text)?.[1];
    if (own !== undefined) names.add(own);
    let isDependencyTable = false;
    for (const line of text.split("\n")) {
      const table = /^\s*\[([^\]]+)\]\s*$/.exec(line)?.[1]?.trim();
      if (table !== undefined) {
        // [dependencies.serde] names the crate in the header itself.
        const named = /(?:^|\.)(?:dev-|build-)?dependencies\.([\w-]+)$/.exec(table)?.[1];
        if (named !== undefined) names.add(named);
        isDependencyTable = /(?:^|\.)(?:dev-|build-)?dependencies$/.test(table);
        continue;
      }
      const key = isDependencyTable ? /^\s*([\w-]+)\s*[.=]/.exec(line)?.[1] : undefined;
      if (key !== undefined) names.add(key);
    }
    const normalised = new Set([...names].map((name) => name.replace(/-/g, "_")));
    return (imported) => normalised.has(imported);
  },
  where: "[dependencies] ([dev-dependencies] for a test-only crate)",
};

/** Paths a Rust `use` can start with that aren't crates from Cargo.toml. */
const RUST_BUILTIN_CRATES: ReadonlySet<string> = new Set([
  "std",
  "core",
  "alloc",
  "crate",
  "self",
  "super",
  "proc_macro",
  "test",
]);

/** Every ecosystem `undeclaredPackages` checks. Languages not listed here aren't checked. */
export const ECOSYSTEMS: readonly Ecosystem[] = [JAVASCRIPT, PYTHON, GO, RUST];

function unique(names: readonly (string | undefined)[]): string[] {
  return [...new Set(names.filter((name): name is string => name !== undefined && name !== ""))];
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
