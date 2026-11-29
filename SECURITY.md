# Security policy

## Reporting a vulnerability

Please don't open a public issue. Report it privately through GitHub's **Report a vulnerability** button on the
repository's Security tab (private vulnerability reporting). Include what you found, how to reproduce it, and what an
attacker could do with it. We aim to reply within a week and will keep you updated until it is fixed.

## Supported versions

Only the latest release gets security fixes. The desktop app updates itself; CLI users should update to the latest
version.

## What LarkCode protects

- API keys: read from the environment or the desktop app's keychain-encrypted store; never written to `.harness/`,
  logs or fixtures, never sent to the app's renderer, and removed from the environment of check commands.
- Your working tree: model output is validated (paths inside the project, line budget) before it is written, and
  build and test checks run in a temporary git worktree.
- The desktop app: sandboxed renderers without Node.js, a strict content security policy, no navigation or new windows,
  all permission requests denied, IPC accepted only from the app's own page.
- Updates: downloaded from GitHub Releases and checked against the release's SHA-512 checksums and, on macOS and
  Windows, the code signature.

Code that LarkCode writes into your project is code a model wrote: read it before you run it, as you would any code.
