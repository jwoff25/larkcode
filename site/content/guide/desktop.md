# The desktop app

The app drives the same session as the CLI, in dockable panels. Open a project folder, set LarkCode up in it, and
use the actions bar (Approve, Reject, Back, ...), the Session menu or its shortcuts.

## Several projects at once

Each window has one project, and every window works at the same time: start a plan in one project and keep reviewing
chunks in another. **File > Open Project…** in a window that already has a project opens the new one in its own
window, so whatever the first window is doing carries on. To switch the current window to another project instead,
use **File > Open Project in This Window…** (⌘/Ctrl + Shift + O) once it has finished what it is doing. Opening a project that is already open brings its window to
the front instead of opening it twice. When you quit, LarkCode remembers which projects were open and opens a window
for each of them the next time it starts. Launching the app again while it runs just opens a new window.

## Panels

The header shows where the session is: **Request · HLD · LLD · Chunk 1 of 3 · 2 · 3 · Done**. Steps that are done
have a tick and the current one is highlighted. Click a step to open what shows it: the HLD or LLD in Plan, the
chunk you're on in the Changes tab, a later chunk in the LLD, and History at the end.

To the right of the chat, the panels sit in one row of tabs, in the order you use them:

| Panel        | Shows                                                                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Changes      | The chunk's title and summary, its code with the notes in it, then why it was done this way and how to check it                                            |
| Quiz         | The chunk's quiz, your results, and "explain it another way"                                                                                               |
| Manual tests | Things to try by hand to see the chunk working, to check off                                                                                               |
| Plan         | The HLD (your request and the High Level Design) or the LLD (every chunk and its status, and a proposed re-plan with its diff), with a switch between them |
| Code         | Every project file, highlighted, with its margin notes (see below)                                                                                         |
| History      | The chunk commits, which you can revert                                                                                                                    |
| Review       | What LarkCode made of your edits: fixes to accept or reject, questions                                                                                     |

The panel that needs you comes to the front as the session moves on: Plan when the HLD or LLD is ready, Changes
for each chunk, then Quiz and Manual tests once their questions or test cases are written (a new chunk always
shows its changes first). You can drag a tab to split the panels if you want two side by side.

### Notes in the code

A chunk's notes are cards in the code, each just above the lines it explains, so there's nothing to hover. The
**Notes** switch above the code changes that: **Beside** shows them in a card next to the code for the line you hover
or click (click again to unpin), and **Hidden** leaves only the coloured bars beside the marked lines. The window
remembers your choice, and the Code panel uses it too.

## What each file is for

Above the code, **About this file** says in a few plain sentences what the open file is for and what its code does.
Each chunk that changes a file updates its summary, and the words that changed are in red. Once you approve the chunk,
the summary stays in the **Code** panel, which tells you if the file has changed since.

## Margin notes and explain mode

When you approve a chunk, its explanations are kept as **margin notes** on the code they explain. The **Code** panel
shows every file in the project with syntax highlighting and marks the lines that have notes: hover a marked line to
read its note, click to pin it. A note is tied to its exact lines. It moves with them when code is added above, and
disappears as soon as they are changed or deleted, so a note never describes code that isn't there any more.

The chat's **Explain** mode (the mode menu, or Shift+Tab) only explains: ask about the spec, the plan, the design or
any code, and the notes from each answer are added to the Code panel. Explain mode is strictly read-only. While it is
on, every button that would change something is disabled, and LarkCode itself refuses to write a project file or move
the session, from the app, the command line (`larkcode chat-mode`) or Claude Code. Switch back to Code or Plan to act.

Report a bug while a chunk waits for you and LarkCode checks whether it belongs to that chunk, which holds Approve for a
moment. If it does, the chunk is fixed and shown again. If it doesn't, the chunk stays as it is, and LarkCode plans the
fix in the background and asks whether you want it as the next chunk or the last one. You can approve the chunk before
you answer.

### Big requests while a plan is under way

Ask for a new feature in the middle of a plan and LarkCode saves it, with any files you attached, so you never have to send
it again. It asks where the request goes, and you can carry on with the chunk on show meanwhile:

- **Add to the current plan.** LarkCode drafts what changes in the HLD and the LLD and the new chunks, in the background. You
  review only that in the Plan tab, then press **Add to the plan**. Chunks you approved stay approved.
- **Queue as the next plan.** The request waits under **Up next** in the Plan tab, where you can edit or remove it. After
  the last chunk, LarkCode offers to start it. Until you press **Start next plan**, the finished plan stays open, so you
  can go back to its chunks or ask for more. The next plan then replaces it.

## Slash commands

Type `/` in the chat box for a list of commands, and keep typing to narrow it. Enter runs the highlighted one, Tab fills
it in and Escape closes the list. A command that approves, rejects or otherwise moves the session is only filled in while
its name is half typed, so press Enter again to run it. The list shows only what you can do at the current step.

| Command                                          | What it does                                                      |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| `/compact [what to keep]`                        | Summarizes the conversation to free up the model's context window |
| `/clear`                                         | Starts a fresh conversation. The task and its designs stay        |
| `/context`                                       | Shows how full the context window is                              |
| `/code`, `/plan`, `/explain` `[message]`         | Switches the mode, and sends the message in it                    |
| `/approve`, `/reject [reason]`, `/next`, `/back` | The buttons of the current step                                   |
| `/reexplain [focus]`                             | Explains the chunk again, another way                             |
| `/quiz`, `/skip-quiz`, `/tests`, `/skip-tests`   | The quiz and the manual tests                                     |
| `/write-lld`, `/update-lld`                      | Writes the LLD, or updates the rest of it                         |
| `/new`, `/restart-hld`, `/restart-lld`           | Starts a new task, or this one over from a design. Asks first     |
| `/stop`                                          | Stops the step in progress                                        |
| `/settings`, `/keys`, `/github`, `/terminal`     | Opens that part of the app                                        |

`/compact` and `/clear` can be sent while LarkCode is working: they wait in the queue like a message. Neither deletes
anything from the chat, but `/clear` drops requests you were offered a plan for and never started. After `/clear` the earlier messages are folded away behind **Show earlier messages**.

## Asking about specific lines

In the **Changes** and **Code** panels you can ask about particular lines. Drag across the code, or click a line
number and Shift-click another, then press **Ask LarkCode** in the notes card. The lines go to the chat box as a chip;
type your question (or just press Enter to have them explained). LarkCode reads the question with those lines, in
whatever mode the chat is in: in Explain mode the answer also leaves margin notes on them, and in Code mode you can ask
for a change to just those lines.

## Terminal

Press **Terminal** in the header, or Ctrl+\` (on every OS), to open a terminal under the panels. It runs your usual
shell (`$SHELL`, or PowerShell on Windows) in the project folder, so you can run the project, its tests or git without
leaving the app. Close it the same way, or with its × button: the shell keeps running and its output is still there
when you open it again. The restart button starts a fresh shell, the bin ends it, and once a shell has ended, Enter
starts a new one. Drag its top edge to make it taller; the height is remembered. Switching the window to another
project, or closing it, ends its shells.

Press **+** in the terminal's toolbar, or Ctrl+Shift+\`, to open another terminal in a new tab (up to 8). Each tab runs
its own shell, so a dev server can keep running in one while you use git in another. Click a tab, or use the arrow keys
on the tabs, to switch; the restart and bin buttons act on the tab you're in. The × on a tab closes it and ends its
shell; closing the last tab hides the panel. Reloading the window (View > Reload) keeps every tab's shell.

To ask about something a command printed, such as an error or a failing test, select it with the mouse, right-click
it and choose **Ask LarkCode about this** (or press **Ask LarkCode** in the terminal's toolbar while it is selected).
The output goes to the chat box as a chip, as selected code does; type your question, or send it as it is to have the
output explained. Output too long for one message keeps its last part.

The terminal is yours, not LarkCode's: what you change there counts as your own edits (LarkCode reviews them like edits
from your editor), and it works in explain mode too.

## Layouts

Drag a panel's tab to move it, split the window or stack panels as tabs. The **Layout** menu in the header has three
presets:

- **Learner**: every panel as one row of tabs.
- **Pro**: the same, with the review split off beside the chunk so both show at once.
- **Minimal**: the same as Learner.

A project starts with the preset that matches its mode. Choosing a preset, or **Save to project** for your own
arrangement, saves it under `layout` in `config.json`, so it travels with the project. **Export…** writes the
current arrangement to a `.larkcode-layout.json` file to share; **Import…** loads one and saves it to the project.
How you last arranged a project's panels is also remembered on your computer until the project's layout changes.

## Settings

Choose **Settings…** (in the header, or LarkCode → Settings… on macOS, File → Settings… elsewhere, ⌘/Ctrl + ,) to
change the open project's settings without editing `config.json` by hand: explanation depth, whether quizzes
and manual tests are off, optional or required, the quiz pass mark, the chunk size, and the model for each role
(provider, model name, base URL, and under **More options** the API key variable, context window, output limit and
thinking effort). **Writing chunks** turns step-by-step work and the logic review on or off.
**Use this model for every role** copies one role's model to the others. Fields are checked before anything is saved,
and invalid ones are marked with what to fix. Saving keeps everything else in the file (mode, checks, layout) and
reports what changed. Changes apply from the next step; a new chunk size suits the next plan best, since the current
plan was sized for the old one.

## API keys

Choose **API keys…** (on the start screen, in the header, or in the LarkCode/File menu) to save the keys your models
use. Each key is saved under the name of the environment variable it stands in for, such as `ANTHROPIC_API_KEY`,
encrypted with your system's keychain (Keychain on macOS, DPAPI on Windows, the Secret Service or KWallet on Linux),
in the app's own data folder. Keys are never written to the project and never shown again; a saved key is used instead
of one in the environment.

On a Linux desktop without a keyring, keys can't be saved; set them in the environment you start LarkCode from.

## Keyboard shortcuts

| Action                      | Shortcut                   |
| --------------------------- | -------------------------- |
| Approve                     | ⌘/Ctrl + Enter             |
| Reject…                     | ⌘/Ctrl + Shift + Backspace |
| Back                        | ⌘/Ctrl + Shift + B         |
| Show next chunk             | ⌘/Ctrl + Shift + Enter     |
| Re-explain                  | ⌘/Ctrl + Shift + E         |
| Cancel                      | ⌘/Ctrl + .                 |
| Open project                | ⌘/Ctrl + O                 |
| Settings…                   | ⌘/Ctrl + ,                 |
| Toggle terminal             | Ctrl + \`                  |
| New terminal                | Ctrl + Shift + \`          |
| New window                  | ⌘/Ctrl + Shift + N         |
| Open project in this window | ⌘/Ctrl + Shift + O         |
