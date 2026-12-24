---

description: Take the quiz on the current LarkCode chunk
argument-hint: "[skip]"
allowed-tools: Bash(larkcode *)
---

The user's arguments: $ARGUMENTS

If they said `skip`, run `larkcode quiz skip` (only allowed where quizzes are optional). Otherwise run `larkcode quiz`
(long timeout: it calls the quizmaster) and show the user each question exactly as written, with its code and its
lettered choices. Every question is multiple choice. Don't hint at the answers, explain them in advance, answer for the
user, or read LarkCode's files for them: the quiz checks their understanding. Collect one letter per question, then run
`larkcode quiz answer <letter 1> <letter 2> ...` in order. Grading is instant (no model call). Show the grades and
feedback. After a failed round, offer `/lc-reexplain` and another `/lc-quiz`.
