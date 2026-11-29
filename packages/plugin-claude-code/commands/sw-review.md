---

description: Show LarkCode's review of the user's edits, and answer it
argument-hint: "[accept <n> | reject <n> | answer <n> <partial|bug|style|early-work|direction-change>]"
allowed-tools: Bash(stepwise:*)
---

Run `stepwise review` with the user's arguments, if any: $ARGUMENTS

Without arguments it shows LarkCode's review of the user's edits to the current chunk: what each edit looks like
(partial work, a bug, style, early work on a later chunk or a change of direction), proposals and questions. Explain
it to the user and help them decide. Use `stepwise review accept <n>`, `stepwise review reject <n>` or `stepwise
review answer <n> <kind>` only for the choices the user makes, then `/sw-approve` once nothing is pending.
