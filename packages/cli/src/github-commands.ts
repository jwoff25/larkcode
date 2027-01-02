import { isAbsolute, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  defaultKeysFile,
  defaultPermissionsFile,
  errorMessage,
  GITHUB_TOKEN_ENV,
  GitHubClient,
  githubToken,
  LarkCodeError,
  type PermissionScope,
  PermissionStore,
  UserKeyStore,
  withSavedKeys,
} from "@larkcode/core";
import { msg, t, textOf } from "@larkcode/i18n";
import { GitHubWriteAccessSchema } from "@larkcode/schema";
import type { Io } from "./io.js";

const USAGE = msg("Usage: larkcode github [access off|ask|allow] [--global] [--project <path>]");

/**
 * `larkcode github`: shows the GitHub connection (where the token comes from and whose it is) and whether the chat
 * may write to GitHub; `github access <off|ask|allow>` changes that, for every project (the default, as in the app)
 * or one (`--project`). Turning writes on only runs on a terminal, so an agent or a script can't give itself more
 * access. The token itself is saved with `larkcode keys set github`.
 */
export async function githubCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { global: { type: "boolean" }, project: { type: "string" } },
  });
  const store = new PermissionStore(defaultPermissionsFile(io.env));
  const [action, value, extra] = positionals;
  if (action === undefined) return status(store, io);
  if (action !== "access" || extra !== undefined) throw new LarkCodeError(textOf(USAGE));
  const access = GitHubWriteAccessSchema.safeParse(value);
  if (!access.success) throw new LarkCodeError(t`github access takes off, ask or allow. ${textOf(USAGE)}`);
  if (access.data !== "off" && !io.ask) {
    throw new LarkCodeError(
      t`"larkcode github access" only turns writing on in a terminal, so an agent or a script can't give itself more access.`,
    );
  }
  const scope: PermissionScope =
    values.project === undefined
      ? { kind: "global" }
      : { kind: "project", projectRoot: isAbsolute(values.project) ? values.project : resolve(io.cwd, values.project) };
  await store.setGitHubWrite(scope, access.data);
  const where = scope.kind === "global" ? t`every project` : scope.projectRoot;
  io.out(t`Writing to GitHub for ${where}: ${describeAccess(access.data)}`);
  return 0;
}

async function status(store: PermissionStore, io: Io): Promise<number> {
  const saved = await new UserKeyStore(defaultKeysFile(io.env)).read();
  const env = withSavedKeys(io.env, saved);
  const token = githubToken(env);
  const source =
    githubToken(io.env) !== undefined
      ? t`from the environment`
      : GITHUB_TOKEN_ENV in saved
        ? t`saved with larkcode keys`
        : undefined;
  if (token === undefined) {
    io.out(t`GitHub: no token. Public repositories can still be read, with GitHub's lower limits.`);
    io.out(t`Make a fine-grained personal access token on GitHub, then run "larkcode keys set github".`);
    io.out(t`See https://github.com/settings/personal-access-tokens/new and the LarkCode guide's GitHub page.`);
  } else {
    try {
      const user = await new GitHubClient({
        token,
        ...(io.fetch ? { fetch: io.fetch } : {}),
        signal: io.signal,
      }).user();
      io.out(t`GitHub: connected as ${user.login} (token ${source}).`);
      if (user.scopes) io.out(t`Classic token scopes: ${user.scopes.join(", ") || "(none)"}`);
    } catch (err) {
      io.out(t`GitHub: the token (${source}) didn't work: ${errorMessage(err)}`);
    }
  }
  const [global, project] = await Promise.all([store.rulesFor({ kind: "global" }), store.forProject(io.cwd)]);
  io.out(t`Writing to GitHub: ${describeAccess(project.githubWrite ?? "off")}`);
  if (project.githubWrite !== (global.githubWrite ?? "off") && project.githubWrite !== undefined) {
    io.out(t`  (this folder's own setting; every project: ${global.githubWrite ?? "off"})`);
  }
  if (project.repositories.length > 0) io.out(t`Attached repositories: ${project.repositories.join(", ")}`);
  return 0;
}

function describeAccess(access: "off" | "ask" | "allow"): string {
  switch (access) {
    case "ask":
      return t`ask each time`;
    case "allow":
      return t`allowed without asking`;
    default:
      return t`off (the chat only reads)`;
  }
}
