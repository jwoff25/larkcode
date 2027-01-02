# Configuration

LarkCode keeps everything it saves about a project (settings, spec, plan, chunks, chat, files you send in the chat and
the log) in a state folder outside the project, so nothing of its own ends up in your code or your commits. Each project
has one folder, named after the project, under `projects/` in the LarkCode config folder: `~/.config/larkcode/projects/`
on macOS and Linux (or in `$XDG_CONFIG_HOME/larkcode`), and `%APPDATA%\LarkCode\projects\` on Windows. `larkcode status`
prints its path. If you move or rename a project, LarkCode finds its state again the next time you open it. A copy of a
project, or a clone on another computer, starts without a session.

Older versions kept this in a `.harness/` folder inside the project. LarkCode moves it the first time you open the
project, or run any command in it, and removes the old folder once the copy is checked. `larkcode migrate <folder>...`
does several projects at once.

`config.json` in that folder holds the project's settings. It never contains API keys. Every field but
`layout` can be changed without editing the file: with **Settings…** in the desktop app, or with
`larkcode config set` on the command line (see [The command line](./cli#settings-from-the-command-line)). Both check the
values before writing.

```jsonc
{
  "version": 1,
  "mode": "learn",
  "depth": "teach",
  "quiz": { "mode": "gated", "passThreshold": 0.8 },
  "manualTests": { "mode": "off" },
  "budget": { "targetMin": 100, "targetMax": 200, "boilerplateMax": 300 },
  // One entry per role: planner, chunker, explainer, reconciler and quizmaster.
  "models": { "planner": { "provider": "anthropic", "model": "claude-sonnet-4-5" } },
  "checks": { "setup": ["npm", "install"], "build": ["npm", "run", "build"], "test": ["npm", "test"] },
  "layout": { "preset": "learner" }
}
```

| Field                | Meaning                                                                                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`               | `learn`, `pro` or `custom`: the preset the other settings started from                                                                                                            |
| `language`           | The conversation language, `en` or `ja`: what the models answer and write in; absent means LarkCode's own language                                                                |
| `depth`              | `teach` (full explanations) or `brief`                                                                                                                                            |
| `quiz.mode`          | `off`, `optional` or `gated` (must pass before the next chunk)                                                                                                                    |
| `quiz.passThreshold` | The share of the quiz to get right to pass, from 0 to 1                                                                                                                           |
| `manualTests.mode`   | `off`, `optional` or `gated` (check off every manual test before approving the chunk); absent means `off`                                                                         |
| `budget`             | Changed lines per chunk: aim between `targetMin` and `targetMax`; boilerplate up to `boilerplateMax`. Guidance for the planner: a chunk that ends up bigger is kept as is         |
| `models`             | The model for each role (see [Models and providers](./models))                                                                                                                    |
| `checks`             | The project's `setup`, `build` and `test` commands, as argument lists; written with the spec                                                                                      |
| `checks.timeoutMs`   | Time limit for each check command                                                                                                                                                 |
| `checks.preview`     | How the design review opens a web UI: `{ "url": "index.html" }`, or `{ "command": [...], "url": "http://localhost:{port}/" }` for a dev server (`{port}` is a free port)          |
| `checks.pictures`    | Draws the screens of a game or native app to PNG files in the folder `LARKCODE_PICTURES` names, without opening a window, for the design review                                   |
| `design.review`      | `false` turns off the design review of UI chunks (see below); absent means on                                                                                                     |
| `chunks.loop`        | `false` has the chunker write each chunk in one answer instead of step by step with tools; absent means on                                                                        |
| `chunks.review`      | `false` turns off the logic review of each chunk; absent means on                                                                                                                 |
| `chunks.lean`        | Each chunk starts with only the designs it needs, the model looks up the rest, and what the reviews find is fixed in the same conversation, which is faster; `false` turns it off |
| `skills.builtin`     | `false` turns off LarkCode's built-in skills (see below); absent means on                                                                                                         |
| `layout`             | The desktop app's panels: `{ "preset": "learner" \| "pro" \| "minimal" }`, or `{ "preset": "custom", "dock": { ... } }` saved from the app                                        |

The rest of the state folder (the spec, plan, chunks, reviews and log) is written by LarkCode. Edit `spec.md` freely
before approving it; leave the JSON files to LarkCode.

## Languages

LarkCode speaks English and Japanese. There are two settings:

- **LarkCode's own language** is for its menus, buttons, messages and command line, in every project. It starts as your
  computer's language. Change it in **Settings…**, in the app's **Language** menu, or with `larkcode language ja` (`en`,
  `ja`, or `auto` to follow the computer again). It applies at once.
- **The conversation language** is what the models answer you in, and write the designs, plans, explanations, quizzes,
  manual tests and code comments in. It is the same as LarkCode's own language unless you choose another for a project,
  in **Settings…** or with `larkcode config set language en`.

What is already written, in the chat, the designs or your code, stays in the language it was written in.

## Instructions and skills

The models that design, write and review your code follow the instruction files you keep for coding agents:

- `AGENTS.md`, `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` at the project root and in any subfolder (a
  subfolder's file applies to the files under it), and `.claude/rules/*.md`.
- Your own `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and `AGENTS.md` in the LarkCode config folder.
- Files they import with `@path` (a project file can only import files in the project).

LarkCode also finds [Agent Skills](https://agentskills.io): folders with a `SKILL.md` in the project's
`.larkcode/skills/`, or in `.claude/skills/` or `.agents/skills/` in the project or your home folder. When you ask
LarkCode to make a skill, it goes in `.larkcode/skills/`, which you can commit to share it with the project. The models
see every skill's name and description; the HLD picks the skills that fit the task and lists them under **Skills**, and
the models that write the task then follow those skills in full. Run `larkcode skills` to see what the models are given,
and why a file was left out.

LarkCode also ships twelve built-in skills, adapted for its way of working: `test-driven-development` and
`systematic-debugging` (from [obra/superpowers](https://github.com/obra/superpowers), MIT), `frontend-design`
(from [anthropics/skills](https://github.com/anthropics/skills), Apache-2.0), and `security-and-hardening`,
`api-and-interface-design`, `code-simplification`, `documentation-and-adrs` and `frontend-ui-engineering` (from
[addyosmani/agent-skills](https://github.com/addyosmani/agent-skills), MIT), `web-interface-guidelines` (from
[vercel-labs/web-interface-guidelines](https://github.com/vercel-labs/web-interface-guidelines), MIT) and
`ui-design-fundamentals` (LarkCode's own summary of WCAG 2.2, Nielsen Norman Group, Material Design, Apple's Human
Interface Guidelines and Refactoring UI), `design-system-setup` (LarkCode's own guide to setting up a component kit
and design tokens) and `svg-illustration` (LarkCode's own guide to icons and drawings). They are plain Markdown, with no scripts. A task with a user interface
always follows `ui-design-fundamentals` and `frontend-design` (and, on the web, `web-interface-guidelines`,
`design-system-setup` and `svg-illustration`), even if
the planner didn't choose them, and its HLD has a **Design direction** section that every chunk follows. A skill of yours with the same name replaces one, and **Use LarkCode's built-in skills** in Settings (or
`larkcode config set skills.builtin off`) turns them off.

### Language guides

LarkCode has a short guide for each of these languages: JavaScript and TypeScript, Python, Go, Rust, Java, Kotlin, C# and
.NET, C and C++, Swift, Ruby, PHP, Dart and Flutter, Elixir, shell scripts, and SQL. Each says how such a project is
installed, built and tested, what tends to break its setup, and which mistakes to look out for.

The models only get the guides of the languages at hand: those of a chunk's own files while it is written and reviewed,
and those of the plan, the request or the project otherwise. Your instruction files and the project's own commands win
over a guide. `larkcode skills` shows which guides are in use, and turning off the built-in skills turns them off too.

## Design review

For a task with a user interface, the HLD's **Design direction** ends with a **Design system**: the component kit
(shadcn/ui on Tailwind for a React app unless the project already has one, plain CSS custom properties for a page
without a framework, the platform's own components for a native app) and the tokens every chunk uses: a palette with
roles, fonts, a type scale, spacing and corner radius. LarkCode checks that the palette's text colours reach WCAG AA
contrast and asks the planner to fix them if not.

The design direction also shows a **mock** of each main screen (up to five): a picture of the screen as the finished
product should look, once in each view the product supports, in the design system's colours and type with realistic content, so you approve a look rather
than a description. Click a mock to see it at full size, and open **Mock HTML** under it for its source. The mocks
are part of the HLD, so the plan, every chunk and the design review follow them; edit or remove one in
`spec.md` like any other part of the HLD.

Before it designs anything with a user interface, the planner asks which views to support, unless your request says:
desktop, tablet and phone for a website, say, or phone and tablet for an app. The design direction lists them after
**Views:**, every mock is drawn in each, and the pages are checked at those sizes. Change that line, or ask for another
view in your feedback, to change them.

A mock is also finished design code. The planner model designs once, and the chunker carries each mock's markup and
styles over exactly, so you can plan with a strong model and switch to a cheaper chunker for the code. In the desktop
app, each page is measured against its mock, and differences in fonts, sizes, colours, spacing or corners go back to
the chunker. Only what the chunk itself got wrong counts: anything already on the page, such as a colour you changed by
hand, is left alone. Terminal programs get mocks too: the exact characters and colours of each screen.

To show the planner a look you like, attach pictures to your request or to your feedback on the HLD, or paste links
to pages: in the desktop app LarkCode opens each link, screenshots it and measures its colours, fonts and sizes.

In the desktop app, each chunk that changes a web UI is then opened (from `checks.preview`, or a plain `index.html`),
screenshotted in each of those views and checked: contrast, tap targets, sideways scrolling on a phone, images
without alt text, errors in the console, and fonts, sizes and colours outside the design system. The planner model
looks at the screenshots against the design direction, and what it and the checks find goes back to the chunker once
before you see the chunk. The planner model must read images for the screenshot review; without one, or in the CLI,
only the checks run. A game or
native app has no page to open: there the `checks.pictures` command draws its screens to picture files, and the planner
model compares those with the mocks, in the CLI too. **Screenshot and review UI chunks** in Settings (or `larkcode config set design.review off`)
turns off the checks
and the planner's look; comparing the page with its mock stays on, since it calls no model but the chunker, to fix what
differs.

The reviews don't hold a finished chunk back for long: from the moment it passes its build and tests, the design review
and its fixes have 3 minutes, or 5 together with the logic review when that found bugs. After that you get the chunk as
it last passed its checks, and the chat lists what is still open, for you to judge.
