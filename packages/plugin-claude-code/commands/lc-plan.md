---

description: Write LarkCode's hidden answer key and chunk plan, or show the plan
argument-hint: "[--feedback <changes>]"
allowed-tools: Bash(larkcode *)
---

Run `larkcode plan`, or `larkcode plan --feedback "<changes>"` if the user asked for changes: $ARGUMENTS

Give the command a long timeout (10 minutes): it writes the answer key, plans the chunks and builds the project after
each one. Then show the user the plan (chunk titles, files and sizes) and the next step: `/lc-approve` to start on the
first chunk, or `/lc-plan --feedback ...` for changes. Never look at or reveal the answer key; it stays hidden in git.
