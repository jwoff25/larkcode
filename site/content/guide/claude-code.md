# Claude Code

The LarkCode plugin for [Claude Code](https://code.claude.com) runs a session from inside Claude Code. Its slash
commands call the `larkcode` CLI (`/lc-spec`, `/lc-plan`, `/lc-approve`, `/lc-next`, `/lc-review`, `/lc-reject`,
`/lc-quiz`, `/lc-verify`, `/lc-explain`, ...), and a hook refuses Claude's edits to files outside the current chunk, over its line
budget, or before a chunk is open. In explain mode (`/lc-explain`, `/lc-explain off` to leave) the hook refuses every
edit and shell command in the project, except `larkcode status` and `larkcode chat-mode`.

LarkCode's own models still plan the work and write each chunk; Claude runs the commands and helps you understand
them.

## Install

1. Install the `larkcode` command ([Getting started](./getting-started#install-the-command-line-tool)) and make sure
   it is on the `PATH` where you start Claude Code. From source, `node scripts/install.mjs` also installs the plugin,
   so you can skip step 2.
2. In Claude Code:

   ```text
   /plugin marketplace add jwoff25/larkcode
   /plugin install larkcode@larkcode
   ```

`larkcode doctor` says whether the plugin is installed.

## Limits

Enforcement is weaker than in the app, because Claude controls the loop: the hook sees Claude's Edit and Write tools,
not shell commands (except in explain mode, where it refuses them all). The hook needs `node` on Claude Code's `PATH`. For other agent tools, `larkcode init --agent-notes`
writes LarkCode's instructions into `AGENTS.md`.
