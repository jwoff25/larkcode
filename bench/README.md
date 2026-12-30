# Benchmark tasks

Small projects with one chunk each, for measuring how well and how fast LarkCode writes different kinds of work. `pnpm
bench` writes the chunks with real models and scores the results with tests the model never sees.

- `task.json`: the design, the chunk and the project's check commands.
- `project/`: the project before the chunk.
- `hidden/`: `node --test` files that are copied into the finished project to score it.
- `solution/`: files that, over `project/`, do what the chunk asks. LarkCode's own tests check that the hidden tests pass
  with them and fail without them.

`--no-guides` writes the chunks without the language guides. Run it next to a normal run, with several `--rounds`, to see
whether a guide helps: the same model does better or worse from one time to the next.

`--explanations <results folder>` has chunks written before explained, in one answer and in several at once, and saves what
was said and how long it took.

What the models thought, said and called in each step is in the results' `thoughts` folder: read it to find out what a
slow step was spent on.

What a hidden test checks has to follow from `task.json`; a reader of the task alone must be able to pass them all.
