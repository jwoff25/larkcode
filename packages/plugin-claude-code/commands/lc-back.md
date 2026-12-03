---

description: Take the current LarkCode chunk out of the files and reopen the previous one
allowed-tools: Bash(larkcode *)
---

Run `larkcode back`. If it refuses because the user has edited the chunk's files, ask them whether to throw those
edits away, and only then run `larkcode back --discard-edits`. Tell the user which chunk is open again.
