---

description: Get manual tests for the current LarkCode chunk and check them off
argument-hint: "[check <n>... | uncheck <n>... | skip]"
allowed-tools: Bash(stepwise *)
---

The user's arguments: $ARGUMENTS

If they said `skip`, run `stepwise verify skip` (only allowed where manual tests are optional). If they said `check`
or `uncheck` with test numbers, run `stepwise verify check <n>...` or `stepwise verify uncheck <n>...`. Otherwise run
`stepwise verify` (long timeout: the first time it calls LarkCode's explainer) and show the user each test as written:
its steps and what they should see.

The user does these tests themselves: don't run them, and don't check a test off until the user says it worked. If
a test fails, help them work out why; they can fix the chunk's files (LarkCode reviews the edits when they approve)
or `/sw-reject <what failed>`. When every test is checked off, point to `/sw-approve`.
