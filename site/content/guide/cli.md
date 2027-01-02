# The command line

`larkcode --help` lists every command. The ones you use most:

| Command                          | Does                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------- |
| `larkcode init`                  | Sets LarkCode up in the current project and picks its models                                      |
| `larkcode keys set <provider>`   | Saves an API key once, for every project and the app                                              |
| `larkcode chatgpt signin`        | Signs in to ChatGPT, to run models on your Plus or Pro plan (`signout`, `models`)                 |
| `larkcode models [<provider>]`   | Shows each role's model, or puts every role on one provider's model; `--list` lists its models    |
| `larkcode config`                | Shows every project setting; `config set <key> <value>` changes one                               |
| `larkcode language`              | Shows or changes the language LarkCode's own text is in (`en`, `ja` or `auto`)                    |
| `larkcode doctor`                | Checks the whole setup and says how to fix what's missing                                         |
| `larkcode hld "<request>"`       | Writes the High Level Design (`--feedback "..."` revises it; or `spec`)                           |
| `larkcode lld`                   | Writes the Low Level Design and its chunks (or `plan`)                                            |
| `larkcode approve`               | Approves whatever is waiting: the HLD, the LLD, a chunk or a re-plan                              |
| `larkcode change "..."`          | Has a small change (up to about 200 lines) written in one chunk, with no HLD or LLD               |
| `larkcode fix --problem "..."`   | Has a problem in the current chunk fixed, keeping its approach                                    |
| `larkcode reject --reason "..."` | Asks for a different approach to the current chunk                                                |
| `larkcode back`                  | Takes the current chunk out and reopens the previous one                                          |
| `larkcode skills`                | Lists the AGENTS.md / CLAUDE.md files and skills the models are given                             |
| `larkcode history`               | Lists each approved chunk's commit on your branch, with its files                                 |
| `larkcode usage`                 | Shows the tokens each role has used, and how full its context window was with its latest request  |
| `larkcode revert <commit>`       | Undoes a chunk's commit (or only the files you name) with a new commit                            |
| `larkcode review`                | Shows the review of your edits; `accept`, `reject` or `answer` an item                            |
| `larkcode replan`                | Shows or revises a proposed re-plan                                                               |
| `larkcode quiz`                  | Takes the quiz on the current chunk                                                               |
| `larkcode verify`                | Manual tests for the current chunk; `verify check <n>` checks one off                             |
| `larkcode reexplain`             | Explains the current chunk again, another way                                                     |
| `larkcode next`                  | Shows the current chunk again                                                                     |
| `larkcode status [--json]`       | Where the session is and what to do next                                                          |
| `larkcode chat-mode [<mode>]`    | Shows or switches the chat mode; `explain` makes the session read-only                            |
| `larkcode check-models`          | Checks that each configured model returns valid output                                            |
| `larkcode recover [<how>]`       | Shows what is broken in the state folder; `repair`, `restore` or `reset` it                       |
| `larkcode migrate [<folder>...]` | Moves projects from older versions to where LarkCode now keeps their files                        |
| `larkcode permissions`           | Shows or changes what the chat may read and run without asking                                    |
| `larkcode github`                | Shows the GitHub connection; `github access` sets whether the chat may write ([GitHub](./github)) |

The CLI and the desktop app read and write the same state folder, so you can switch between them at any point.

If LarkCode's files in the state folder are ever broken (a file cut short, or a session stopped halfway through a step),
the project still opens: the desktop app shows what is wrong and the same three ways out as `larkcode recover`.
`repair` fixes what can be fixed in place, `restore` brings back LarkCode's files from the newest checkpoint that
checks out, and `reset` removes them so you set the project up again. Each one first saves the old files in a
checkpoint (`refs/larkcode/checkpoints/before-...`) and never changes your code.

## Settings from the command line

`larkcode config` changes the same settings as the desktop app's **Settings…** dialog. The keys follow
`config.json` (see [Configuration](./configuration)):

```bash
larkcode config                                   # show every setting
larkcode config set mode pro                      # also applies pro's depth, quiz and chunk size
larkcode config set depth brief quiz.passThreshold 70%
larkcode config set models.planner anthropic:claude-opus-5-5
larkcode config set language ja                   # the models answer and write in Japanese
larkcode config set models.all openai-compatible:qwen3 models.all.baseUrl http://localhost:1234/v1
larkcode config set models.explainer.maxOutputTokens 16000
larkcode config set models.planner.effort high    # low, medium, high or max
larkcode config set chunks.review off             # no logic review of each chunk
larkcode config set chunks.lean off               # start each chunk with every design, as before
larkcode config set checks.build "npm run build" checks.timeoutMs 120000
larkcode config unset models.explainer.apiKeyEnv
```

`<role>` is `planner`, `chunker`, `explainer`, `reconciler`, `quizmaster`, or `all` for every role. Pairs given in one
command are saved together and checked as a whole, so nothing is written if any of them is wrong.

## What the chat may read and run

The chat can read files, list folders and run commands (with no shell) to answer you, in the project and in other
folders. Rules work like Claude Code's permissions and live in `permissions.json` in your LarkCode config folder, never
in the project, so a cloned project can't give itself access:

```bash
larkcode permissions                              # show the rules for this project and every project
larkcode permissions add-dir ~/notes              # the chat may read and look around in ~/notes
larkcode permissions add-repo acme/api            # attach a GitHub repository for the chat to read
larkcode permissions allow "Bash(git log:*)"      # run git log with any arguments without asking
larkcode permissions deny "Read(~/.ssh/**)" --global
larkcode permissions ask "Bash(npm:*)"            # always ask first, whatever else allows it
larkcode permissions remove "Bash(git log:*)"
larkcode permissions commands read-only           # run every command that only reads without asking
larkcode permissions commands all --global        # run every command without asking (dangerous)
```

A rule is `Read`, `Read(<path or glob>)`, `Bash`, `Bash(<command>)` or `Bash(<prefix>:*)` (also
written `Bash(<prefix> *)`). `deny` wins, then `ask`,
then `allow`. With no rule, reading in the project and the extra folders, and read-only commands there (`ls`, `cat`,
`head`, `tail`, `wc`, `grep`, `stat`, `du`, `pwd`), go ahead; anything else asks in the chat, where "always allow"
saves a rule for that project: for the command you see, or for its program with any arguments, such as every `sed`
command. A rule for a whole program covers commands that change files too, so `Bash(sed:*)` covers `sed -i`. A link that leads out of those folders asks too. Allowing more (`allow`, `add-dir`, `add-repo`, `remove`) only works in a terminal.

To be asked less, choose **Settings… › Commands the chat runs**, or use `larkcode permissions commands`:

- `ask` (the default): as above.
- `read-only`: commands known to only read go ahead too, in the project and the extra folders: `sed` that only prints,
  `find` without `-delete` or `-exec`, `git log`, `diff`, `show`, `status` and the like (run where the `.git` folder is),
  `rg`, `jq`, `sort`, `tree` and a few more. `sed -i`, or an option LarkCode doesn't know, still asks. If you committed
  an env file, `git log` and `git diff` can show its old values.
- `all`: every command runs with no card, even ones that delete files, install packages or reach the internet, anywhere
  on your computer, and the chat reads any file. This is dangerous: the checkpoint LarkCode saves first can't bring back
  files outside the project or ones git ignores. Your `deny` and `ask` rules, LarkCode's own folder and GitHub's setting
  still apply, and Explain mode treats it as `read-only`.

In Code mode the chat also does what you ask of your machine once you allow it: delete or move files, wipe the project
to start over, install packages, run git or scripts. Commands that can delete files or other work (`rm`, `find -delete`,
shells such as `bash -c`, `git clean`, `git reset --hard`, `git push --force`, also through `sudo` and the like) ask
every time, with no "always" choice, unless you chose `all`. A rule covers one only if it names it: `Bash(rm:*)` does, `Bash(git:*)` doesn't
cover `git reset --hard`. Before the first
command that may change the project in a message, LarkCode saves it in the checkpoint
`refs/larkcode/checkpoints/before-chat-command`. Explain mode only looks.

The values in your env files stay hidden from the model: a command that would print one asks first, searches leave them
out, and the values of the env files in the project's top folder and the command's folder are taken out of what any
command prints. A script that prints them in another form can still show them.

A command may run for 15 minutes, and is stopped sooner when it prints nothing for 3 minutes; the chat shows how it is
getting on, and Stop ends it. Read-only commands get 30 seconds. Run dev servers in the Terminal panel.

LarkCode's own folder for the project, outside it, is open to the chat: it reads it, inspects its files and copies them
(such as pictures you sent) into the project without asking. Changing or deleting a file in it asks every time. The folder
itself can't be deleted from the chat, and commands can't change other projects' folders. Wiping the project leaves it
alone.
