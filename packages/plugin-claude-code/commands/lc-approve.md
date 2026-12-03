---

description: Approve whatever LarkCode is waiting on (spec, plan, chunk or re-plan)
allowed-tools: Bash(larkcode *)
---

Run `larkcode approve` with a long timeout (10 minutes): approving a chunk reviews the user's edits and prepares the
next chunk, which calls LarkCode's models.

Then tell the user what happened. If a new chunk is shown, present it as `/lc-next` does: its files, explanation and
what comes next. If LarkCode reviewed edits and needs the user (proposals or questions), show them and point to
`/lc-review`. If the chunk has a quiz to pass first, point to `/lc-quiz`; if it has manual tests to check off, to
`/lc-verify`.
