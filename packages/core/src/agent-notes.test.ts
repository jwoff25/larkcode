import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_NOTES, writeAgentNotes } from "./agent-notes.js";
import { initHarness } from "./init.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const SECTION = `<!-- larkcode:start -->\n${AGENT_NOTES}<!-- larkcode:end -->\n`;
const readNotes = (root: string) => readFile(join(root, "AGENTS.md"), "utf8");

describe("writeAgentNotes", () => {
  it("creates AGENTS.md with the marked LarkCode section", async () => {
    const root = await tempDir();

    expect(await writeAgentNotes(root)).toBe("created");

    expect(await readNotes(root)).toBe(SECTION);
  });

  it("appends the section to an existing AGENTS.md after a blank line", async () => {
    const root = await tempDir();
    await writeFile(join(root, "AGENTS.md"), "# Agents\nUse tabs.\n");

    expect(await writeAgentNotes(root)).toBe("updated");

    expect(await readNotes(root)).toBe(`# Agents\nUse tabs.\n\n${SECTION}`);
  });

  it("replaces an older section in place instead of adding a second one", async () => {
    const root = await tempDir();
    await writeFile(
      join(root, "AGENTS.md"),
      "# Agents\n<!-- larkcode:start -->\nold notes\n<!-- larkcode:end -->\n## Style\nUse tabs.\n",
    );

    expect(await writeAgentNotes(root)).toBe("updated");

    expect(await readNotes(root)).toBe(`# Agents\n${SECTION}## Style\nUse tabs.\n`);
  });

  it("leaves an up-to-date file alone", async () => {
    const root = await tempDir();
    await writeAgentNotes(root);

    expect(await writeAgentNotes(root)).toBe("unchanged");

    expect(await readNotes(root)).toBe(SECTION);
  });
});

describe("initHarness with agentNotes", () => {
  it("writes AGENTS.md into the initial checkpoint", async () => {
    const root = await makeRepoWithCommit(await tempDir());

    const result = await initHarness(root, { agentNotes: true });

    expect(result.agentNotes).toBe("created");
    expect(git(root, "show", `${result.checkpoint.sha}:AGENTS.md`)).toBe(SECTION.trimEnd());
  });

  it("doesn't touch AGENTS.md unless asked", async () => {
    const root = await makeRepoWithCommit(await tempDir());

    const result = await initHarness(root);

    expect(result.agentNotes).toBeUndefined();
    await expect(readNotes(root)).rejects.toThrow(/ENOENT/);
  });
});
