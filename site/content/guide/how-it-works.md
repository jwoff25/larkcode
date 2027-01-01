# How a session works

A LarkCode session moves through a few phases, and all of it is saved in a folder LarkCode keeps for the project,
outside it.

## High Level Design (HLD)

You describe what you want in a sentence or two. The planner asks a few clarifying questions, then writes the
**High Level Design** in `spec.md`: a description and background, a suggested tech stack, user and
functional requirements, an architecture diagram, risks, and the project's `setup`, `build` and `test` commands. It
names no code or files, so you can judge it without knowing how it will be built. You can edit it, ask for changes,
and approve it.

## Low Level Design (LLD)

As soon as you approve the HLD, the desktop app writes the **Low Level Design** in `lld.md` (on the command line, run
`larkcode lld`): the file structure, the architecture again in
more detail, a UML diagram for each user flow, the data schemas, and how each part works. It may show a few lines of
an important function or some pseudocode, but never whole functions. With it comes the plan of chunks: as many as the work needs, one for a small change, of roughly 100 to 200 changed lines each, in the order a
programmer would write them by hand. The plan has no code yet. For each chunk it lists everything the chunk adds or
changes: the functions, types, constants, config values, dependencies and tests, and which code uses each type or
constant, so nothing arrives before the code that needs it. The LLD and the chunks take one model call, usually a
minute or two, and you approve them together.

In a project that already has code, both documents cover only what the work adds or changes. The stack you already have
gets one sentence, and the diagrams, mocks and file structure show only the new and changed parts and what they connect to.

Each chunk's code is written when you reach it from the LLD, against your project as it is then, your own edits included.
LarkCode builds it (and runs all the project's tests, once it has any) and only shows it once it passes. While you review a
chunk, the desktop app writes the next one in the background, so it is usually ready when you approve. Each check
runs in a temporary git worktree with API keys and other credentials removed from the environment, because it runs
code a model wrote.

Prefer a fully written, build-checked solution before the first chunk? Set `"chunking": "answer-key"` in
`config.json`: LarkCode then writes a hidden reference implementation (the answer key, kept under
`refs/larkcode/answer-key/`) and cuts it into chunks. It takes much longer to plan.

## Chunks

Each chunk is written into your files when it is shown, with:

- a plain-language **summary of each file** it changes, with what is different from last time in red,
- **annotations** on its lines (hover over a marked line in the app),
- a **description**: what it does, why it was done this way, and how to check it works,
- **what's next**, and
- in learn mode, a **quiz** to pass before you go on, and
- when you turn them on (`"manualTests": { "mode": "optional" }` or `"gated"` in `config.json`), **manual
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

| Mode   | Explanations | Quizzes  | Chunk size       |
| ------ | ------------ | -------- | ---------------- |
| learn  | full         | gated    | 100 to 200 lines |
| pro    | brief        | off      | 150 to 200 lines |
| custom | full         | optional | 100 to 200 lines |

Change any of these in `config.json` (see [Configuration](./configuration)).
