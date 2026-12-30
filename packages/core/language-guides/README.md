# LarkCode's language guides

One short guide per language: the commands that install, build and test a project, what tends to break its setup, the
mistakes to look out for, and how tests and doc comments are written. The models that design, write and review code get
only the guides of the languages at hand: a chunk's files decide for the chunk, and the plan, the tech stack, the request
or the project's files decide for everything else (see `src/language-guides.ts`). At most four go with one request.

Writing one:

- Only what models get wrong or can't know. Leave out what any of them does right without being told.
- For any project in the language, never for one app or framework demo.
- Commands have to work as one program with its arguments, without a shell, and end by themselves. Try them.
- Name versions only where the behaviour changed with one.
- Keep it under 3,000 characters (a test checks): every request in that language pays for it.

After changing a guide, run `node scripts/generate-language-guides.mjs` in `packages/core`; a test fails while the two
differ. A new language also needs an entry in `src/language-guides.ts`: the type checker asks for it.
