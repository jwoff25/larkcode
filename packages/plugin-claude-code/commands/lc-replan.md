---

description: Update the rest of the LarkCode plan after a change of direction, or show the proposed re-plan
argument-hint: "[--feedback <changes>]"
allowed-tools: Bash(larkcode *)
---

Run `larkcode replan`, or `larkcode replan --feedback "<changes>"` if the user asked for changes: $ARGUMENTS

Give it a long timeout (10 minutes). Show the user the plan diff and the drift (how much of the plan changed). They
can take it with `/lc-approve`, keep the old plan with `/lc-reject`, or ask for changes with `/lc-replan --feedback ...`.
