# GitHub

LarkCode can read your GitHub repositories for context and, if you allow it, write to them: commit a file to a
branch, open a pull request or an issue, or comment. It connects with a **personal access token** you make on GitHub.
This isn't an official GitHub app: the token is yours, so GitHub's settings for it decide which repositories LarkCode
can reach and what it may do there. LarkCode can never do more than the token allows.

Without a token, the chat can still read public repositories, within GitHub's lower limits for requests without one.

## Make a token

A fine-grained token is the safest kind, because it reaches only the repositories you pick.

1. On GitHub, open **Settings › Developer settings › Personal access tokens › Fine-grained tokens** and choose
   **Generate new token** ([direct link](https://github.com/settings/personal-access-tokens/new)).
2. Name it `LarkCode` and choose when it expires.
3. Under **Repository access**, choose **Only select repositories** and pick the ones LarkCode may use (or **All
   repositories**).
4. Under **Permissions › Repository permissions**, set:

   | Permission    | To read   | To let the chat write too |
   | ------------- | --------- | ------------------------- |
   | Contents      | Read-only | Read and write            |
   | Issues        | Read-only | Read and write            |
   | Pull requests | Read-only | Read and write            |

   Metadata (read-only) is added for you.
5. Choose **Generate token** and copy it. It starts with `github_pat_`, and GitHub shows it only once.

A classic token also works (scope `repo` for private repositories, `public_repo` for public ones), but it reaches
every repository your account can, so prefer a fine-grained one.

## Connect it

**In the desktop app:** choose **GitHub…** (in the LarkCode menu on macOS, the File menu elsewhere), paste the token
and choose **Save**. LarkCode checks it with GitHub and shows whose it is. The token is encrypted with your system
keychain, never written to a project, and never shown again.

**On the command line:**

```bash
larkcode keys set github   # asks for the token without showing it, saved as GITHUB_TOKEN
larkcode github            # checks it and shows whose it is
```

LarkCode also uses a `GITHUB_TOKEN` (or `GH_TOKEN`) environment variable. A token saved in the app wins over the
environment's, which wins over one saved with `larkcode keys`.

## Attach repositories and folders to the chat

In the chat box, the attach button (the paperclip) offers:

- **Files…**: images or text files for one message. They are saved with LarkCode's files for the project, outside it, so
  LarkCode can find them again later ("which logo did I send?"). When your code needs one ("put my logo on the page"),
  LarkCode copies it into the project.
- **Folder…**: a folder on your computer. The chat may read it without asking, in every message of this project.
- **GitHub repository…**: type `owner/repo`, `owner/repo@branch` or paste its github.com address. LarkCode checks that
  GitHub knows it, then the chat reads it without asking.

What you attach shows as chips above the chat box; the × takes one off again. Each message tells the model what is
attached: each folder's top-level files, and each repository's description, file list and README. The chat then reads
the files it needs, searches the code, and reads issues and pull requests. Reading a repository you haven't attached
asks you first, with an option to always allow it.

Attached folders and repositories are kept per project in your own permissions file (`~/.config/larkcode/permissions.json`), never in
the state folder, so a project you clone can't attach anything for itself. From the command line:

```bash
larkcode permissions add-repo acme/api      # attach a repository to this project's chat
larkcode permissions add-dir ~/notes        # attach a folder
larkcode permissions remove acme/api        # take it off again
```

## Let the chat write

Writing is **off** until you turn it on. In the GitHub dialog, under **Writing to GitHub**, choose:

- **Off**: the chat only reads.
- **Ask each time**: the chat may write when you ask it to, and you approve each write (which file, which branch, which
  pull request) in the chat before it happens. "Yes, and always allow" saves a rule for that repository.
- **Allow without asking**: the chat writes when you ask it to.

Or from a terminal: `larkcode github access off|ask|allow` (add `--project <path>` for one project only).

The chat writes a whole file as one commit on a branch, making the branch from the default branch when it is new, and
avoids the default branch unless you say otherwise. Then it can open a pull request from that branch. Explain mode never
writes.

For finer control, permission rules work as for files and commands: `GitHub(owner/repo)` or `GitHub(owner/*)` for
reading, `GitHubWrite(owner/repo)` for writing, in `allow`, `ask` or `deny`:

```bash
larkcode permissions deny 'GitHubWrite(acme/production)'
larkcode permissions allow 'GitHub(acme/*)'
```
