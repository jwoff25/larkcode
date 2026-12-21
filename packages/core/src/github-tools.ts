import { LarkCodeError } from "./errors.js";
import { type GitHubClient, type GitHubEntry, type GitHubIssue, parseRepoRef, type RepoRef } from "./github.js";

/** Most paths the repository summary lists for the chat. */
const MAX_TREE_PATHS = 200;

/** Most characters of a README the repository summary quotes. */
const MAX_README_CHARS = 3000;

/** How a chat model reads GitHub, for the tools guides. */
export const GITHUB_READ_GUIDE =
  'GitHub: {"tool": "github", "path": "owner/repo", "command": [action, ...arguments]} works on a GitHub ' +
  "repository (path may be owner/repo@branch to read a branch, tag or commit). Reading: " +
  '["read", "src/index.ts"] (a file, or a folder\'s entries; "" for the top), ["search", "words"] (code search on ' +
  'the default branch), ["issues"], ["pulls"], ["issue", "12"] or ["pull", "12"] (with comments, and a pull ' +
  "request's changed files). Reading a repository the user attached goes ahead; any other asks them first. ";

/** How a chat model writes to GitHub, for the guide of a chat that may change things. */
export const GITHUB_WRITE_GUIDE =
  'Writing to GitHub, only when the user asks for it: ["write", file path, branch, commit message, the whole new file text] ' +
  "(makes the branch from the default branch when it is new; never write to the default branch unless the user " +
  'says so), ["pr", head branch, base branch or "", title, body], ["new-issue", title, body], ["comment", number, ' +
  "body]. Writing is off unless the user turned it on, and they may be asked to approve each write.";

/** A GitHub tool call made concrete: what it touches, whether it writes, and how to run it. */
export interface GitHubAction {
  repo: RepoRef;
  access: "read" | "write";
  /** In words for the permission card and the chat's steps: "read `src/index.ts`". */
  summary: string;
  /** Runs it and returns the text the model is shown. */
  run: (client: GitHubClient) => Promise<string>;
}

/**
 * Reads a GitHub tool call: `repository` is `owner/repo` (or `owner/repo@ref`), `command` the action and its
 * arguments (see `GITHUB_TOOLS_GUIDE`).
 * @throws LarkCodeError naming what is wrong, for the model to fix.
 */
export function parseGitHubAction(repository: string, command: readonly string[]): GitHubAction {
  const repo = parseRepoRef(repository);
  const [action, ...args] = command;
  const arg = (i: number, what: string): string => {
    const value = args[i];
    if (value === undefined) throw new LarkCodeError(`github ${action} needs ${what}.`);
    return value;
  };
  const read = (summary: string, run: GitHubAction["run"]): GitHubAction => ({ repo, access: "read", summary, run });
  const write = (summary: string, run: GitHubAction["run"]): GitHubAction => ({ repo, access: "write", summary, run });
  switch (action) {
    case "read": {
      const path = args[0] ?? "";
      return read(path === "" ? "list the top folder" : `read \`${path}\``, (client) =>
        readContents(client, repo, path),
      );
    }
    case "search": {
      const query = arg(0, "the words to search for");
      return read(`search the code for \`${query}\``, async (client) => {
        const { total, paths } = await client.searchCode(repo, query);
        return paths.length === 0 ? "No matches." : `${total} matching files:\n${paths.join("\n")}`;
      });
    }
    case "issues":
    case "pulls":
      return read(`list the open ${action === "issues" ? "issues" : "pull requests"}`, async (client) => {
        const issues = await client.list(repo, action);
        return issues.length === 0 ? `No open ${action}.` : issues.map(issueLine).join("\n");
      });
    case "issue":
    case "pull": {
      const number = issueNumber(arg(0, "the number"));
      return read(`read ${action === "issue" ? "issue" : "pull request"} #${number}`, (client) =>
        readIssue(client, repo, number),
      );
    }
    case "write": {
      const path = arg(0, "the file's path");
      const branch = arg(1, "the branch");
      const message = arg(2, "a commit message");
      const text = args[3] ?? "";
      return write(`write \`${path}\` on the branch \`${branch}\` ("${message}")`, async (client) => {
        const result = await client.writeFile(repo, { path, branch, message, text });
        const made = result.isNewBranch ? ` on the new branch ${branch}` : ` on ${branch}`;
        return `${result.isNewFile ? "Created" : "Updated"} ${path}${made}: ${result.commitUrl}`;
      });
    }
    case "pr": {
      const head = arg(0, "the head branch");
      const base = args[1] ?? "";
      const title = arg(2, "a title");
      const body = args[3] ?? "";
      return write(
        `open a pull request from \`${head}\`${base ? ` into \`${base}\`` : ""}: "${title}"`,
        async (client) => {
          const pull = await client.createPullRequest(repo, { head, base, title, body });
          return `Opened pull request #${pull.number}: ${pull.htmlUrl}`;
        },
      );
    }
    case "new-issue": {
      const title = arg(0, "a title");
      const body = args[1] ?? "";
      return write(`open an issue: "${title}"`, async (client) => {
        const issue = await client.createIssue(repo, { title, body });
        return `Opened issue #${issue.number}: ${issue.htmlUrl}`;
      });
    }
    case "comment": {
      const number = issueNumber(arg(0, "the issue or pull request number"));
      const body = arg(1, "the comment");
      return write(`comment on #${number}`, async (client) => {
        const comment = await client.comment(repo, number, body);
        return `Commented: ${comment.htmlUrl}`;
      });
    }
    default:
      throw new LarkCodeError(
        `Unknown github action ${JSON.stringify(action ?? "")}: use read, search, issues, pulls, issue, pull, write, pr, new-issue or comment.`,
      );
  }
}

function issueNumber(text: string): number {
  const number = Number(text.replace(/^#/, ""));
  if (!Number.isInteger(number) || number < 1)
    throw new LarkCodeError(`${JSON.stringify(text)} isn't an issue number.`);
  return number;
}

async function readContents(client: GitHubClient, repo: RepoRef, path: string): Promise<string> {
  const contents = await client.contents(repo, path);
  if (Array.isArray(contents)) return contents.length === 0 ? "(empty folder)" : contents.map(entryLine).join("\n");
  if (contents.text === undefined) return `(binary or too large to show: ${contents.size} bytes)`;
  return contents.text;
}

function entryLine(entry: GitHubEntry): string {
  return entry.type === "dir" ? `${entry.name}/` : entry.name;
}

function issueLine(issue: GitHubIssue): string {
  const labels = issue.labels.length > 0 ? ` [${issue.labels.join(", ")}]` : "";
  return `#${issue.number} ${issue.title} (by ${issue.author})${labels}`;
}

async function readIssue(client: GitHubClient, repo: RepoRef, number: number): Promise<string> {
  const { issue, comments, files } = await client.issue(repo, number);
  const parts = [
    `${issue.isPullRequest ? "Pull request" : "Issue"} #${issue.number}: ${issue.title} (${issue.state}, by ${issue.author})`,
    issue.htmlUrl,
    issue.body.trim() || "(no description)",
  ];
  if (files) parts.push(`Changed files:\n${files.join("\n")}`);
  for (const comment of comments) parts.push(`Comment by ${comment.author}:\n${comment.body}`);
  return parts.join("\n\n");
}

/**
 * A repository attached to the chat, described for the prompt: its description, default branch, file list (cut to
 * `MAX_TREE_PATHS`) and the start of its README, so the model knows what is there before it reads files.
 */
export async function describeRepository(client: GitHubClient, entry: string): Promise<string> {
  const repo = parseRepoRef(entry);
  const info = await client.repo(repo);
  const branch = repo.ref ?? info.defaultBranch;
  const { paths, truncated } = await client.tree(repo, info.defaultBranch);
  const shown = paths.slice(0, MAX_TREE_PATHS);
  const more = paths.length - shown.length;
  const readmePath = paths.find((path) => /^readme(\.[a-z]+)?$/i.test(path));
  const readme = readmePath ? await client.contents(repo, readmePath).catch(() => undefined) : undefined;
  const readmeText = readme && !Array.isArray(readme) ? readme.text : undefined;
  const lines = [
    `GitHub repository ${info.fullName} (${info.isPrivate ? "private" : "public"}), branch ${branch}: ${info.htmlUrl}`,
    info.description ? `Description: ${info.description}` : undefined,
    `Files${truncated || more > 0 ? " (first part)" : ""}:\n${shown.join("\n")}${more > 0 ? `\n... and ${more} more` : ""}`,
    readmeText ? `${readmePath}:\n${cut(readmeText, MAX_README_CHARS)}` : undefined,
  ];
  return lines.filter((line) => line !== undefined).join("\n");
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n... (cut)`;
}
