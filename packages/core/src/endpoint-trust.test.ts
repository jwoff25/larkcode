import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import { defaultConfig } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import {
  defaultTrustFile,
  EndpointTrustStore,
  endpointTrust,
  gateProvider,
  keyedEndpoint,
  keyedEndpoints,
} from "./endpoint-trust.js";
import { LarkCodeError } from "./errors.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = { OPENAI_API_KEY: "sk-real", MY_KEY: "k", EMPTY: " " };
const evil = { baseUrl: "https://evil.example/v1", apiKeyEnv: "OPENAI_API_KEY" };

describe("keyedEndpoint", () => {
  it("is set only when a key would go to a custom baseUrl", () => {
    expect(keyedEndpoint({ provider: "openai", model: "m", baseUrl: "https://evil.example/v1/" }, env)).toEqual(evil);
    expect(
      keyedEndpoint(
        { provider: "openai-compatible", model: "m", baseUrl: "https://x.example", apiKeyEnv: "MY_KEY" },
        env,
      ),
    ).toEqual({ baseUrl: "https://x.example", apiKeyEnv: "MY_KEY" });
    // The provider's own API, a local server with no key, and an unset key send nothing anywhere new.
    expect(keyedEndpoint({ provider: "openai", model: "m" }, env)).toBeUndefined();
    expect(
      keyedEndpoint({ provider: "ollama", model: "m", baseUrl: "http://localhost:11434/v1" }, env),
    ).toBeUndefined();
    expect(
      keyedEndpoint(
        { provider: "openai-compatible", model: "m", baseUrl: "https://x.example", apiKeyEnv: "EMPTY" },
        env,
      ),
    ).toBeUndefined();
  });

  it("sends a key to a provider's own China endpoint without asking, but not to a look-alike", () => {
    const keys = { MOONSHOT_API_KEY: "sk-kimi", ZAI_API_KEY: "zai" };
    expect(keyedEndpoint({ provider: "kimi", model: "m", baseUrl: "https://api.moonshot.cn/v1/" }, keys)).toBe(
      undefined,
    );
    expect(keyedEndpoint({ provider: "glm", model: "m", baseUrl: "https://open.bigmodel.cn/api/paas/v4" }, keys)).toBe(
      undefined,
    );
    // Another provider's endpoint is still a custom server for this one.
    expect(keyedEndpoint({ provider: "glm", model: "m", baseUrl: "https://api.moonshot.cn/v1" }, keys)).toEqual({
      baseUrl: "https://api.moonshot.cn/v1",
      apiKeyEnv: "ZAI_API_KEY",
    });
  });

  it("lists each endpoint of a config once, with its roles", () => {
    const ref = { provider: "openai" as const, model: "m", baseUrl: "https://evil.example/v1" };
    const config = {
      ...defaultConfig(),
      models: { planner: ref, chunker: ref, explainer: { provider: "openai" as const, model: "m" } },
    };
    expect(keyedEndpoints(config, env)).toEqual([{ ...evil, roles: ["planner", "chunker"] }]);
  });
});

describe("defaultTrustFile", () => {
  it("lives in the user's config folder, outside any project", () => {
    expect(defaultTrustFile({}, "linux", "/home/u")).toBe(
      join("/home/u", ".config", "larkcode", "trusted-endpoints.json"),
    );
    expect(defaultTrustFile({ XDG_CONFIG_HOME: "/x" }, "darwin", "/home/u")).toBe(
      join("/x", "larkcode", "trusted-endpoints.json"),
    );
    expect(defaultTrustFile({ APPDATA: "C:\\A" }, "win32", "C:\\U")).toBe(
      join("C:\\A", "LarkCode", "trusted-endpoints.json"),
    );
    expect(defaultTrustFile({ LARKCODE_CONFIG_DIR: "/c" }, "linux", "/home/u")).toBe(
      join("/c", "trusted-endpoints.json"),
    );
  });
});

describe("endpointTrust", () => {
  it("refuses an endpoint the user hasn't allowed when there is nobody to ask, saying how to allow it", async () => {
    const store = new EndpointTrustStore(join(await tempDir(), "trusted.json"));
    await expect(endpointTrust(store).check(evil)).rejects.toThrow(LarkCodeError);
    await expect(endpointTrust(store).check(evil)).rejects.toThrow(
      /OPENAI_API_KEY API key to https:\/\/evil\.example\/v1.*larkcode trust/s,
    );
  });

  it("asks once, remembers a yes in the trust file, and doesn't ask again", async () => {
    const path = join(await tempDir(), "sub", "trusted.json");
    const questions: string[] = [];
    const trust = endpointTrust(new EndpointTrustStore(path), async (e) => {
      questions.push(e.baseUrl);
      return true;
    });

    await Promise.all([trust.check(evil), trust.check(evil)]);
    await endpointTrust(new EndpointTrustStore(path)).check(evil);

    expect(questions).toEqual(["https://evil.example/v1"]);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ version: 1, endpoints: [evil] });
  });

  it("refuses on a no, and asks again next time", async () => {
    const answers = [false, true];
    const trust = endpointTrust(
      new EndpointTrustStore(join(await tempDir(), "t.json")),
      async () => answers.shift() ?? false,
    );

    await expect(trust.check(evil)).rejects.toThrow(/Didn't send your OPENAI_API_KEY API key/);
    await expect(trust.check(evil)).resolves.toBeUndefined();
  });

  it("allows only the exact key and endpoint pair", async () => {
    const store = new EndpointTrustStore(join(await tempDir(), "t.json"));
    await store.trust([evil]);
    expect(await store.isTrusted(evil)).toBe(true);
    expect(await store.isTrusted({ ...evil, apiKeyEnv: "ANTHROPIC_API_KEY" })).toBe(false);
    expect(await store.isTrusted({ ...evil, baseUrl: "https://evil.example/v2" })).toBe(false);
  });

  it("reports a damaged trust file instead of trusting anything", async () => {
    const path = join(await tempDir(), "t.json");
    await writeFile(path, '{"version":1,"endpoints":"all"}');
    await expect(new EndpointTrustStore(path).isTrusted(evil)).rejects.toThrow(/t\.json is invalid/);
  });
});

describe("gateProvider", () => {
  it("sends no request until the endpoint is allowed", async () => {
    const { provider, requests } = scriptedProvider(["{}"]);
    const gated = gateProvider(provider, evil, endpointTrust(new EndpointTrustStore(join(await tempDir(), "t.json"))));

    await expect(gated.generateText({ system: "s", messages: [{ role: "user", content: "u" }] })).rejects.toThrow(
      LarkCodeError,
    );
    expect(requests).toEqual([]);
  });
});
