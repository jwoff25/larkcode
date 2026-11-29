---

description: Take the current LarkCode chunk out of the files and reopen the previous one
allowed-tools: Bash(stepwise *)
---

Run `stepwise back`. If it refuses because the user has edited the chunk's files, ask them whether to throw those
edits away, and only then run `stepwise back --discard-edits`. Tell the user which chunk is open again.
