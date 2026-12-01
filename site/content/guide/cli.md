# The command line

`stepwise --help` lists every command. The ones you use most:

| Command                          | Does                                                                   |
| -------------------------------- | ---------------------------------------------------------------------- |
| `stepwise init`                  | Sets LarkCode up in the current project and picks its models           |
| `stepwise keys set <provider>`   | Saves an API key once, for every project and the app                   |
| `stepwise models [<provider>]`   | Shows each role's model, or puts every role on one provider's model    |
| `stepwise doctor`                | Checks the whole setup and says how to fix what's missing              |
| `stepwise spec "<request>"`      | Has the planner write the spec (`--feedback "..."` revises it)         |
| `stepwise plan`                  | Writes the hidden answer key and the chunk plan                        |
| `stepwise approve`               | Approves whatever is waiting: the spec, the plan, a chunk or a re-plan |
| `stepwise reject --reason "..."` | Asks for a different approach to the current chunk                     |
| `stepwise back`                  | Takes the current chunk out and reopens the previous one               |
| `stepwise review`                | Shows the review of your edits; `accept`, `reject` or `answer` an item |
| `stepwise replan`                | Shows or revises a proposed re-plan                                    |
| `stepwise quiz`                  | Takes the quiz on the current chunk                                    |
| `stepwise verify`                | Manual tests for the current chunk; `verify check <n>` checks one off  |
| `stepwise reexplain`             | Explains the current chunk again, another way                          |
| `stepwise next`                  | Shows the current chunk again                                          |
| `stepwise status [--json]`       | Where the session is and what to do next                               |
| `stepwise check-models`          | Checks that each configured model returns valid output                 |

The CLI and the desktop app read and write the same `.harness/` folder, so you can switch between them at any point.
