import { mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { chatFilesDir } from "./chat-files.js";
import { isDestructiveCommand } from "./command-risk.js";
import { LarkCodeError } from "./errors.js";
import {
  alwaysAllowChoices,
  alwaysAllowFor,
  decidePermission,
  defaultPermissionsFile,
  emptyPermissions,
  PermissionStore,
  type Permissions,
  PermissionsSchema,
  type ToolRequest,
} from "./permissions.js";
import { projectStateDir, projectsDir } from "./state-dir.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
// Paths go through resolve so the tests also hold on Windows, where "/work/app" becomes "C:\\work\\app".
const context = { projectRoot: resolve("/work/app"), home: resolve("/home/jw") };
const rules = (overrides: Partial<Permissions> = {}): Permissions => ({ ...emptyPermissions(), ...overrides });
const read = (path: string): ToolRequest => ({ tool: "read", path: resolve(path) });
const run = (cwd: string, ...command: string[]): ToolRequest => ({ tool: "run", cwd: resolve(cwd), command });

describe("decidePermission", () => {
  it("allows reading inside the project and asks outside it", () => {
    expect(decidePermission(read("/work/app/src/a.ts"), rules(), context).decision).toBe("allow");
    expect(decidePermission(read("/work/app"), rules(), context).decision).toBe("allow");
    expect(decidePermission(read("/work/app-other/a.ts"), rules(), context).decision).toBe("ask");
    expect(decidePermission(read("/etc/hosts"), rules(), context).decision).toBe("ask");
  });

  it("treats the additional directories like the project, with ~ as the home folder", () => {
    const permissions = rules({ additionalDirectories: ["~/notes", "/srv/shared"] });
    expect(decidePermission(read("/home/jw/notes/todo.md"), permissions, context).decision).toBe("allow");
    expect(decidePermission(read("/srv/shared"), permissions, context).decision).toBe("allow");
    expect(decidePermission(run("/home/jw/notes", "ls", "-la"), permissions, context).decision).toBe("allow");
    expect(decidePermission(read("/home/jw/secrets"), permissions, context).decision).toBe("ask");
  });

  it("runs read-only commands inside the working folders without asking, and asks for anything else", () => {
    expect(decidePermission(run("/work/app", "cat", "src/a.ts"), rules(), context).decision).toBe("allow");
    expect(decidePermission(run("/work/app", "ls"), rules(), context).decision).toBe("allow");
    expect(decidePermission(run("/elsewhere", "ls"), rules(), context).decision).toBe("ask");
    expect(decidePermission(run("/work/app", "cat", "/etc/passwd"), rules(), context).decision).toBe("ask");
    expect(decidePermission(run("/work/app", "cat", "../other/x"), rules(), context).decision).toBe("ask");
    expect(decidePermission(run("/work/app", "grep", "--file=/etc/x", "a"), rules(), context).decision).toBe("ask");
    expect(decidePermission(run("/work/app", "rm", "-rf", "dist"), rules(), context).decision).toBe("ask");
    expect(decidePermission(run("/work/app", "git", "status"), rules(), context).decision).toBe("ask");
  });

  it("never lets LarkCode's folder be deleted, or other projects' be changed, whatever the rules allow", () => {
    const permissions = rules({ allow: ["Bash"] });
    const decide = (...command: string[]) => decidePermission(run("/work/app", ...command), permissions, context);
    const state = projectStateDir("/work/app");
    expect(decide("rm", "-rf", state).decision).toBe("deny");
    expect(decide("rm", "-rf", dirname(projectsDir())).decision).toBe("deny");
    expect(decide("mv", state, "old").decision).toBe("deny");
    expect(decide("bash", "-c", `rm -rf ${state}`).decision).toBe("deny");
    expect(decide("bash", "-c", `rm -rf ${state}${sep}`).decision).toBe("deny");
    expect(decidePermission(run(state, "rm", "-rf", "."), permissions, context).decision).toBe("deny");
    expect(decide("rm", "-rf", state).reason).toContain("LarkCode's own state");
    const other = projectStateDir("/work/other");
    expect(decide("rm", "-rf", other).decision).toBe("deny");
    expect(decide("cp", join(other, "chat.json"), "chat.json").decision).toBe("deny");
    // Nothing of LarkCode's is in the project, so the user may have all of it wiped.
    expect(decide("rm", "-rf", ".").decision).toBe("allow");
    expect(decide("git", "clean", "-fdx").decision).toBe("allow");
  });

  it("looks at and copies from LarkCode's folder for the project without asking", () => {
    const decide = (cwd: string, ...command: string[]) =>
      decidePermission(run(cwd, ...command), rules(), context).decision;
    const state = projectStateDir("/work/app");
    const older = join(state, "attachments", "3892f0f3.png");
    expect(decidePermission(read(join(state, "spec.md")), rules(), context).decision).toBe("allow");
    expect(decide("/work/app", "ls", "-la", state)).toBe("allow");
    expect(decide(state, "ls")).toBe("allow");
    expect(decide(state, "file", "attachments/3892f0f3.png")).toBe("allow");
    expect(decide("/work/app", "sips", "-g", "pixelWidth", "-g", "pixelHeight", older)).toBe("allow");
    expect(decide("/work/app", "find", state, "-name", "*.png")).toBe("allow");
    expect(decide("/work/app", "cp", older, "public/images/screen.png")).toBe("allow");
    expect(decide("/work/app", "cp", "-n", join(chatFilesDir("/work/app"), "logo.png"), "public")).toBe("allow");
    expect(decide("/work/app", "mkdir", "-p", "public/images")).toBe("allow");
  });

  it("asks before anything that could change LarkCode's folder, or reach past it and the project", () => {
    const decide = (cwd: string, ...command: string[]) =>
      decidePermission(run(cwd, ...command), rules(), context).decision;
    const state = projectStateDir("/work/app");
    const logo = join(chatFilesDir("/work/app"), "logo.png");
    expect(decide("/work/app", "sips", "-Z", "200", logo)).toBe("ask");
    expect(decide("/work/app", "find", join(state, "attachments"), "-delete")).toBe("ask");
    expect(decide("/work/app", "find", state, "-delete")).toBe("deny");
    expect(decide("/work/app", "node", join(state, "x.mjs"))).toBe("ask");
    expect(decide("/work/app", "cp", logo, "/srv/logo.png")).toBe("ask");
    expect(decide("/work/app", "cp", logo, ".git/hooks/pre-commit")).toBe("ask");
    expect(decide("/work/app", "cp", "-t", "/srv", logo)).toBe("ask");
    expect(decide("/work/app", "mkdir", "../elsewhere")).toBe("ask");
  });

  it("asks every time before changing something in LarkCode's folder, even when a rule allows the command", () => {
    const permissions = rules({ allow: ["Bash"] });
    const state = projectStateDir("/work/app");
    const logo = join(chatFilesDir("/work/app"), "logo.png");
    const requests = [
      run("/work/app", "rm", logo),
      run("/work/app", "mv", logo, "public/logo.png"),
      run("/work/app", "cp", "public/logo.png", logo),
      run("/work/app", "cp", "chat.json", state),
      run(state, "touch", "x"),
      run("/work/app", "bash", "-c", `rm ${logo}`),
    ];
    for (const request of requests) {
      expect(decidePermission(request, permissions, context).decision).toBe("ask");
      expect(alwaysAllowFor(request, permissions, context)).toEqual({ rules: [], directories: [] });
    }
  });

  it("copies nothing into the project unasked when the chat only looks", () => {
    const logo = join(chatFilesDir("/work/app"), "logo.png");
    const looking = { ...context, isLookOnly: true };
    expect(decidePermission(run("/work/app", "cp", logo, "logo.png"), rules(), looking).decision).toBe("ask");
    expect(decidePermission(run("/work/app", "mkdir", "public"), rules(), looking).decision).toBe("ask");
    expect(decidePermission(run("/work/app", "file", logo), rules(), looking).decision).toBe("allow");
  });

  it("asks every time before a command that can delete files, and never remembers it", () => {
    expect(decidePermission(run("/work/app", "rm", "-rf", "dist"), rules(), context)).toMatchObject({
      decision: "ask",
      reason: "It can delete files or other work, so LarkCode asks every time",
    });
    expect(alwaysAllowFor(run("/work/app", "rm", "-rf", "dist"), rules(), context)).toEqual({
      rules: [],
      directories: [],
    });
    expect(alwaysAllowFor(run("/elsewhere", "bash", "-c", "ls"), rules(), context)).toEqual({
      rules: [],
      directories: [],
    });
    expect(isDestructiveCommand(["git", "reset", "--hard"])).toBe(true);
    expect(isDestructiveCommand(["git", "checkout", "."])).toBe(true);
    expect(isDestructiveCommand(["git", "clean", "-fd"])).toBe(true);
    expect(isDestructiveCommand(["git", "status"])).toBe(false);
    expect(isDestructiveCommand(["npm", "install"])).toBe(false);
  });

  it("matches Bash rules exactly or by prefix", () => {
    const permissions = rules({ allow: ["Bash(git status)", "Bash(npm run:*)"] });
    expect(decidePermission(run("/x", "git", "status"), permissions, context)).toMatchObject({
      decision: "allow",
      rule: "Bash(git status)",
    });
    expect(decidePermission(run("/x", "git", "status", "-s"), permissions, context).decision).toBe("ask");
    expect(decidePermission(run("/x", "npm", "run"), permissions, context).decision).toBe("allow");
    expect(decidePermission(run("/x", "npm", "run", "build"), permissions, context).decision).toBe("allow");
    expect(decidePermission(run("/x", "npm", "runner"), permissions, context).decision).toBe("ask");
  });

  it("matches Read rules by folder and by glob", () => {
    const permissions = rules({ allow: ["Read(~/docs)", "Read(/srv/*.log)", "Read(~/code/**/README.md)"] });
    expect(decidePermission(read("/home/jw/docs/a/b.md"), permissions, context).decision).toBe("allow");
    expect(decidePermission(read("/srv/app.log"), permissions, context).decision).toBe("allow");
    expect(decidePermission(read("/srv/old/app.log"), permissions, context).decision).toBe("ask");
    expect(decidePermission(read("/home/jw/code/x/y/README.md"), permissions, context).decision).toBe("allow");
    expect(decidePermission(read("/home/jw/code/x/y/index.ts"), permissions, context).decision).toBe("ask");
  });

  it("puts deny before ask before allow", () => {
    const permissions = rules({ allow: ["Bash", "Read"], ask: ["Bash(git push:*)"], deny: ["Read(~/.ssh/**)"] });
    expect(decidePermission(run("/x", "git", "push", "origin"), permissions, context).decision).toBe("ask");
    expect(decidePermission(run("/x", "make"), permissions, context).decision).toBe("allow");
    expect(decidePermission(read("/home/jw/.ssh/id_ed25519"), permissions, context)).toMatchObject({
      decision: "deny",
      rule: "Read(~/.ssh/**)",
    });
    expect(decidePermission(read("/home/jw/.ssh"), permissions, context).decision).toBe("deny");
  });

  it("denies a command whose path arguments a Read deny rule covers, even inside the project", () => {
    const permissions = rules({ deny: ["Read(./.env)"] });
    expect(decidePermission(run("/work/app", "cat", ".env"), permissions, context).decision).toBe("deny");
    expect(decidePermission(read("/work/app/.env"), permissions, context).decision).toBe("deny");
  });

  it("doesn't let a rule for a wider command cover one that deletes, unless it names it", () => {
    const decide = (allow: string, ...command: string[]) =>
      decidePermission(run("/work/app", ...command), rules({ allow: [allow] }), context).decision;
    expect(decide("Bash(find:*)", "find", ".", "-name", "x")).toBe("allow");
    expect(decide("Bash(find:*)", "find", ".", "-delete")).toBe("ask");
    expect(decide("Bash(git reset:*)", "git", "reset", "HEAD~")).toBe("allow");
    expect(decide("Bash(git reset:*)", "git", "reset", "--hard")).toBe("ask");
    expect(decide("Bash(git push:*)", "git", "push", "--force")).toBe("ask");
    expect(decide("Bash(rm:*)", "rm", "-rf", "dist")).toBe("allow");
    expect(decide("Bash(git reset --hard)", "git", "reset", "--hard")).toBe("allow");
    expect(decide("Bash", "find", ".", "-delete")).toBe("allow");
  });

  it("asks before a command prints an env file, but not before it searches for the name", () => {
    const decide = (...command: string[]) => decidePermission(run("/work/app", ...command), rules(), context).decision;
    expect(decide("cat", ".env")).toBe("ask");
    expect(decide("head", "-c", "20", "server/.env.local")).toBe("ask");
    expect(decide("grep", "KEY", ".env")).toBe("ask");
    expect(decide("grep", "-e", "KEY", ".env")).toBe("ask");
    expect(decide("grep", "-f.env", "KEY", "a.txt")).toBe("ask");
    expect(decide("grep", "--", "KEY", ".env")).toBe("ask");
    expect(decide("wc", "--files0-from=.env")).toBe("ask");
    expect(decide("cat", ".env.example")).toBe("allow");
    expect(decide("ls", "-la", ".env")).toBe("allow");
    expect(decide("grep", "-n", ".env", ".gitignore")).toBe("allow");
    expect(alwaysAllowFor(run("/work/app", "cat", ".env"), rules(), context)).toEqual({ rules: [], directories: [] });
  });

  it("asks for a command with no program", () => {
    expect(decidePermission(run("/work/app"), rules(), context).decision).toBe("ask");
  });
});

describe.skipIf(process.platform === "win32")("links", () => {
  /** A project with links to a file and a folder outside it, and to its own env file. */
  async function linkedProject() {
    const [root, other] = await Promise.all([realTempDir(), realTempDir()]);
    await mkdir(join(other, "dir"));
    await writeFile(join(other, "key"), "secret");
    await writeFile(join(root, "a.txt"), "a");
    await symlink(join(other, "key"), join(root, "notes.txt"));
    await symlink(join(other, "dir"), join(root, "docs"));
    await symlink(".env", join(root, "settings"));
    await writeFile(join(root, ".env"), "A=1");
    await symlink("a.txt", join(root, "same.txt"));
    await symlink("loop", join(root, "loop"));
    return { root, other };
  }
  const realTempDir = async () => realpath(await tempDir());

  it("follows a command's links before it decides", async () => {
    const { root, other } = await linkedProject();
    const linked = { projectRoot: root, home: context.home };
    const decide = (...command: string[]) => decidePermission(run(root, ...command), rules(), linked).decision;
    expect(decide("cat", "a.txt")).toBe("allow");
    expect(decide("cat", "same.txt")).toBe("allow");
    expect(decide("cat", "missing.txt")).toBe("allow");
    expect(decide("cat", "notes.txt")).toBe("ask");
    expect(decide("cat", "--", "notes.txt")).toBe("ask");
    expect(decide("cat", "docs/../key")).toBe("ask");
    expect(decide("grep", "-vfnotes.txt", "a.txt")).toBe("ask");
    expect(decide("cat", "settings")).toBe("ask");
    expect(decide("cat", "loop")).toBe("ask");
    const allowed = rules({ additionalDirectories: [other] });
    expect(decidePermission(run(root, "cat", "notes.txt"), allowed, linked).decision).toBe("allow");
    expect(alwaysAllowFor(run(root, "cat", "notes.txt"), rules(), linked).directories).toEqual([other]);
    // An extra folder that can't be followed must not break every other request.
    const broken = rules({ additionalDirectories: [join(root, "loop")] });
    expect(decidePermission(run(root, "cat", "a.txt"), broken, linked).decision).toBe("allow");
    const denied = rules({ deny: [`Read(${other})`] });
    expect(decidePermission(run(root, "cat", "notes.txt"), denied, linked).decision).toBe("deny");
  });

  it("doesn't copy or compare a linked or env file with LarkCode's folder unasked", async () => {
    const { root } = await linkedProject();
    const linked = { projectRoot: root, home: context.home };
    const file = join(projectStateDir(root), "spec.md");
    const decide = (...command: string[]) => decidePermission(run(root, ...command), rules(), linked).decision;
    expect(decide("diff", file, "a.txt")).toBe("allow");
    expect(decide("diff", file, "notes.txt")).toBe("ask");
    expect(decide("cp", file, ".env", ".")).toBe("ask");
  });

  it("applies a rule that names a link to what it leads to", async () => {
    const { root, other } = await linkedProject();
    const linked = { projectRoot: root, home: context.home };
    const decide = (rule: string, path: string) =>
      decidePermission(read(path), rules({ deny: [rule] }), linked).decision;
    expect(decide(`Read(${join(root, "docs")})`, join(other, "dir", "a"))).toBe("deny");
    expect(decide(`Read(${join(root, "docs")}/*.pem)`, join(other, "dir", "a.pem"))).toBe("deny");
    expect(decide(`Read(${join(root, "docs")}/**)`, join(other, "dir", "deep", "a"))).toBe("deny");
    expect(decide(`Read(${join(root, "docs")}/*.pem)`, join(other, "dir", "a"))).toBe("ask");
    expect(decide(`Read(${join(root, "docs")})`, join(other, "key"))).toBe("ask");
  });

  it("works in a project opened through a link", async () => {
    const { root, other } = await linkedProject();
    await symlink(root, join(other, "project"));
    const linked = { projectRoot: join(other, "project"), home: context.home };
    expect(decidePermission(run(root, "cat", "a.txt"), rules(), linked).decision).toBe("allow");
    expect(decidePermission(run(root, "cat", "notes.txt"), rules(), linked).decision).toBe("ask");
  });
});

describe("GitHub permissions", () => {
  const github = (repository: string, access: "read" | "write"): ToolRequest => ({
    tool: "github",
    repository,
    access,
    summary: "do it",
  });

  it("reads attached repositories without asking and asks for others", () => {
    const permissions = rules({ repositories: ["acme/app@dev"] });
    expect(decidePermission(github("acme/app", "read"), permissions, context).decision).toBe("allow");
    expect(decidePermission(github("Acme/App", "read"), permissions, context).decision).toBe("allow");
    expect(decidePermission(github("acme/other", "read"), permissions, context).decision).toBe("ask");
  });

  it("keeps writing off unless the user turns it on, and attaching a repository doesn't allow writes", () => {
    const attached = rules({ repositories: ["acme/app"] });
    expect(decidePermission(github("acme/app", "write"), attached, context)).toMatchObject({
      decision: "deny",
      reason: expect.stringMatching(/writing to GitHub is off/),
    });
    expect(decidePermission(github("acme/app", "write"), rules({ githubWrite: "ask" }), context).decision).toBe("ask");
    expect(decidePermission(github("acme/app", "write"), rules({ githubWrite: "allow" }), context).decision).toBe(
      "allow",
    );
  });

  it("matches GitHub and GitHubWrite rules by name or owner pattern, each for its own access", () => {
    const permissions = rules({ allow: ["GitHub(acme/*)", "GitHubWrite(acme/app)"], deny: ["GitHub(evil/x)"] });
    expect(decidePermission(github("acme/lib", "read"), permissions, context).decision).toBe("allow");
    expect(decidePermission(github("acme/app", "write"), permissions, context).decision).toBe("allow");
    expect(decidePermission(github("acme/lib", "write"), permissions, context).decision).toBe("deny");
    expect(decidePermission(github("evil/x", "read"), permissions, context).decision).toBe("deny");
    expect(decidePermission(github("acmex/lib", "read"), permissions, context).decision).toBe("ask");
    expect(decidePermission(github("x/y", "read"), rules({ allow: ["GitHub"] }), context).decision).toBe("allow");
  });

  it("lets a GitHubWrite allow rule skip the question when writes ask", () => {
    const permissions = rules({ githubWrite: "ask", allow: ["GitHubWrite(acme/app)"] });
    expect(decidePermission(github("acme/app", "write"), permissions, context).decision).toBe("allow");
    expect(alwaysAllowFor(github("acme/app", "write"), permissions, context)).toEqual({
      rules: ["GitHubWrite(acme/app)"],
      directories: [],
    });
    expect(alwaysAllowFor(github("acme/app", "read"), permissions, context).rules).toEqual(["GitHub(acme/app)"]);
  });

  it("saves attached repositories and the write setting, a project's own setting winning", async () => {
    const store = new PermissionStore(join(await tempDir(), "permissions.json"));
    const project = { kind: "project", projectRoot: "/work/app" } as const;
    await store.setGitHubWrite({ kind: "global" }, "ask");
    await store.add(project, { repositories: ["acme/app", "acme/app"] });
    expect(await store.forProject("/work/app")).toMatchObject({ repositories: ["acme/app"], githubWrite: "ask" });

    await store.setGitHubWrite(project, "off");
    expect((await store.forProject("/work/app")).githubWrite).toBe("off");
    await store.setGitHubWrite(project, undefined);
    expect((await store.forProject("/work/app")).githubWrite).toBe("ask");

    expect(await store.remove(project, "acme/app")).toBe(true);
    expect((await store.forProject("/work/app")).repositories).toEqual([]);
    expect((await store.rulesFor({ kind: "global" })).githubWrite).toBe("ask");
  });
});

describe("PermissionsSchema", () => {
  it("accepts Claude Code style rules and fills in missing lists", () => {
    expect(PermissionsSchema.parse({ allow: ["Read", "Bash(ls:*)", "Read(~/x/**)"] })).toEqual({
      allow: ["Read", "Bash(ls:*)", "Read(~/x/**)"],
      ask: [],
      deny: [],
      additionalDirectories: [],
      repositories: [],
    });
    expect(PermissionsSchema.safeParse({ allow: ["GitHub", "GitHubWrite(acme/*)"] }).success).toBe(true);
  });

  it("rejects rules for tools LarkCode doesn't have", () => {
    expect(PermissionsSchema.safeParse({ allow: ["Write(./src)"] }).success).toBe(false);
    expect(PermissionsSchema.safeParse({ deny: ["bash"] }).success).toBe(false);
  });
});

describe("alwaysAllowFor", () => {
  it("remembers the folder for a read outside the working folders", () => {
    expect(alwaysAllowFor(read("/home/jw/notes"), rules(), context)).toEqual({
      rules: [],
      directories: [resolve("/home/jw/notes")],
    });
    expect(alwaysAllowFor(read("/work/app/a.ts"), rules(), context)).toEqual({ rules: [], directories: [] });
  });

  it("remembers the command and its subcommand, and the folder it ran in", () => {
    expect(alwaysAllowFor(run("/srv/site", "git", "log", "-5"), rules(), context)).toEqual({
      rules: ["Bash(git log:*)"],
      directories: [resolve("/srv/site")],
    });
    expect(alwaysAllowFor(run("/work/app", "make", "-n"), rules(), context)).toEqual({
      rules: ["Bash(make:*)"],
      directories: [],
    });
  });

  it("remembers exactly the command when any arguments would allow anything", () => {
    const saved = (...command: string[]) => alwaysAllowFor(run("/work/app", ...command), rules(), context).rules;
    expect(saved("node", "script.mjs")).toEqual(["Bash(node script.mjs)"]);
    expect(saved("/usr/bin/python3.12", "-m", "pytest")).toEqual(["Bash(/usr/bin/python3.12 -m pytest)"]);
    expect(saved("find", ".", "-name", "x")).toEqual(["Bash(find . -name x)"]);
    expect(saved("git", "-C", "lib", "status")).toEqual(["Bash(git -C lib status)"]);
    expect(saved("pnpm", "dlx", "cowsay")).toEqual(["Bash(pnpm dlx cowsay)"]);
    // Commands that say what they do keep their wider rule.
    expect(saved("npm", "install", "left-pad")).toEqual(["Bash(npm install:*)"]);
    expect(saved("npm", "run", "build")).toEqual(["Bash(npm run:*)"]);
    // A rule can't tell where an argument with a space ends, and one ending in :* would be a prefix.
    expect(saved("node", "-e", "a b")).toEqual([]);
    expect(saved("node", ":*")).toEqual([]);
    expect(saved("node", "x".repeat(300))).toEqual([]);
  });

  it("needs no rule for a read-only command, only the folders it reached", () => {
    expect(alwaysAllowFor(run("/work/app", "cat", "/srv/x/notes.txt"), rules(), context)).toEqual({
      rules: [],
      directories: [resolve("/srv/x")],
    });
  });
});

describe("commandApproval", () => {
  const readOnly = rules({ commandApproval: "read-only" });
  const all = rules({ commandApproval: "all" });
  const decide = (permissions: Permissions, ...command: string[]) =>
    decidePermission(run("/work/app", ...command), permissions, context).decision;

  it("read-only runs commands that only read in the working folders, and asks for the rest", () => {
    expect(decide(rules(), "sed", "-n", "340,410p", "src/a.ts")).toBe("ask");
    expect(decide(readOnly, "sed", "-n", "340,410p", "src/a.ts")).toBe("allow");
    expect(decide(readOnly, "sed", "-n", "/start/,/end/p", "src/a.ts")).toBe("allow");
    expect(decide(readOnly, "sed", "-i", "s/a/b/", "src/a.ts")).toBe("ask");
    expect(decide(readOnly, "sed", "-n", "1p", "/etc/hosts")).toBe("ask");
    expect(decide(readOnly, "sed", "-n", "1p", ".env")).toBe("ask");
    expect(decide(readOnly, "npm", "install")).toBe("ask");
    expect(decide(readOnly, "rm", "a.ts")).toBe("ask");
  });

  it("read-only runs git only where a .git is, as another folder can hold settings that run programs", async () => {
    const root = await realpath(await tempDir());
    await mkdir(join(root, ".git"));
    await mkdir(join(root, "planted"));
    const here = { ...context, projectRoot: root };
    expect(decidePermission(run(root, "git", "log", "-3"), readOnly, here).decision).toBe("allow");
    expect(decidePermission(run(root, "git", "show", "HEAD:.env"), readOnly, here).decision).toBe("ask");
    expect(decidePermission(run(join(root, "planted"), "git", "status"), readOnly, here).decision).toBe("ask");
  });

  it("all runs any command and reads any file, but GitHub, rules and LarkCode's own files keep their say", () => {
    const logo = join(chatFilesDir("/work/app"), "logo.png");
    expect(decide(all, "npm", "install")).toBe("allow");
    expect(decide(all, "rm", "-rf", "dist")).toBe("allow");
    expect(decide(all, "cat", "/etc/hosts")).toBe("allow");
    expect(decidePermission(read("/etc/hosts"), all, context).decision).toBe("allow");
    expect(decide({ ...all, ask: ["Bash(git push:*)"] }, "git", "push")).toBe("ask");
    expect(decide({ ...all, deny: ["Read(/srv/keys)"] }, "sed", "-n", "p", "/srv/keys/a")).toBe("deny");
    expect(decide(all, "rm", logo)).toBe("ask");
    expect(decide(all, "rm", "-rf", projectStateDir("/work/app"))).toBe("deny");
    const write: ToolRequest = { tool: "github", repository: "acme/app", access: "write", summary: "comment" };
    expect(decidePermission(write, all, context).decision).toBe("deny");
  });

  it("all counts as read-only in a chat that only looks", () => {
    const looking = { ...context, isLookOnly: true };
    expect(decidePermission(run("/work/app", "sed", "-n", "1p", "a"), all, looking).decision).toBe("allow");
    expect(decidePermission(run("/work/app", "touch", "a"), all, looking).decision).toBe("ask");
  });

  it("is a project's own before every project's", async () => {
    const store = new PermissionStore(join(await tempDir(), "permissions.json"));
    await store.setCommandApproval({ kind: "global" }, "read-only");
    await store.setCommandApproval({ kind: "project", projectRoot: "/work/app" }, "ask");
    expect((await store.forProject("/work/app")).commandApproval).toBe("ask");
    expect((await store.forProject("/work/other")).commandApproval).toBe("read-only");
  });
});

describe("alwaysAllowChoices", () => {
  const choices = (...command: string[]) =>
    alwaysAllowChoices(run("/work/app", ...command), rules(), context).map(
      (choice) => choice.commandApproval ?? choice.rules,
    );

  it("offers the whole program, and every read-only command for one", () => {
    expect(choices("sed", "-n", "340,410p", "src/a.ts")).toEqual([["Bash(sed:*)"], "read-only"]);
    expect(choices("sed", "-i", "s/a/b/", "a.ts")).toEqual([["Bash(sed -i s/a/b/ a.ts)"], ["Bash(sed:*)"]]);
    expect(choices("npm", "run", "build")).toEqual([["Bash(npm run:*)"], ["Bash(npm:*)"]]);
    expect(choices("make", "-n")).toEqual([["Bash(make:*)"]]);
    expect(choices("node", "-e", "a b")).toEqual([["Bash(node:*)"]]);
  });

  it("never offers what deletes, or everything as the administrator", () => {
    expect(choices("rm", "a.ts")).toEqual([]);
    expect(choices("find", ".", "-delete")).toEqual([]);
    expect(choices("sudo", "make", "install")).toEqual([["Bash(sudo make install)"]]);
  });

  it("saves a wide rule that still asks before the program deletes", () => {
    const permissions = rules({ allow: ["Bash(git:*)", "Bash(sed *)"] });
    const decide = (...command: string[]) =>
      decidePermission(run("/work/app", ...command), permissions, context).decision;
    expect(decide("git", "commit", "-m", "x")).toBe("allow");
    expect(decide("git", "reset", "--hard")).toBe("ask");
    // `sed *` is another way to write `sed:*`.
    expect(decide("sed", "-i", "s/a/b/", "a.ts")).toBe("allow");
    expect(decide("sedate", "a")).toBe("ask");
  });
});

describe("PermissionStore", () => {
  it("starts empty when there is no file, and combines global and project rules", async () => {
    const store = new PermissionStore(join(await tempDir(), "permissions.json"));
    expect(await store.forProject("/work/app")).toEqual(emptyPermissions());

    await store.add({ kind: "global" }, { list: "deny", rules: ["Read(~/.ssh/**)"] });
    await store.add(
      { kind: "project", projectRoot: "/work/app" },
      { rules: ["Bash(git log:*)"], directories: ["~/x"] },
    );
    await store.add({ kind: "project", projectRoot: "/work/app" }, { rules: ["Bash(git log:*)"] });

    expect(await store.forProject("/work/app")).toEqual({
      allow: ["Bash(git log:*)"],
      ask: [],
      deny: ["Read(~/.ssh/**)"],
      additionalDirectories: ["~/x"],
      repositories: [],
    });
    expect(await store.forProject("/work/other")).toEqual(rules({ deny: ["Read(~/.ssh/**)"] }));
  });

  it("removes a rule or a folder and says whether it was there", async () => {
    const store = new PermissionStore(join(await tempDir(), "permissions.json"));
    await store.add({ kind: "global" }, { rules: ["Bash(ls:*)"], directories: ["/srv"] });

    expect(await store.remove({ kind: "global" }, "/srv")).toBe(true);
    expect(await store.remove({ kind: "global" }, "Bash(make:*)")).toBe(false);
    expect(await store.rulesFor({ kind: "global" })).toEqual(rules({ allow: ["Bash(ls:*)"] }));
  });

  it("refuses an invalid rule", async () => {
    const store = new PermissionStore(join(await tempDir(), "permissions.json"));
    await expect(store.add({ kind: "global" }, { rules: ["Write(.)"] })).rejects.toThrow();
  });

  it("says how to fix a broken file", async () => {
    const path = join(await tempDir(), "permissions.json");
    await writeFile(path, "{ not json");
    await expect(new PermissionStore(path).forProject("/x")).rejects.toThrow(LarkCodeError);
    await expect(new PermissionStore(path).forProject("/x")).rejects.toThrow(/delete it to start over/);
  });

  it("writes a versioned JSON file", async () => {
    const path = join(await tempDir(), "permissions.json");
    await new PermissionStore(path).add({ kind: "global" }, { rules: ["Read"] });
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      version: 1,
      global: rules({ allow: ["Read"] }),
      projects: {},
    });
  });
});

describe("defaultPermissionsFile", () => {
  it("sits in the user's LarkCode folder", () => {
    expect(defaultPermissionsFile({ LARKCODE_CONFIG_DIR: "/cfg" })).toBe(join("/cfg", "permissions.json"));
  });
});
