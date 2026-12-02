# The command line

`stepwise --help` lists every command. The ones you use most:

| Command                          | Does                                                                   |
| -------------------------------- | ---------------------------------------------------------------------- |
| `stepwise init`                  | Sets LarkCode up in the current project and picks its models           |
| `stepwise keys set <provider>`   | Saves an API key once, for every project and the app                   |
| `stepwise models [<provider>]`   | Shows each role's model, or puts every role on one provider's model    |
| `stepwise config`                | Shows every project setting; `config set <key> <value>` changes one    |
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

## Settings from the command line

`stepwise config` changes the same settings as the desktop app's **Settings…** dialog. The keys follow
`.harness/config.json` (see [Configuration](./configuration)):

```bash
stepwise config                                   # show every setting
stepwise config set mode pro                      # also applies pro's depth, quiz and chunk size
stepwise config set depth brief quiz.passThreshold 70%
stepwise config set models.planner anthropic:claude-opus-5-5
stepwise config set models.all openai-compatible:qwen3 models.all.baseUrl http://localhost:1234/v1
stepwise config set models.explainer.maxOutputTokens 16000
stepwise config set checks.build "npm run build" checks.timeoutMs 120000
stepwise config unset models.explainer.apiKeyEnv
```

`<role>` is `planner`, `chunker`, `explainer`, `reconciler`, `quizmaster`, or `all` for every role. Pairs given in one
command are saved together and checked as a whole, so nothing is written if any of them is wrong.
