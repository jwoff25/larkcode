# Security policy

## Reporting a vulnerability

Please don't open a public issue. Report it privately through GitHub's **Report a vulnerability** button on the
repository's Security tab (private vulnerability reporting). Include what you found, how to reproduce it, and what an
attacker could do with it. We aim to reply within a week and will keep you updated until it is fixed.

## Supported versions

Only the latest release gets security fixes. The desktop app updates itself; CLI users should update to the latest
version.

## What LarkCode protects

- API keys: read from the environment, the desktop app's keychain-encrypted store, or `keys.json` in the user's config
  folder (saved with `larkcode keys set`: plain text readable only by the user, like `~/.npmrc`; only credential-like
  names); never written to the state folder, logs or fixtures, never sent to the app's renderer, and removed from the
  environment of check commands.
- Your ChatGPT sign-in: kept in `chatgpt.json` in your config folder (plain text readable only by the user, as for
  `keys.json`, so the app and the CLI can share it), sent only to OpenAI, and never written to the state folder, logs or
  the app's renderer. A project can't point it at another server.
- Your working tree: model output is validated (paths inside the project, line budget) before it is written, and
  build and test checks run in a temporary git worktree.
- The desktop app: sandboxed renderers without Node.js, a strict content security policy, no navigation or new windows,
  all permission requests denied, IPC accepted only from the app's own page.
- Updates: downloaded from GitHub Releases over HTTPS and checked against the release's SHA-512 checksums and, in
  signed macOS and Windows builds, against the code signature of the installed app's publisher. The release workflow
  hands signing secrets only to the step that signs.
- Opening a project: a project's saved `config.json` can point a model at another server with `baseUrl`. Before an
  API key goes to a server that isn't the provider's own, LarkCode asks you (in the CLI, or with a dialog in the app)
  and remembers a yes in `trusted-endpoints.json` in your own config folder, outside every project. Without a terminal
  to ask on, it refuses. `larkcode trust` allows a project's endpoints ahead of time.

Code that LarkCode writes into your project is code a model wrote: read it before you run it, as you would any code.
