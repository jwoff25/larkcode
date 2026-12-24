# Security

- **The model never writes to your project directly.** LarkCode checks every chunk first: its files must be inside the
  project and its size within the chunk budget.
- **Code a model wrote runs only where you ask.** Build and test checks run in a temporary git worktree, never in your
  working tree, with credential-like environment variables (API keys, tokens, passwords) removed.
- **API keys stay on your machine.** They come from environment variables or the desktop app's keychain-encrypted
  store, and are never written to the state folder, logs or test fixtures.
- **The desktop app is locked down.** Every page is sandboxed with no Node.js access and a strict content security
  policy; it can't navigate away from the app or open other windows, and it refuses all permission requests.
- **Updates are verified.** Installed apps update from the project's GitHub Releases; electron-updater checks each
  download against the release's SHA-512 checksums, and on macOS and Windows against the app's code signature.

## Reporting a vulnerability

Please report security problems privately, as described in the repository's `SECURITY.md`, rather than in a public
issue.
