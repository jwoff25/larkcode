# LarkCode for Claude Code

Run a LarkCode session from inside [Claude Code](https://code.claude.com) (PLAN.md section 8). The
plugin adds slash commands that drive the `larkcode` CLI, and hooks that keep Claude from writing the solution
itself. The session lives in your LarkCode folder as always (`larkcode status` shows where), so you can start it in Claude Code and carry on in the LarkCode
desktop app, or the other way round.

LarkCode's own models (set with `larkcode models` or in the app's Settings) still plan the work and write every chunk; Claude runs the
commands for you, presents each chunk and helps you understand it.

## Install

The quickest way, from a clone of the repo: `node scripts/install.mjs` builds it, puts `larkcode` on your `PATH` and
installs this plugin. Or step by step:

1. Put `larkcode` on your `PATH`, since the hooks and commands call it by name: run `node scripts/install.mjs
   --no-plugin` in a clone, or choose **Install Command Line Tool…** in the LarkCode desktop app.

2. Load the plugin, either for one session:

   ```bash
   claude --plugin-dir /path/to/larkcode/packages/plugin-claude-code
   ```

   or install it from the repo's marketplace, inside Claude Code:

   ```text
   /plugin marketplace add /path/to/larkcode      # or the GitHub repository: jwoff25/larkcode
   /plugin install larkcode@larkcode
   ```

3. Save your API key once with `larkcode keys set anthropic` (or openai, google); `larkcode init` (which `/lc-spec`
   runs if needed) picks the models. `larkcode doctor` checks the whole setup.

## Commands

| Command                | Runs                                                                    |
| ---------------------- | ----------------------------------------------------------------------- |
| `/lc-status`           | `larkcode status`                                                       |
| `/lc-spec <request>`   | `larkcode init` if needed, then `larkcode hld` (or `--feedback`)        |
| `/lc-plan`             | `larkcode lld` (writes the Low Level Design and chunks, or shows them)  |
| `/lc-approve`          | `larkcode approve` (the spec, the plan, a chunk or a re-plan)           |
| `/lc-next`             | `larkcode next` (shows the current chunk again)                         |
| `/lc-reject <why>`     | `larkcode reject --reason` (a different approach, or keep the old plan) |
| `/lc-back`             | `larkcode back`                                                         |
| `/lc-review [...]`     | `larkcode review` (your edits: accept, reject, answer)                  |
| `/lc-replan`           | `larkcode replan`                                                       |
| `/lc-quiz [skip]`      | `larkcode quiz`, asking you each question, then `larkcode quiz answer`  |
| `/lc-reexplain [what]` | `larkcode reexplain --focus`                                            |
| `/lc-verify [...]`     | `larkcode verify`: manual tests to try by hand, then `verify check <n>` |

If another plugin has a command of the same name, use the full name, such as `/larkcode:lc-approve`.

## Hooks

Both hooks run `larkcode` through a small Node script in the plugin (`hooks/larkcode-hook.mjs`), so that a missing or
broken `larkcode` blocks writes in a LarkCode project instead of silently letting them through.

- **SessionStart** runs `larkcode hook session-start`: in a LarkCode project, Claude is told the protocol (the same
  text `larkcode init --agent-notes` writes into AGENTS.md) and where the session is.
- **PreToolUse** on Edit, Write, MultiEdit and NotebookEdit runs `larkcode hook pre-tool-use`, which denies, with the
  reason shown to Claude:
  - project files before a chunk is open (while the spec or plan is being written, between chunks);
  - files that aren't the current chunk's;
  - an edit that takes the changes on top of the presented chunk over the chunk's line budget (an edit that shrinks
    an over-budget change is allowed);
  - LarkCode's own files for the project, except `conventions.md`, and `spec.md` while the spec is being reviewed.

  Once every chunk is approved, nothing is blocked. Outside a LarkCode project both hooks do nothing.

## Limits

Enforcement is weaker than in the desktop app, because Claude Code, not LarkCode, runs the loop:

- The hook sees only Claude's file tools. Claude can still change files through Bash (`sed`, `cat >`, a script), and
  you can edit anything in your editor. LarkCode reviews every edit to the chunk when you approve, whichever way it
  was made.
- The budget counts lines changed in the chunk's files on top of the chunk as presented; it doesn't count edits to
  other files made outside Claude's tools.
- If `larkcode` isn't on the `PATH` Claude Code runs hooks with, or fails, every Edit and Write in a LarkCode
  project is denied with that reason until it works again (Claude is told at session start too). The hooks need
  `node` on that `PATH`; without it Claude Code reports a hook error and lets the write through.
- The planner's clarifying questions need a terminal, so `/lc-spec` asks Claude to ask a few itself instead.
