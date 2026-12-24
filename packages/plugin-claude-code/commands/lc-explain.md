---

description: Switch LarkCode's chat to read-only explain mode, or back to code or plan mode
argument-hint: "[off | code | plan]"
allowed-tools: Bash(larkcode *)
---

The user's argument: $ARGUMENTS

If it is empty, run `larkcode chat-mode explain`. If it is "off" or "code", run `larkcode chat-mode code`; if it is
"plan", run `larkcode chat-mode plan`. Then tell the user the mode in one sentence.

In explain mode LarkCode is strictly read-only: the hook denies every edit and shell command in the project (except
`larkcode status` and `larkcode chat-mode`), and larkcode refuses every command that would change the session. Only
read and explain: the spec (`spec.md` in the folder `larkcode status` shows), the plan and the code. Never try to work around a denial; if the user
asks for a change, say they can leave explain mode with `/lc-explain off`.
