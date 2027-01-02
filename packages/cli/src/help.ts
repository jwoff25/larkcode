import { msg, textOf } from "@larkcode/i18n";
import { ProviderKindSchema } from "@larkcode/schema";

const HELP = msg(`LarkCode: build software with an AI that teaches.

Usage: larkcode <command> [options]

Getting started:
  init [path]    Set LarkCode up in a project (default: the current directory):
                 picks models (on a terminal it asks). LarkCode keeps
                 its files outside the project, in your LarkCode folder
                   --mode <learn|pro|custom>   Starting preset (default: learn)
                   --provider <name>           Use this provider's default model for every role
                                               (default: the first one with a key): anthropic,
                                               openai, chatgpt, google, deepseek,
                                               qwen, alibaba-token-plan, kimi, glm, minimax
                                               or ollama
                   --model <id>                Use this model instead of the provider's default
                   --region <global|china>     For qwen, kimi, glm and minimax: use the
                                               mainland-China endpoint (default: global)
                   --force                     Start over where LarkCode is already set up
                   --agent-notes               Also add LarkCode's instructions for AI coding
                                               agents (Cursor, Codex, ...) to AGENTS.md
  keys           List the API keys LarkCode can use, and where each comes from
    set <provider|VAR>         Save a key for every project (asked for, hidden;
                               or piped on stdin), such as "keys set anthropic",
                               or "keys set github" for a GitHub token
    remove <provider|VAR>      Forget a saved key
  chatgpt        Show the ChatGPT account LarkCode is signed in to. Its Plus or Pro
                 plan (the one Codex uses) then runs the "chatgpt" provider's models
    signin                     Sign in, in your browser
                   --new-account               Not the account used last time
    signout                    Sign out here and in ChatGPT
    models                     List the models your plan can run
  models [provider] [path]
                 Show each role's model, or put every role on a provider's model
                   --model <id>                Instead of the provider's default
                   --region <global|china>     The provider's mainland-China endpoint
                   --list                      List the provider's models; changes nothing
                   --search <text>             With --list: only the models that match
  config [path]  Show every project setting: mode, explanations, quizzes, manual
                 tests, chunk size, each role's model and the check commands (the
                 same settings as the desktop app's Settings)
    set <key> <value>... [path]
                               Change settings, saved together, such as
                               "config set depth brief" or "config set
                               models.all openai-compatible:qwen3
                               models.all.baseUrl http://localhost:1234/v1".
                               Setting mode also applies its preset
    unset <key> [path]         Remove an optional setting, such as a role's
                               model, models.planner.baseUrl or checks.test
  language [en|ja|auto]
                 Show or change the language LarkCode's own text is in, here and
                 in the desktop app (auto: this computer's language)
  doctor [path]  Check that everything LarkCode needs is set up, and say how to
                 fix what isn't

Working on a project:
  hld <request>  Have the planner write the High Level Design (spec.md)
                 for what you want to build, asking clarifying questions first.
                 "spec" does the same
                   --feedback <text>           Revise the current HLD instead
  change <what>  Have a small change (up to about 200 lines) written in one chunk,
                 with no HLD or LLD, once the task before it is finished
  approve [path] Approve whatever is waiting for you: the HLD, the LLD, the
                 current chunk or a re-plan. If you edited the chunk, LarkCode
                 reviews your edits first; if you changed direction, it updates
                 the rest of the plan. Then shows the next chunk
  fix [path]     Have a problem in the current chunk fixed, keeping its approach
                   --problem <text>            What is wrong with it (asked if not given)
                   --discard-edits             Even if you have changed the chunk's files
  reject [path]  Reject the current chunk and get a different approach, or turn
                 down a proposed re-plan (the old plan stays)
                   --reason <why>              Why, such as "too complex" (asked if not given)
                   --discard-edits             Even if you have changed the chunk's files
  review         Show the review of your edits to the current chunk
    accept <n>                 Apply LarkCode's proposed fix or completion
    reject <n>                 Keep your code as it is
    answer <n> <kind>          Say what an edit is: partial, bug, style,
                               early-work or direction-change
  lld [path]     Write the Low Level Design (lld.md) and the chunks; each
                 chunk is written and built when you reach it. Shows the LLD's
                 chunks once written. "plan" does the same
                   --feedback <text>           Rewrite the LLD to address this
  replan [path]  Update the rest of the plan after a change of direction, or show
                 the proposed plan diff
                   --feedback <text>           Revise the proposed re-plan
  quiz           Take the multiple-choice quiz on the current chunk (on a
                 terminal it asks each question, then grades your answers);
                 after a failed round, run it again for new questions
    answer <answer>...         Answer every question at once, in order, each
                               with a choice's letter (A, B...)
    skip                       Skip the quiz, where quizzes are optional
  verify         Get manual tests for the current chunk, to try by hand (on a
                 terminal it asks about each one); check them off, then approve
    check <n>...               Check off the tests that worked
    uncheck <n>...             Put tests back on the list
    skip                       Skip them, where manual tests are optional
  reexplain [path]
                 Explain the current chunk again, another way
                   --focus <what>              What you found unclear
  next [path]    Write the current chunk into your files and show it with its
                 explanation (shows it again if it is already waiting)
  back [path]    Take the current chunk out of your files and reopen the previous one
                   --discard-edits             Even if you have changed its files
                   --to <chunk>                Go back to an earlier chunk (such as 007)
                                               and continue from there; saves a checkpoint
  restart plan|spec|fresh [path]
                 Start the task over from any phase: the LLD's review (every
                 chunk undone), the HLD's review (LLD dropped too), or a blank
                 request; everything is saved in a checkpoint first
  recover [repair|restore|reset] [path]
                 When LarkCode's files for a project are broken: show what is
                 wrong, then fix what can be fixed in place (repair), restore
                 them from the newest sound checkpoint (restore), or remove them
                 to set the project up again (reset). The old files are saved
                 first; your code is never changed
  migrate [path...]
                 Move projects from older versions to the new layout: LarkCode's
                 files go from .harness/ in the project to your LarkCode folder.
                 Any other command, or opening the project in the app, does this
                 for that project too
  skills [path]  List the AGENTS.md / CLAUDE.md instructions and the skills the
                 models are given, the skills the current task uses, and any
                 left out and why
  history [path] List the approved chunks' commits on your branch (each approved
                 chunk is its own commit), with the files each changed
  usage [path]   Show the tokens the project's model calls have used, for each
                 role: input (and how much the prompt cache served) and
                 output, and how full its context window was last time
  revert <commit> [file...]
                 Undo a chunk's commit, or only some of its files, with a new
                 commit; later changes to those files are kept
                   --path <dir>                The project (default: the current directory)
  status [path]  Show where the session is, what to do next, and where LarkCode
                 keeps its files for the project
                   --json                      As JSON, for scripts and agent tools
  chat-mode [code|plan|explain] [path]
                 Show the chat's mode, or switch it. Explain mode is read-only:
                 LarkCode only explains, refuses every command that would change
                 the project or the session, and the Claude Code plugin denies
                 edits and shell commands, until you switch back
  hook <event>   Claude Code plugin hooks; reads the hook's JSON on stdin
    pre-tool-use               Deny Edit/Write calls the session doesn't allow:
                               files outside the current chunk, more lines than
                               its budget, or code before a chunk is open; in
                               explain mode, every edit and shell command
    session-start              Tell Claude about the LarkCode session
  check-models [path]
                 Send a sample planner prompt to each model the project uses
                 and check that the replies pass schema validation
                   --provider <{providers}>
                   --model <id>                Check this model instead of the configured ones
                   --base-url <url>            API endpoint (required for openai-compatible; ollama defaults to localhost)
                   --api-key-env <VAR>         Read the API key from this variable
  trust [path]   Allow the custom endpoints (baseUrl) in the project's config.json to
                 receive your API keys; LarkCode asks before using a new one
  permissions    Show what the chat may read and run without asking, for this
                 project and every project (rules work like Claude Code's)
    allow|ask|deny <rule>...   Add rules such as "Read(~/notes/**)", "Bash(git log:*)"
                               or "Bash(npm test)"; deny wins, then ask, then allow
    add-dir <folder>...        Let the chat read and look around in another folder
    add-repo <owner/repo>...   Attach a GitHub repository the chat reads for context
    remove <rule|folder|repo>...
                               Take a rule, a folder or a repository out again
                   --global                    For every project, not just this one
                   --project <path>            For that project (default: this folder)
  github         Show the GitHub connection (token from "keys set github") and
                 whether the chat may write to GitHub
    access <off|ask|allow>     Let the chat write files to branches, open pull
                               requests and issues, and comment: never, after
                               you approve each write, or without asking
                   --project <path>            For that project only (default: every project)

Options:
  -h, --help     Show this help
  -v, --version  Show the version`);

/** What `larkcode help` prints, in the user's language. */
export function helpText(): string {
  // Filled in here, as a translation is looked up by the text as it is written above.
  return textOf(HELP).replace("{providers}", ProviderKindSchema.options.join("|"));
}
