# Releasing LarkCode

How a version gets from `main` to installers people can download. Nothing here runs by itself: the release workflow
starts only when a `v*` tag is pushed.

## One-time setup

These need decisions and accounts, so they are done by a maintainer, once.

1. **The GitHub repository.** Create it and push only `main` (no local experiment branches or refs). The release
   workflow reads the repository from `GITHUB_REPOSITORY`, so nothing in the code names it.
2. **Package names.** The npm packages are `@larkcode/schema`, `@larkcode/providers`, `@larkcode/core` and
   `@larkcode/cli` (with the `larkcode` command). Check the `@larkcode` scope is available on npm, or rename them
   (PLAN.md, open questions) before the first publish: published names can't be taken back.
3. **The app id.** `dev.larkcode.desktop` (`packages/desktop/src/build/builder-config.ts`). Change it now if you want
   another; after the first release it must stay the same, or installed copies won't update.
4. **macOS signing and notarization.** An Apple Developer account (personal or an organisation: PLAN.md, open
   questions). Repository secrets:
   - `MAC_CERTIFICATE_P12_BASE64` and `MAC_CERTIFICATE_PASSWORD`: a "Developer ID Application" certificate exported as
     .p12, base64-encoded.
   - `APPLE_API_KEY_BASE64`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`: an App Store Connect API key (.p8, base64) for
     notarization. Or, instead of the API key, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` (made at account.apple.com,
     Sign-In and Security, App-Specific Passwords) and `APPLE_TEAM_ID` (the 10-character team id in the certificate's
     name).
     To export the certificate: in Keychain Access, under My Certificates, right-click "Developer ID Application: …"
     (it must show its private key), Export as .p12 with a password, then `base64 -i cert.p12 | pbcopy` and paste it
     as the secret.
     Without them the macOS build is unsigned: it installs only after the user allows it in System Settings, and it can't
     auto-update.
5. **Windows signing.** Azure Trusted Signing (or SignPath, free for open source, which needs a different setup).
   Repository secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, and repository variables
   `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT`, `AZURE_TRUSTED_SIGNING_PROFILE`,
   `AZURE_TRUSTED_SIGNING_PUBLISHER`. Without them Windows shows a SmartScreen warning.
6. **Sign before the first public release.** An installed app only checks an update's code signature when the build
   it was installed from was signed: an unsigned Windows build accepts any update the release feed points to, and an
   unsigned macOS build can't update at all. Set up steps 4 and 5 before publishing a release people will install.
7. **Contacts.** Turn on private vulnerability reporting (Settings → Security) for `SECURITY.md`, and add a contact
   for code of conduct reports.

## Each release

1. Make sure `main` is green in CI and the manual test plan (`docs/MANUAL_TEST_PLAN.md`) has been run on macOS,
   Windows and Linux, including installing and updating from the previous release.
2. Set the version everywhere: the `version` in each `packages/*/package.json`, `site/package.json` and
   `packages/plugin-claude-code/.claude-plugin/plugin.json`. Move the `CHANGELOG.md` entry from "unreleased" to
   today's date.
3. Commit, tag and push: `git tag v0.1.0 && git push origin main v0.1.0`. (The workflow can also be started by hand
   from the Actions tab, but only on a `v*` tag: it does nothing on a branch.)
4. The **Release** workflow builds, signs and notarizes the installers on each OS and uploads them, with the update
   feeds (`latest.yml`, `latest-mac.yml`, `latest-linux.yml`), to a **draft** release for the tag.
5. Download the installers from the draft and smoke-test them. Then publish the release: installed apps see the update
   only once the release is published.
6. Publish the CLI packages to npm, in dependency order, from a clean checkout of the tag:

   ```bash
   pnpm install --frozen-lockfile && pnpm build
   for pkg in schema providers core cli; do pnpm --filter "@larkcode/$pkg" publish --access public; done
   ```

   `pnpm publish` replaces `workspace:*` with the real version numbers.
7. The Claude Code plugin is installed from the repository's marketplace (`.claude-plugin/marketplace.json`), so
   pushing the tag is enough.

## Building installers locally

`pnpm dist` builds an unsigned installer for the OS you are on into `packages/desktop/release/` (on Linux, the
AppImage; set `LARKCODE_RELEASE_REPOSITORY=owner/repo` to also get the .deb and an update feed). A local build without
a release repository doesn't update itself, and says so under Check for Updates….

## Workflow security

The workflows are checked by `packages/desktop/src/build/workflows.test.ts`; keep them passing when you edit them.

- Every action is pinned to a full commit SHA, with the tag in a comment. To update one, look up the new tag's commit
  (`git ls-remote --tags https://github.com/actions/checkout`) and replace both.
- Checkout never keeps the token (`persist-credentials: false`), so dependency scripts and tests can't use it.
- CI gets a read-only token, and only the release workflow can write releases.
- Signing secrets and the upload token are passed only to the step that signs and uploads, on the OS that needs them,
  never to install, lint, build or test steps. A step's `if` can't read secrets or the step's own `env`, so a flag is
  set at the job level instead (`HAS_APPLE_API_KEY`).
