---

description: Take the quiz on the current LarkCode chunk
argument-hint: "[skip]"
allowed-tools: Bash(stepwise *)
---

The user's arguments: $ARGUMENTS

If they said `skip`, run `stepwise quiz skip` (only allowed where quizzes are optional). Otherwise run `stepwise quiz`
(long timeout: it calls the quizmaster) and ask the user each question exactly as written. Don't hint at the answers,
explain them in advance, or answer for the user: the quiz checks their understanding. Collect their answers, then run
`stepwise quiz answer "<answer 1>" "<answer 2>" ...` in order (a letter, a line number or their own words, each one
quoted). Show the grades and feedback. After a failed round, offer `/sw-reexplain` and another `/sw-quiz`.
