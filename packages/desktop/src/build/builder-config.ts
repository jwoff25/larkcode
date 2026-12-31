/**
 * The electron-builder configuration (installers, signing, auto-update feed), as a pure function of the environment so
 * it can be tested. `electron-builder.config.mjs` calls it with `process.env`. Only erasable TypeScript here: Node runs
 * this file directly (type stripping), without a build step.
 *
 * Signing and notarization switch on when their secrets are in the environment (in the release workflow); without
 * them the build is unsigned, which is fine for trying it locally.
 */

type Env = Readonly<Record<string, string | undefined>>;

/** The app's identity on every OS. Don't change it after the first release: updates are matched on it. */
export const APP_ID = "dev.larkcode.desktop";
export const PRODUCT_NAME = "LarkCode";

/** The GitHub repository releases are published to and updates are read from, as `owner/repo`. */
export function releaseRepository(env: Env): { owner: string; repo: string } | undefined {
  const slug = env.LARKCODE_RELEASE_REPOSITORY ?? env.GITHUB_REPOSITORY;
  const match = slug?.match(/^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/);
  return match?.[1] && match[2] ? { owner: match[1], repo: match[2] } : undefined;
}

/** Notarization runs when Apple credentials are present: an App Store Connect API key, or an Apple ID. */
export function canNotarize(env: Env): boolean {
  const apiKey = Boolean(env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER);
  const appleId = Boolean(env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID);
  return apiKey || appleId;
}

/** Whether macOS builds are signed with the developer's certificate (`CSC_LINK`, or `CSC_NAME` in the keychain). */
export function canSignMac(env: Env): boolean {
  return Boolean(env.CSC_LINK || env.CSC_NAME);
}

/** The signing variables that are set but empty, as the release workflow leaves them when a secret isn't there. */
export function emptySigningVariables(env: Env): string[] {
  return ["CSC_LINK", "CSC_KEY_PASSWORD", "CSC_NAME"].filter((name) => env[name] === "");
}

/** Windows signing with Azure Trusted Signing, when its account is configured. */
export function azureSignOptions(env: Env): Record<string, string> | undefined {
  const endpoint = env.AZURE_TRUSTED_SIGNING_ENDPOINT;
  const account = env.AZURE_TRUSTED_SIGNING_ACCOUNT;
  const profile = env.AZURE_TRUSTED_SIGNING_PROFILE;
  const publisher = env.AZURE_TRUSTED_SIGNING_PUBLISHER;
  if (!endpoint || !account || !profile || !publisher) return undefined;
  return {
    publisherName: publisher,
    endpoint,
    codeSigningAccountName: account,
    certificateProfileName: profile,
  };
}

/** The project's home page: `LARKCODE_HOMEPAGE`, or the release repository on GitHub. */
export function homepage(env: Env): string | undefined {
  if (env.LARKCODE_HOMEPAGE) return env.LARKCODE_HOMEPAGE;
  const repository = releaseRepository(env);
  return repository ? `https://github.com/${repository.owner}/${repository.repo}` : undefined;
}

/** The electron-builder configuration for this environment. */
export function builderConfig(env: Env): Record<string, unknown> {
  const repository = releaseRepository(env);
  const azure = azureSignOptions(env);
  const isMacSigned = canSignMac(env);
  const home = homepage(env);
  // A .deb must name a home page; without one (a local build), only the AppImage is made.
  const linuxTargets = home ? ["AppImage", "deb"] : ["AppImage"];
  return {
    appId: APP_ID,
    productName: PRODUCT_NAME,
    // The package is called @larkcode/desktop, which isn't a usable file name.
    executableName: "larkcode",
    copyright: "Copyright © LarkCode contributors",
    directories: { output: "release", buildResources: "build" },
    // electron-vite bundles every dependency into out/ except node-pty (the terminal), a native module and the only
    // entry in package.json's `dependencies`, which electron-builder copies into node_modules.
    files: ["out/**", "package.json"],
    asar: true,
    // Its binaries (and macOS spawn-helper) must be real files on disk to load or run.
    asarUnpack: ["**/node_modules/node-pty/**"],
    // node-pty ships prebuilt binaries for macOS and Windows and is compiled at install on Linux; rebuilding per arch
    // would need a cross compiler.
    npmRebuild: false,
    // A plain package name for the installed app (updater cache folder, .deb package name).
    // `isMacSigned` tells the installed app whether macOS will let it replace itself (updates.ts).
    extraMetadata: { name: "larkcode", isMacSigned, ...(home ? { homepage: home } : {}) },
    // No version in the names, so releases/latest/download/<name> is always the newest installer (docs/RELEASING.md).
    // electron-builder's own placeholders, not a template literal.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: see above
    artifactName: "${productName}-${os}-${arch}.${ext}",
    // Without a repository the build still works, but can't update itself (the app then says so).
    publish: repository
      ? [{ provider: "github", owner: repository.owner, repo: repository.repo, releaseType: "draft" }]
      : null,
    mac: {
      category: "public.app-category.developer-tools",
      // dmg to install; zip is what the updater downloads.
      target: [
        { target: "dmg", arch: ["arm64", "x64"] },
        { target: "zip", arch: ["arm64", "x64"] },
      ],
      // Without a certificate, an ad-hoc signature: macOS calls a download whose signature is broken "damaged" and
      // offers no way to open it. The hardened runtime would stop an ad-hoc signed app loading its own frameworks.
      ...(isMacSigned ? {} : { identity: "-" }),
      hardenedRuntime: isMacSigned,
      entitlements: "build/entitlements.mac.plist",
      entitlementsInherit: "build/entitlements.mac.plist",
      notarize: canNotarize(env),
    },
    dmg: { writeUpdateInfo: false },
    win: {
      target: [{ target: "nsis", arch: ["x64", "arm64"] }],
      ...(azure ? { azureSignOptions: azure } : {}),
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
    },
    linux: {
      target: linuxTargets.map((target) => ({ target, arch: ["x64", "arm64"] })),
      category: "Development",
      executableName: "larkcode",
      // Lets desktops match the running window to the installed launcher.
      desktop: { entry: { StartupWMClass: PRODUCT_NAME } },
      maintainer: "LarkCode contributors",
      synopsis: "An AI coding harness that teaches",
    },
  };
}
