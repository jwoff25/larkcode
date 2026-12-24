---

description: Start a LarkCode session, or revise its High Level Design (HLD)
argument-hint: <what to build> | --feedback <changes>
allowed-tools: Bash(larkcode *)
---

The user wants LarkCode to write a High Level Design (HLD), its spec. Their words: $ARGUMENTS

1. If `larkcode status` says LarkCode isn't set up here, run `larkcode init`, with `--mode pro` or `--mode custom` only if the user
   asked for it (learn mode, the default, teaches and gates each chunk on a quiz).
2. If their words start with `--feedback`, run `larkcode hld --feedback "<the rest>"` to revise the current HLD.
   Otherwise, if the request is vague, ask up to three short clarifying questions first and fold the answers into it,
   then run `larkcode hld "<request>"`.
3. Pass the user's words as one quoted argument, escaped for the shell. Give the command a long timeout (10 minutes):
   it calls LarkCode's planner model.
4. Summarise `spec.md`, in the folder `larkcode status` shows, for the user. They can edit it, ask for changes (`/lc-spec --feedback ...`), or
   approve it with `/lc-approve`.

Don't write any project code: LarkCode writes it, one chunk at a time.
