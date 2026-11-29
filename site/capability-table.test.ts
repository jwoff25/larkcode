import { readFile } from "node:fs/promises";
import { DEFAULT_API_KEY_ENV, DEFAULT_MAX_CONTEXT, OLLAMA_DEFAULT_BASE_URL } from "@stepwise/providers";
import { ProviderKindSchema } from "@stepwise/schema";
import { describe, expect, it } from "vitest";

/** The provider capability table in the docs, as rows of cells keyed by the provider. */
async function capabilityRows(): Promise<Map<string, string[]>> {
  const text = await readFile(new URL("./content/guide/models.md", import.meta.url), "utf8");
  const section = text.split("## Provider capabilities")[1]?.split("\n## ")[0] ?? "";
  const rows = section
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
  return new Map(rows.map((cells) => [cells[0]?.replaceAll("`", "") ?? "", cells.slice(1)]));
}

describe("the provider capability table", () => {
  it("lists every provider with its key variable and default context", async () => {
    const rows = await capabilityRows();
    expect([...rows.keys()]).toEqual(ProviderKindSchema.options);
    for (const provider of ProviderKindSchema.options) {
      const [keyVariable, context] = rows.get(provider) ?? [];
      const expectedKey = DEFAULT_API_KEY_ENV[provider];
      expect(keyVariable, provider).toBe(expectedKey === undefined ? "none" : `\`${expectedKey}\``);
      expect(context, provider).toBe(DEFAULT_MAX_CONTEXT[provider].toLocaleString("en-US"));
    }
    expect(rows.get("ollama")?.[3]).toContain(OLLAMA_DEFAULT_BASE_URL);
  });
});
