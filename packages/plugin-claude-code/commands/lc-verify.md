---

description: Get manual tests for the current LarkCode chunk and check them off
argument-hint: "[check <n>... | uncheck <n>... | skip]"
allowed-tools: Bash(larkcode *)
---

The user's arguments: $ARGUMENTS

If they said `skip`, run `larkcode verify skip` (only allowed where manual tests are optional). If they said `check`
or `uncheck` with test numbers, run `larkcode verify check <n>...` or `larkcode verify uncheck <n>...`. Otherwise run
`larkcode verify` (long timeout: the first time it calls LarkCode's explainer) and show the user each test as written:
its steps and what they should see.

The user does these tests themselves: don't run them, and don't check a test off until the user says it worked. If
a test fails, help them work out why; they can fix the chunk's files (LarkCode reviews the edits when they approve)
or `/lc-reject <what failed>`. When every test is checked off, point to `/lc-approve`.
