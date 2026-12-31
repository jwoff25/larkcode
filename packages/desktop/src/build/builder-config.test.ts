import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  APP_ID,
  azureSignOptions,
  builderConfig,
  canNotarize,
  emptySigningVariables,
  homepage,
  releaseRepository,
} from "./builder-config.js";

describe("the electron-builder configuration", () => {
  it("ships node-pty, the only runtime dependency, outside the asar archive without rebuilding it", async () => {
    const config = builderConfig({});
    const pkg = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));

    expect(Object.keys(pkg.dependencies)).toEqual(["node-pty"]);
    expect(config).toMatchObject({ asarUnpack: ["**/node_modules/node-pty/**"], npmRebuild: false });
  });

  it("builds unsigned installers for all three OSes without any secrets", () => {
    const config = builderConfig({});
    expect(config).toMatchObject({ appId: APP_ID, productName: "LarkCode", files: ["out/**", "package.json"] });
    expect(config.publish).toBeNull();
    expect(config.mac).toMatchObject({ notarize: false, identity: "-", hardenedRuntime: false });
    expect(config.win).not.toHaveProperty("azureSignOptions");
    const targets = (os: "mac" | "win" | "linux") =>
      ((config[os] as { target: Array<{ target: string }> }).target ?? []).map((t) => t.target);
    expect(targets("mac")).toEqual(["dmg", "zip"]);
    expect(targets("win")).toEqual(["nsis"]);
    // A .deb needs a home page, which a local build without a release repository doesn't have.
    expect(targets("linux")).toEqual(["AppImage"]);
  });

  it("adds the .deb, with the repository as its home page, when releasing", () => {
    const config = builderConfig({ GITHUB_REPOSITORY: "someone/larkcode" });
    expect((config.linux as { target: Array<{ target: string }> }).target.map((t) => t.target)).toEqual([
      "AppImage",
      "deb",
    ]);
    expect(config.extraMetadata).toEqual({
      name: "larkcode",
      isMacSigned: false,
      homepage: "https://github.com/someone/larkcode",
    });
    expect(homepage({ LARKCODE_HOMEPAGE: "https://larkcode.example", GITHUB_REPOSITORY: "a/b" })).toBe(
      "https://larkcode.example",
    );
  });

  it("publishes draft releases to the repository the workflow runs in, or the one named", () => {
    expect(builderConfig({ GITHUB_REPOSITORY: "someone/larkcode" }).publish).toEqual([
      { provider: "github", owner: "someone", repo: "larkcode", releaseType: "draft" },
    ]);
    expect(releaseRepository({ GITHUB_REPOSITORY: "a/b", LARKCODE_RELEASE_REPOSITORY: "c/d" })).toEqual({
      owner: "c",
      repo: "d",
    });
    expect(releaseRepository({ GITHUB_REPOSITORY: "not a slug" })).toBeUndefined();
  });

  it("names installers without the version, so a link to the latest one keeps working", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder's own placeholders
    expect(builderConfig({}).artifactName).toBe("${productName}-${os}-${arch}.${ext}");
  });

  it("signs macOS builds with the certificate when there is one", () => {
    const config = builderConfig({ CSC_LINK: "base64" });
    expect(config.mac).toMatchObject({ hardenedRuntime: true });
    expect(config.mac).not.toHaveProperty("identity");
    expect(config.extraMetadata).toMatchObject({ isMacSigned: true });
    expect(builderConfig({ CSC_LINK: "" }).mac).toMatchObject({ identity: "-" });
  });

  it("finds the signing variables a missing secret leaves empty, which would break an unsigned build", () => {
    expect(emptySigningVariables({ CSC_LINK: "", CSC_KEY_PASSWORD: "" })).toEqual(["CSC_LINK", "CSC_KEY_PASSWORD"]);
    expect(emptySigningVariables({ CSC_LINK: "base64", CSC_KEY_PASSWORD: "pw" })).toEqual([]);
  });

  it("notarizes only with a complete set of Apple credentials", () => {
    expect(canNotarize({ APPLE_API_KEY: "k.p8", APPLE_API_KEY_ID: "id", APPLE_API_ISSUER: "iss" })).toBe(true);
    expect(canNotarize({ APPLE_ID: "me@example.com", APPLE_APP_SPECIFIC_PASSWORD: "pw", APPLE_TEAM_ID: "T" })).toBe(
      true,
    );
    expect(canNotarize({ APPLE_ID: "me@example.com" })).toBe(false);
  });

  it("signs Windows builds with Azure Trusted Signing when the account is configured", () => {
    const env = {
      AZURE_TRUSTED_SIGNING_ENDPOINT: "https://eus.codesigning.azure.net",
      AZURE_TRUSTED_SIGNING_ACCOUNT: "larkcode",
      AZURE_TRUSTED_SIGNING_PROFILE: "public",
      AZURE_TRUSTED_SIGNING_PUBLISHER: "LarkCode contributors",
    };
    expect(builderConfig(env).win).toMatchObject({
      azureSignOptions: {
        publisherName: "LarkCode contributors",
        endpoint: "https://eus.codesigning.azure.net",
        codeSigningAccountName: "larkcode",
        certificateProfileName: "public",
      },
    });
    expect(azureSignOptions({ ...env, AZURE_TRUSTED_SIGNING_PROFILE: undefined })).toBeUndefined();
  });
});
