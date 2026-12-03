# How a session works

A LarkCode session moves through a few phases, and all of it is saved in a `.harness/` folder in your project.

## Spec

You describe what you want in a sentence or two. The planner asks a few clarifying questions, then writes
`.harness/spec.md`: what will be built, the design, and the project's `setup`, `build` and `test` commands. You can
edit it, ask for changes, and approve it.

## Answer key and plan

LarkCode then writes a complete reference implementation, the **answer key**, and checks that it builds and passes the
tests. It is kept as git commits under `refs/larkcode/answer-key/`, not as files you might read by accident.

From the answer key it makes a **plan**: 6 to 10 chunks of roughly 30 to 70 changed lines each, ordered so the project
builds after every one. Each check runs in a temporary git worktree with API keys and other credentials removed from
the environment, because it runs code a model wrote.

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
