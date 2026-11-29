---

description: Have LarkCode explain the current chunk again, another way
argument-hint: "[what was unclear]"
allowed-tools: Bash(stepwise *)
---

Run `stepwise reexplain`, adding `--focus "<what was unclear>"` when the user said what confused them: $ARGUMENTS

Give it a long timeout (it calls the explainer model), then present the new explanation.
