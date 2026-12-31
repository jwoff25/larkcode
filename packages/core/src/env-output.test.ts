import { describe, expect, it } from "vitest";
import { hideValuesIn } from "./env-output.js";

const hide = (output: string, text: string, shown: Record<string, string> = {}) =>
  hideValuesIn(output, [{ text, shown }]);

describe("hideValuesIn", () => {
  it("hides every setting as it stands in the file, and a secret anywhere", () => {
    const text = 'API_KEY="sk-12345678"\nPORT=3000\nDATABASE_URL=postgres://u:pw@db/x\n';
    expect(hide(text, text)).toBe("API_KEY=<hidden>\nPORT=<hidden>\nDATABASE_URL=<hidden>\n");
    expect(hide('.env:1:API_KEY="sk-12345678"', text)).toBe(".env:1:API_KEY=<hidden>");
    expect(hide("using sk-12345678 on postgres://u:pw@db/x", text)).toBe("using <hidden> on <hidden>");
  });

  it("leaves ordinary output alone", () => {
    const text = "PORT=3000\nAUTH_URL=http://localhost:3000\nAUTH_MODE=development\nDEBUG=true\nEMPTY=\n";
    const output = "true: listening on http://localhost:3000 in development\n";
    expect(hide(output, text)).toBe(output);
  });

  it("keeps the values LarkCode wrote, and hides a longer value whole", () => {
    expect(hide("ROUNDS_KEY=default-1", "ROUNDS_KEY=default-1", { ROUNDS_KEY: "default-1" })).toBe(
      "ROUNDS_KEY=default-1",
    );
    expect(hide("abcdefgh1-long", "A_KEY=abcdefgh1\nB_KEY=abcdefgh1-long # note")).toBe("<hidden>");
  });

  it("hides each line of a value that spans lines", () => {
    const text = 'PRIVATE_KEY="-----BEGIN KEY-----\nMIIabc123456\n-----END KEY-----"\n';
    expect(hide("x MIIabc123456 y", text)).toBe("x <hidden> y");
  });
});
