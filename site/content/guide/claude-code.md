# Claude Code

The LarkCode plugin for [Claude Code](https://code.claude.com) runs a session from inside Claude Code. Its slash
commands call the `stepwise` CLI (`/sw-spec`, `/sw-plan`, `/sw-approve`, `/sw-next`, `/sw-review`, `/sw-reject`,
`/sw-quiz`, `/sw-verify`, ...), and a hook refuses Claude's edits to files outside the current chunk, over its line budget, or before
a chunk is open.

LarkCode's own models still plan the work and write each chunk; Claude runs the commands and helps you understand
them.

## Install

1. Install the `stepwise` command ([Getting started](./getting-started#install-the-command-line-tool)) and make sure
   it is on the `PATH` where you start Claude Code. From source, `node scripts/install.mjs` also installs the plugin,
   so you can skip step 2.
2. In Claude Code:

   ```text
   /plugin marketplace add jwoff25/larkcode
   /plugin install larkcode@larkcode
   ```

`stepwise doctor` says whether the plugin is installed.

## Limits

Enforcement is weaker than in the app, because Claude controls the loop: the hook sees Claude's Edit and Write tools,
not shell commands. The hook needs `node` on Claude Code's `PATH`. For other agent tools, `stepwise init --agent-notes`
writes LarkCode's instructions into `AGENTS.md`.
