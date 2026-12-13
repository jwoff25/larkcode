# Configuration

`.harness/config.json` holds the project's settings. It is safe to commit: it never contains API keys. Every field but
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
  "budget": { "targetMin": 30, "targetMax": 50, "boilerplateMax": 150 },
  // One entry per role: planner, chunker, explainer, reconciler and quizmaster.
  "models": { "planner": { "provider": "anthropic", "model": "claude-sonnet-4-5" } },
  "checks": { "setup": ["npm", "install"], "build": ["npm", "run", "build"], "test": ["npm", "test"] },
  "layout": { "preset": "learner" }
}
```

| Field                | Meaning                                                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`               | `learn`, `pro` or `custom`: the preset the other settings started from                                                                                                    |
| `depth`              | `teach` (full explanations) or `brief`                                                                                                                                    |
| `quiz.mode`          | `off`, `optional` or `gated` (must pass before the next chunk)                                                                                                            |
| `quiz.passThreshold` | The share of the quiz to get right to pass, from 0 to 1                                                                                                                   |
| `manualTests.mode`   | `off`, `optional` or `gated` (check off every manual test before approving the chunk); absent means `off`                                                                 |
| `budget`             | Changed lines per chunk: aim between `targetMin` and `targetMax`; boilerplate up to `boilerplateMax`. Guidance for the planner: a chunk that ends up bigger is kept as is |
| `models`             | The model for each role (see [Models and providers](./models))                                                                                                            |
| `checks`             | The project's `setup`, `build` and `test` commands, as argument lists; written with the spec                                                                              |
| `checks.timeoutMs`   | Time limit for each check command                                                                                                                                         |
| `layout`             | The desktop app's panels: `{ "preset": "learner" \| "pro" \| "minimal" }`, or `{ "preset": "custom", "dock": { ... } }` saved from the app                                |

The rest of `.harness/` (the spec, plan, chunks, reviews and log) is written by LarkCode. Edit `spec.md` freely before
approving it; leave the JSON files to LarkCode.
