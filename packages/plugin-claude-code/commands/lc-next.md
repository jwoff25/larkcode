---

description: Show the current LarkCode chunk with its explanation
allowed-tools: Bash(larkcode *)
---

Run `larkcode next` (long timeout: preparing a chunk calls LarkCode's models). It writes the current chunk into the
user's files, or shows it again if it is already there.

Present the chunk to the user: the files it changes, its explanation and notes, and what comes next. Help them
understand it and answer their questions about it. Then remind them of the choices: `/lc-approve`, `/lc-reject
<why>` for a different approach, `/lc-back` to undo it, `/lc-quiz` when it has a quiz, or `/lc-verify` when it has manual tests to do.

If the user asks you to change the chunk, make only small edits to the chunk's own files; LarkCode's hook refuses
anything else. LarkCode reviews those edits when the user approves.
