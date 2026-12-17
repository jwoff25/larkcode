# LarkCode's built-in skills

Agent Skills that LarkCode ships with. The models see them like the user's own skills, with the lowest priority: a
project or user skill with the same name replaces one, and `skills.builtin` in `.harness/config.json` (Settings, or
`larkcode config set skills.builtin off`) turns them all off.

They are plain Markdown: no scripts, and nothing that needs network access. Each is adapted from a public library,
under that library's license (in its folder):

| Skill                     | Source                                                                                                | License                               | Changes                                                                                                                                                                                                                                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test-driven-development` | [obra/superpowers](https://github.com/obra/superpowers) `skills/test-driven-development` at `522986d` | MIT, Copyright (c) 2025 Jesse Vincent | Added "In LarkCode" (chunks arrive green, so each chunk carries its test and its code, test first); folded in `writing-good-tests.md`; removed the steps an agent runs itself (running tests, deleting code, cross-references to other superpowers skills); shortened the rationalizations. |
| `systematic-debugging`    | [obra/superpowers](https://github.com/obra/superpowers) `skills/systematic-debugging` at `522986d`    | MIT, Copyright (c) 2025 Jesse Vincent | Added "In LarkCode"; folded in condensed `root-cause-tracing.md` and `defense-in-depth.md`; left out `find-polluter.sh`, `condition-based-waiting.md` and its TypeScript example; removed shell examples and the agent's own workflow steps.                                                |
| `frontend-design`         | [anthropics/skills](https://github.com/anthropics/skills) `skills/frontend-design` at `c82f95b`       | Apache-2.0                            | Added "In LarkCode" (the design plan goes in the HLD); removed the advice to take screenshots and keep notes between sessions; the client's preferences come from the project's instructions rather than memory.                                                                            |

After changing a file here, run `node scripts/generate-builtin-skills.mjs` in `packages/core`: the desktop app
bundles core, so the skills are compiled into `src/builtin-skills.generated.ts`. A test fails while the two differ.
