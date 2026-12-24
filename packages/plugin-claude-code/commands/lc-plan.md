---

description: Write LarkCode's Low Level Design (LLD) and chunk plan, or show it
argument-hint: "[--feedback <changes>]"
allowed-tools: Bash(larkcode *)
---

Run `larkcode lld`, or `larkcode lld --feedback "<changes>"` if the user asked for changes: $ARGUMENTS

Give the command a long timeout (10 minutes): it calls LarkCode's chunker model. Then summarise the Low Level Design
in `lld.md`, in the folder `larkcode status` shows (file structure, diagrams, schemas) and show the chunks (titles, files and sizes) and the next
step: `/lc-approve` to start on the first chunk, or `/lc-plan --feedback ...` for changes. If the project uses
`"chunking": "answer-key"`, never look at or reveal the answer key; it stays hidden in git.
