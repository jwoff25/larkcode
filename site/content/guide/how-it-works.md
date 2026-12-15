# How a session works

A LarkCode session moves through a few phases, and all of it is saved in a `.harness/` folder in your project.

## Spec

You describe what you want in a sentence or two. The planner asks a few clarifying questions, then writes
`.harness/spec.md`: what will be built, the design, and the project's `setup`, `build` and `test` commands. You can
edit it, ask for changes, and approve it.

## Plan

LarkCode then makes a **plan**: usually 6 to 10 chunks of roughly 30 to 70 changed lines each, in the order a
programmer would write them by hand. The plan has no code yet. For each chunk it lists everything the chunk adds or
changes: the functions, types, constants, config values, dependencies and tests, and which code uses each type or
constant, so nothing arrives before the code that needs it. Planning takes one model call, usually a minute or two.

Each chunk's code is written when you reach it, against your project as it is then, your own edits included.
LarkCode builds it (and runs the tests when it changes one) and only shows it once it passes. While you review a
chunk, the desktop app writes the next one in the background, so it is usually ready when you approve. Each check
runs in a temporary git worktree with API keys and other credentials removed from the environment, because it runs
code a model wrote.

Prefer a fully written, build-checked solution before the first chunk? Set `"chunking": "answer-key"` in
`.harness/config.json`: LarkCode then writes a hidden reference implementation (the answer key, kept under
`refs/larkcode/answer-key/`) and cuts it into chunks. It takes much longer to plan.

## Chunks

Each chunk is written into your files when it is shown, with:

- **annotations** on its lines (hover over a marked line in the app),
- a **description**: what it does, why it was done this way, and how to check it works,
- **what's next**, and
- in learn mode, a **quiz** to pass before you go on, and
- when you turn them on (`"manualTests": { "mode": "optional" }` or `"gated"` in `.harness/config.json`), **manual
  tests**: things to try by hand to see the chunk working, which you check off before you approve it.

Approving a chunk takes a checkpoint of the project (`refs/larkcode/checkpoints/`). **Back** takes the chunk out
again. **Reject** asks for a different approach, which never repeats one you turned down.

## Your edits

You can change anything. When you approve a chunk you have edited, LarkCode reviews your changes first:

| What it sees            | What it does                                                   |
| ----------------------- | -------------------------------------------------------------- |
| Unfinished work         | Offers to complete it                                          |
| A likely bug            | Flags it with a fix you can accept or reject, never silently   |
| A style preference      | Records a convention later chunks follow                       |
| Work from a later chunk | Skips that chunk when it comes up                              |
| A change of direction   | Re-plans only the chunks that depend on it, and shows the diff |
| Something unclear       | Asks you                                                       |

## Modes

| Mode   | Explanations | Quizzes  | Chunk size     |
| ------ | ------------ | -------- | -------------- |
| learn  | full         | gated    | 30 to 50 lines |
| pro    | brief        | off      | 50 to 70 lines |
| custom | full         | optional | 30 to 70 lines |

Change any of these in `.harness/config.json` (see [Configuration](./configuration)).
