---

description: Reject the current LarkCode chunk and get a different approach, or decline a re-plan
argument-hint: <why>
allowed-tools: Bash(stepwise *)
---

Run `stepwise reject --reason "<why>"` with the user's reason as one quoted argument: $ARGUMENTS

If they gave no reason, ask for one in a few words first (such as "too complex" or "use a class"). Add
`--discard-edits` only if the user says to throw away their edits to the chunk. Give the command a long timeout (10
minutes): it prepares a different approach, which calls LarkCode's models. Then present the new chunk as `/sw-next`
does. When a re-plan was waiting, rejecting it keeps the old plan instead.
