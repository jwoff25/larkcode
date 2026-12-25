import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FakeChatGptOptions, fakeChatGpt } from "@larkcode/providers/testing";
import { afterEach, describe, expect, it } from "vitest";
import { ChatGptAccount } from "./chatgpt-account.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })));
});

async function setup(options: FakeChatGptOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-chatgpt-"));
  dirs.push(dir);
  const file = join(dir, "chatgpt.json");
  const server = fakeChatGpt(options);
  const clock = { now: new Date() };
  /** Another LarkCode process using the same file. */
  const open = () => new ChatGptAccount(file, { fetch: server.fetch, now: () => clock.now });
  const passMinutes = (minutes: number) => {
    clock.now = new Date(clock.now.getTime() + minutes * 60_000);
  };
  const tokenRequests = () => server.requests.filter((r) => r.url.endsWith("/oauth/token")).map((r) => r.body);
  return { ...server, account: open(), open, file, passMinutes, tokenRequests };
}

describe("ChatGptAccount", () => {
  it("signs in through the browser and keeps the sign-in where only the user can read it", async () => {
    const { account, openBrowser, pages, file, tokenRequests } = await setup();
    expect(await account.status()).toEqual({ isSignedIn: false });

    expect(await account.signIn({ openBrowser })).toEqual({ isSignedIn: true, email: "jo@example.com" });

    const query = Object.fromEntries(pages[0]?.searchParams ?? []);
    expect(pages[0]?.origin).toBe("https://auth.openai.com");
    expect(query).toMatchObject({
      client_id: "dynamic_agent_client",
      agent_name_hint: "LarkCode",
      code_challenge_method: "S256",
      resource: "https://api.openai.com/v1",
    });
    expect(query.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    expect(query.ext_agent_host_id).toMatch(/^urn:uuid:/);
    expect(tokenRequests()[0]).toMatchObject({
      client_id: "client-1",
      code: "code-1",
      redirect_uri: query.redirect_uri,
    });
    expect(await account.accessToken()).toBe("access-1");
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("ignores a callback that isn't from this sign-in", async () => {
    const { account, openBrowser } = await setup();
    const status = await account.signIn({
      openBrowser: async (url) => {
        const back = new URL(new URL(url).searchParams.get("redirect_uri") ?? "");
        back.search = "?state=forged&code=stolen&client_id=client-9";
        expect((await fetch(back)).status).toBe(404);
        await openBrowser(url);
      },
    });
    expect(status.isSignedIn).toBe(true);
  });

  it.each([
    ["a forged signature", { hasWrongSignature: true }],
    ["another app's token", { claims: { aud: "client-other" } }],
    ["another issuer", { claims: { iss: "https://evil.example" } }],
    ["a replayed token", { claims: { nonce: "old" } }],
    ["an expired token", { claims: { exp: 1 } }],
  ])("refuses %s", async (_name, options: FakeChatGptOptions) => {
    const { account, openBrowser } = await setup(options);
    await expect(account.signIn({ openBrowser })).rejects.toThrow(/didn't check out/);
    expect((await account.status()).isSignedIn).toBe(false);
  });

  it("says so when the user signs in without allowing plan usage", async () => {
    const { account, openBrowser } = await setup({ scope: "openid email offline_access" });
    await expect(account.signIn({ openBrowser })).rejects.toThrow(/wasn't allowed to use your ChatGPT plan/);
    expect((await account.status()).isSignedIn).toBe(false);
  });

  it("signs in again as the same registration when ChatGPT refuses the first code", async () => {
    const { account, openBrowser, pages, tabs, tokenRequests } = await setup({ refusedCodes: 1 });

    expect(await account.signIn({ openBrowser })).toEqual({ isSignedIn: true, email: "jo@example.com" });

    const [first, second] = pages.map((page) => Object.fromEntries(page.searchParams));
    expect(pages).toHaveLength(2);
    expect(second).toMatchObject({ client_id: "client-1", ext_agent_host_id: first?.ext_agent_host_id });
    expect(second).not.toHaveProperty("agent_name_hint");
    for (const name of ["state", "nonce", "code_challenge"]) expect(second?.[name]).not.toBe(first?.[name]);
    expect(tokenRequests()).toMatchObject([{ client_id: "client-1" }, { client_id: "client-1" }]);
    await expect.poll(() => tabs).toEqual([expect.stringContaining("You're signed in.")]);
  });

  it("says what may help when ChatGPT keeps refusing the code", async () => {
    const { account, openBrowser, pages, tabs } = await setup({ refusedCodes: 2 });
    await expect(account.signIn({ openBrowser })).rejects.toThrow(/invalid_grant.*Plus and Pro plans only/);
    expect(pages).toHaveLength(2);
    expect((await account.status()).isSignedIn).toBe(false);
    await expect.poll(() => tabs).toEqual([expect.stringContaining("didn't finish")]);
  });

  it("says what may help when the user gives up on the second round", async () => {
    const { account } = await setup({ refusedCodes: 1 });
    const controller = new AbortController();
    const giveUp = async (url: string) => {
      const page = new URL(url).searchParams;
      const back = `${page.get("redirect_uri")}?code=code-1&client_id=client-1&state=${page.get("state")}`;
      await fetch(back, { redirect: "manual" });
      controller.abort();
    };
    await expect(account.signIn({ openBrowser: giveUp, signal: controller.signal })).rejects.toThrow(
      /cancelled.*Plus and Pro plans only/,
    );
  });

  it("stops waiting when the user declines or cancels", async () => {
    const { account } = await setup();
    const decline = async (url: string) => {
      const query = new URL(url).searchParams;
      await fetch(`${query.get("redirect_uri")}?error=access_denied&state=${query.get("state")}`);
    };
    await expect(account.signIn({ openBrowser: decline })).rejects.toThrow(/declined/);

    const controller = new AbortController();
    const cancel = () => controller.abort();
    await expect(account.signIn({ openBrowser: cancel, signal: controller.signal })).rejects.toThrow(/cancelled/);
  });

  it("renews once when several processes need a token at the same time, and saves the new refresh token", async () => {
    const { account, open, openBrowser, passMinutes, tokenRequests } = await setup();
    await account.signIn({ openBrowser });
    passMinutes(58);

    const tokens = await Promise.all([account, open(), open()].map((process) => process.accessToken()));

    expect(tokens).toEqual(["access-2", "access-2", "access-2"]);
    expect(tokenRequests().slice(1)).toEqual([
      expect.objectContaining({ grant_type: "refresh_token", refresh_token: "refresh-1", client_id: "client-1" }),
    ]);
    passMinutes(58);
    await account.accessToken();
    expect(tokenRequests().at(-1)).toMatchObject({ refresh_token: "refresh-2" });
  });

  it("asks to sign in again once the sign-in has ended, and offers the same account", async () => {
    const { account, openBrowser, passMinutes, pages } = await setup({ refreshError: "refresh_token_expired" });
    await account.signIn({ openBrowser });
    passMinutes(120);

    await expect(account.accessToken()).rejects.toThrow(/has ended.*larkcode chatgpt signin/);
    expect(await account.status()).toEqual({ isSignedIn: false, email: "jo@example.com" });

    await account.signIn({ openBrowser });
    expect(pages[1]?.searchParams.get("client_id")).toBe("client-1");
    expect(pages[1]?.searchParams.has("agent_name_hint")).toBe(false);
    expect(pages[1]?.searchParams.get("ext_agent_host_id")).toBe(pages[0]?.searchParams.get("ext_agent_host_id"));
  });

  it("stays signed in when a renewal fails for a passing reason", async () => {
    const { account, openBrowser, passMinutes } = await setup({ refreshError: "temporarily_unavailable" });
    await account.signIn({ openBrowser });
    passMinutes(120);
    await expect(account.accessToken()).rejects.toThrow(/temporarily_unavailable/);
    expect((await account.status()).isSignedIn).toBe(true);
  });

  it("connects a different account afresh and ends the old sign-in", async () => {
    const { account, openBrowser, pages, requests } = await setup();
    await account.signIn({ openBrowser });
    await account.signIn({ openBrowser, useNewAccount: true });
    expect(pages[1]?.searchParams.get("client_id")).toBe("dynamic_agent_client");
    expect(requests.at(-1)?.body).toMatchObject({ token: "refresh-1", client_id: "client-1" });
    expect(await account.accessToken()).toBe("access-2");
  });

  it("signs out here and at ChatGPT, and says when ChatGPT didn't confirm", async () => {
    const { account, openBrowser, requests, file } = await setup();
    await account.signIn({ openBrowser });
    expect(await account.signOut()).toEqual({ isConfirmed: true });
    expect(requests.at(-1)?.body).toEqual({
      token: "refresh-1",
      token_type_hint: "refresh_token",
      client_id: "client-1",
    });
    expect(await readFile(file, "utf8")).not.toMatch(/access-1|refresh-1/);
    await expect(account.accessToken()).rejects.toThrow(/aren't signed in/);

    const unreachable = await setup({ revokeStatus: 503 });
    await unreachable.account.signIn({ openBrowser: unreachable.openBrowser });
    expect(await unreachable.account.signOut()).toEqual({ isConfirmed: false });
    expect((await unreachable.account.status()).isSignedIn).toBe(false);
  });

  it("lists the models OpenAI shows for the plan", async () => {
    const { account, openBrowser } = await setup();
    await account.signIn({ openBrowser });
    expect(await account.models()).toEqual([{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol" }]);
  });

  it("takes over a lock a crashed process left", async () => {
    const { account, openBrowser, file } = await setup();
    await writeFile(`${file}.lock`, "");
    const longAgo = new Date(Date.now() - 5 * 60_000);
    await utimes(`${file}.lock`, longAgo, longAgo);
    expect((await account.signIn({ openBrowser })).isSignedIn).toBe(true);
  });

  it("never shows what a broken sign-in file holds", async () => {
    const { account, file } = await setup();
    await writeFile(file, '{"version":1,"secret":"refresh-xyz"}');
    const error = await account.status().catch((err: unknown) => err);
    expect(String(error)).toMatch(/isn't a valid ChatGPT sign-in file/);
    expect(String(error)).not.toContain("refresh-xyz");
  });
});
