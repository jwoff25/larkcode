import { t } from "@larkcode/i18n";
import { LarkCodeError } from "./errors.js";

type Env = Readonly<Record<string, string | undefined>>;

/** The variable LarkCode reads the GitHub personal access token from (`GH_TOKEN` is read too, as the GitHub CLI does). */
export const GITHUB_TOKEN_ENV = "GITHUB_TOKEN";

/** Where GitHub's REST API is. */
export const GITHUB_API_URL = "https://api.github.com";

/** How long one GitHub request may take. */
export const GITHUB_TIMEOUT_MS = 30_000;

/** The token in `env`: `GITHUB_TOKEN`, else `GH_TOKEN`, else undefined. */
export function githubToken(env: Env): string | undefined {
  for (const name of [GITHUB_TOKEN_ENV, "GH_TOKEN"]) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

/** A GitHub repository, and the branch, tag or commit to read (unset: its default branch). */
export interface RepoRef {
  owner: string;
  repo: string;
  ref?: string;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * Reads a repository as people write it: `owner/repo`, `owner/repo@branch`, or a github.com URL (with or without
 * `https://`, `.git` or a `/tree/<branch>` part).
 * @throws LarkCodeError when it isn't one.
 */
export function parseRepoRef(text: string): RepoRef {
  let rest = text.trim().replace(/^git@github\.com:/i, "");
  rest = rest.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "");
  let ref: string | undefined;
  const tree = rest.match(/^([^/]+\/[^/]+)\/tree\/(.+)$/);
  if (tree?.[1] && tree[2]) {
    rest = tree[1];
    ref = tree[2];
  }
  const at = rest.indexOf("@");
  if (at !== -1) {
    ref = rest.slice(at + 1);
    rest = rest.slice(0, at);
  }
  const [owner = "", repo = "", ...extra] = rest.replace(/\/+$/, "").split("/");
  const name = repo.replace(/\.git$/, "");
  if (extra.length > 0 || !OWNER.test(owner) || !REPO.test(name) || name === "." || name === "..") {
    throw new LarkCodeError(
      t`${JSON.stringify(text)} isn't a GitHub repository. Write it as owner/repo (or owner/repo@branch), or paste its github.com address.`,
    );
  }
  if (ref !== undefined && (ref.trim() === "" || /\s|\.\./.test(ref))) {
    throw new LarkCodeError(t`${JSON.stringify(ref)} isn't a branch, tag or commit name.`);
  }
  return ref === undefined ? { owner, repo: name } : { owner, repo: name, ref };
}

/** `owner/repo`, or `owner/repo@ref` when a ref is set. */
export function formatRepoRef(ref: RepoRef): string {
  return `${ref.owner}/${ref.repo}${ref.ref ? `@${ref.ref}` : ""}`;
}

/** A failed GitHub request, with GitHub's own message and the HTTP status. Never carries the token. */
export class GitHubError extends LarkCodeError {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

/** What a client needs: the token (unset: only public repositories can be read) and, in tests, a fake `fetch`. */
export interface GitHubClientOptions {
  token?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  apiUrl?: string;
}

/** An entry of a folder in a repository. */
export interface GitHubEntry {
  name: string;
  path: string;
  type: "file" | "dir" | "symlink" | "submodule";
  size: number;
}

/** A file in a repository: its text (undefined when binary or too large) and the blob SHA updates need. */
export interface GitHubFile {
  path: string;
  sha: string;
  size: number;
  text: string | undefined;
}

/** What LarkCode shows about a repository. */
export interface GitHubRepo {
  fullName: string;
  description: string | null;
  defaultBranch: string;
  isPrivate: boolean;
  /** Whether the token may push to it, when GitHub says. */
  canPush: boolean | undefined;
  htmlUrl: string;
}

/** An issue or a pull request, with its comments when one was read on its own. */
export interface GitHubIssue {
  number: number;
  title: string;
  state: string;
  author: string;
  body: string;
  htmlUrl: string;
  isPullRequest: boolean;
  labels: string[];
}

/**
 * A small client for the parts of GitHub's REST API LarkCode uses: reading repositories, files, issues and pull
 * requests, and (with a token that allows it) writing files to a branch, opening pull requests and issues, and
 * commenting. Plain `fetch`, so it runs the same in the CLI and in the desktop app's main process.
 */
export class GitHubClient {
  readonly #token: string | undefined;
  readonly #fetch: typeof fetch;
  readonly #signal: AbortSignal | undefined;
  readonly #apiUrl: string;

  constructor(options: GitHubClientOptions = {}) {
    this.#token = options.token;
    this.#fetch = options.fetch ?? fetch;
    this.#signal = options.signal;
    this.#apiUrl = (options.apiUrl ?? GITHUB_API_URL).replace(/\/+$/, "");
  }

  /** True when the client has a token. */
  get hasToken(): boolean {
    return this.#token !== undefined;
  }

  /** The login and the scopes of a classic token (fine-grained tokens report none). */
  async user(): Promise<{ login: string; name: string | null; scopes: string[] | undefined }> {
    const { body, headers } = await this.#request<{ login: string; name: string | null }>("GET", "/user");
    const scopes = headers.get("x-oauth-scopes");
    return {
      login: body.login,
      name: body.name,
      scopes:
        scopes === null
          ? undefined
          : scopes
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
    };
  }

  async repo(ref: RepoRef): Promise<GitHubRepo> {
    const { body } = await this.#request<RawRepo>("GET", repoPath(ref));
    return {
      fullName: body.full_name,
      description: body.description,
      defaultBranch: body.default_branch,
      isPrivate: body.private,
      canPush: body.permissions?.push,
      htmlUrl: body.html_url,
    };
  }

  /** A file, or a folder's entries, at `path` ("" for the top). */
  async contents(ref: RepoRef, path: string): Promise<GitHubFile | GitHubEntry[]> {
    const { body } = await this.#request<RawContent | RawContent[]>(
      "GET",
      `${repoPath(ref)}/contents/${encodePath(path)}${refQuery(ref.ref)}`,
    );
    if (Array.isArray(body)) {
      return body.map((entry) => ({ name: entry.name, path: entry.path, type: entry.type, size: entry.size }));
    }
    if (body.type !== "file") {
      throw new GitHubError(t`${body.path} is a ${body.type}, not a file or a folder.`, 422);
    }
    return { path: body.path, sha: body.sha, size: body.size, text: decodeText(body) };
  }

  /** Every path in the repository at `ref.ref` (or its default branch), and whether GitHub cut the list short. */
  async tree(ref: RepoRef, branch: string): Promise<{ paths: string[]; truncated: boolean }> {
    const { body } = await this.#request<{ tree: { path: string; type: string }[]; truncated: boolean }>(
      "GET",
      `${repoPath(ref)}/git/trees/${encodeURIComponent(ref.ref ?? branch)}?recursive=1`,
    );
    return {
      paths: body.tree.map((entry) => (entry.type === "tree" ? `${entry.path}/` : entry.path)),
      truncated: body.truncated,
    };
  }

  /** Paths of files matching `query` (GitHub code search, default branch only). */
  async searchCode(ref: RepoRef, query: string): Promise<{ total: number; paths: string[] }> {
    const q = `${query.replace(SCOPE_QUALIFIERS, "").trim()} repo:${ref.owner}/${ref.repo}`;
    const { body } = await this.#request<{ total_count: number; items: { path: string }[] }>(
      "GET",
      `/search/code?per_page=50&q=${encodeURIComponent(q)}`,
    );
    return { total: body.total_count, paths: body.items.map((item) => item.path) };
  }

  /** Open issues and pull requests (`kind` picks), newest first. */
  async list(ref: RepoRef, kind: "issues" | "pulls"): Promise<GitHubIssue[]> {
    const { body } = await this.#request<RawIssue[]>("GET", `${repoPath(ref)}/${kind}?state=open&per_page=30`);
    return body.map(toIssue).filter((issue) => kind === "pulls" || !issue.isPullRequest);
  }

  /** One issue or pull request with its comments, and for a pull request, the files it changes. */
  async issue(
    ref: RepoRef,
    number: number,
  ): Promise<{ issue: GitHubIssue; comments: { author: string; body: string }[]; files?: string[] }> {
    const [{ body }, comments] = await Promise.all([
      this.#request<RawIssue>("GET", `${repoPath(ref)}/issues/${number}`),
      this.#request<{ user: { login: string } | null; body: string | null }[]>(
        "GET",
        `${repoPath(ref)}/issues/${number}/comments?per_page=50`,
      ),
    ]);
    const issue = toIssue(body);
    const files = issue.isPullRequest
      ? (
          await this.#request<{ filename: string; status: string; additions: number; deletions: number }[]>(
            "GET",
            `${repoPath(ref)}/pulls/${number}/files?per_page=100`,
          )
        ).body.map((file) => `${file.filename} (${file.status}, +${file.additions} -${file.deletions})`)
      : undefined;
    return {
      issue,
      comments: comments.body.map((c) => ({ author: c.user?.login ?? "ghost", body: c.body ?? "" })),
      ...(files ? { files } : {}),
    };
  }

  /**
   * Writes `text` to `path` on `branch` as one commit, making the branch from the default branch first when it
   * doesn't exist. Returns the commit's URL and whether the branch was new.
   */
  async writeFile(
    ref: RepoRef,
    write: { path: string; branch: string; message: string; text: string },
  ): Promise<{ commitUrl: string; isNewBranch: boolean; isNewFile: boolean }> {
    const isNewBranch = !(await this.#branchExists(ref, write.branch));
    if (isNewBranch) {
      const repo = await this.repo(ref);
      const { body } = await this.#request<{ object: { sha: string } }>(
        "GET",
        `${repoPath(ref)}/git/ref/heads/${encodePath(repo.defaultBranch)}`,
      );
      await this.#request("POST", `${repoPath(ref)}/git/refs`, {
        ref: `refs/heads/${write.branch}`,
        sha: body.object.sha,
      });
    }
    const existing = await this.contents({ ...ref, ref: write.branch }, write.path).catch((err: unknown) => {
      if (err instanceof GitHubError && err.status === 404) return undefined;
      throw err;
    });
    if (Array.isArray(existing)) throw new GitHubError(t`${write.path} is a folder in ${ref.owner}/${ref.repo}.`, 422);
    const { body } = await this.#request<{ commit: { html_url: string } }>(
      "PUT",
      `${repoPath(ref)}/contents/${encodePath(write.path)}`,
      {
        message: write.message,
        content: Buffer.from(write.text, "utf8").toString("base64"),
        branch: write.branch,
        ...(existing ? { sha: existing.sha } : {}),
      },
    );
    return { commitUrl: body.commit.html_url, isNewBranch, isNewFile: existing === undefined };
  }

  /** Opens a pull request from `head` into `base` (unset: the default branch). Returns its number and URL. */
  async createPullRequest(
    ref: RepoRef,
    pull: { head: string; base?: string; title: string; body: string },
  ): Promise<{ number: number; htmlUrl: string }> {
    const base = pull.base || (await this.repo(ref)).defaultBranch;
    const { body } = await this.#request<{ number: number; html_url: string }>("POST", `${repoPath(ref)}/pulls`, {
      head: pull.head,
      base,
      title: pull.title,
      body: pull.body,
    });
    return { number: body.number, htmlUrl: body.html_url };
  }

  /** Opens an issue. Returns its number and URL. */
  async createIssue(
    ref: RepoRef,
    issue: { title: string; body: string },
  ): Promise<{ number: number; htmlUrl: string }> {
    const { body } = await this.#request<{ number: number; html_url: string }>(
      "POST",
      `${repoPath(ref)}/issues`,
      issue,
    );
    return { number: body.number, htmlUrl: body.html_url };
  }

  /** Comments on an issue or a pull request. Returns the comment's URL. */
  async comment(ref: RepoRef, number: number, text: string): Promise<{ htmlUrl: string }> {
    const { body } = await this.#request<{ html_url: string }>("POST", `${repoPath(ref)}/issues/${number}/comments`, {
      body: text,
    });
    return { htmlUrl: body.html_url };
  }

  async #branchExists(ref: RepoRef, branch: string): Promise<boolean> {
    try {
      await this.#request("GET", `${repoPath(ref)}/branches/${encodePath(branch)}`);
      return true;
    } catch (err) {
      if (err instanceof GitHubError && err.status === 404) return false;
      throw err;
    }
  }

  async #request<T>(method: string, path: string, json?: unknown): Promise<{ body: T; headers: Headers }> {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "LarkCode",
    };
    if (this.#token) headers.Authorization = `Bearer ${this.#token}`;
    if (json !== undefined) headers["Content-Type"] = "application/json";
    const signals = [AbortSignal.timeout(GITHUB_TIMEOUT_MS), ...(this.#signal ? [this.#signal] : [])];
    let response: Response;
    try {
      response = await this.#fetch(`${this.#apiUrl}${path}`, {
        method,
        headers,
        ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
        signal: AbortSignal.any(signals),
      });
    } catch (err) {
      if (this.#signal?.aborted) throw err;
      throw new LarkCodeError(t`Couldn't reach GitHub: ${err instanceof Error ? err.message : String(err)}`, {
        cause: err,
      });
    }
    const text = await response.text();
    const body = text === "" ? undefined : safeJson(text);
    if (!response.ok) throw new GitHubError(errorMessageFor(response, body, this.hasToken), response.status);
    return { body: body as T, headers: response.headers };
  }
}

interface RawRepo {
  full_name: string;
  description: string | null;
  default_branch: string;
  private: boolean;
  html_url: string;
  permissions?: { push?: boolean };
}

interface RawContent {
  name: string;
  path: string;
  sha: string;
  size: number;
  type: "file" | "dir" | "symlink" | "submodule";
  content?: string;
  encoding?: string;
}

interface RawIssue {
  number: number;
  title: string;
  state: string;
  user: { login: string } | null;
  body: string | null;
  html_url: string;
  pull_request?: unknown;
  labels: (string | { name?: string })[];
}

function toIssue(raw: RawIssue): GitHubIssue {
  return {
    number: raw.number,
    title: raw.title,
    state: raw.state,
    author: raw.user?.login ?? "ghost",
    body: raw.body ?? "",
    htmlUrl: raw.html_url,
    isPullRequest: raw.pull_request !== undefined,
    labels: raw.labels.map((label) => (typeof label === "string" ? label : (label.name ?? ""))).filter(Boolean),
  };
}

function repoPath(ref: RepoRef): string {
  return `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
}

/**
 * A path in a repository (or a branch name) for a URL: each part encoded, slashes kept, no leading or trailing slash.
 * @throws LarkCodeError for a `..` part, which the URL would resolve into another endpoint (even another repository's).
 */
function encodePath(path: string): string {
  const parts = path.split(/[/\\]/).filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) throw new LarkCodeError(t`${JSON.stringify(path)} can't contain "..".`);
  return parts.map(encodeURIComponent).join("/");
}

/** Search qualifiers that would widen a search beyond one repository. */
const SCOPE_QUALIFIERS = /\b(?:repo|org|user):\S+/gi;

function refQuery(ref: string | undefined): string {
  return ref ? `?ref=${encodeURIComponent(ref)}` : "";
}

/** A file's text, or undefined when GitHub left the content out (over 1 MB) or it isn't UTF-8 text. */
function decodeText(content: RawContent): string | undefined {
  if (content.encoding !== "base64" || content.content === undefined) return undefined;
  const bytes = Buffer.from(content.content, "base64");
  if (bytes.subarray(0, 8000).includes(0)) return undefined;
  return bytes.toString("utf8");
}

function errorMessageFor(response: Response, body: unknown, hasToken: boolean): string {
  const message =
    typeof body === "object" && body !== null && "message" in body && typeof body.message === "string"
      ? body.message
      : response.statusText || t`request failed`;
  const status = response.status;
  if (status === 401) {
    return t`GitHub refused the token (401 Bad credentials): it may have expired or been revoked. Save a new one.`;
  }
  if (status === 403 && response.headers.get("x-ratelimit-remaining") === "0") {
    return hasToken
      ? t`GitHub's rate limit is used up for now; try again in a few minutes.`
      : t`GitHub's rate limit for requests without a token is used up. Connect a token to raise it.`;
  }
  if (status === 404) {
    return hasToken
      ? t`Not found on GitHub (404). Check the name, and that the token is allowed to see this repository.`
      : t`Not found on GitHub (404). It may be private: connect a GitHub token that can see it.`;
  }
  if (status === 403) {
    return t`GitHub refused this (403: ${message}). The token may not have the permission it needs, such as Contents: Read and write.`;
  }
  return t`GitHub said ${status}: ${message}`;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
