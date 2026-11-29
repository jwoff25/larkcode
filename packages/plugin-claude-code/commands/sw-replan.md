---

description: Update the rest of the LarkCode plan after a change of direction, or show the proposed re-plan
argument-hint: "[--feedback <changes>]"
allowed-tools: Bash(stepwise:*)
---

Run `stepwise replan`, or `stepwise replan --feedback "<changes>"` if the user asked for changes: $ARGUMENTS

Give it a long timeout (10 minutes). Show the user the plan diff and the drift (how much of the plan changed). They
can take it with `/sw-approve`, keep the old plan with `/sw-reject`, or ask for changes with `/sw-replan --feedback ...`.
