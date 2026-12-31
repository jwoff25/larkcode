import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AnnotatedCode, type CodeRow } from "./annotated-code.js";
import type { CodeToken } from "./highlight.js";
import { TokenText } from "./token-text.js";

vi.mock(import("./token-text.js"), async (importOriginal) => {
  const original = await importOriginal();
  return { TokenText: vi.fn(original.TokenText) };
});

// With the whole file's tokens on every line, React's development build froze the window for 10 s on a 1,600-line file.
it("gives each line its own tokens only", () => {
  const rows: CodeRow[] = [
    { key: "d0", kind: "removed", text: "old", oldLine: 1 },
    { key: "d1", kind: "added", text: "new", newLine: 1 },
    { key: "d2", kind: "hunk", text: "@@" },
  ];
  const oldTokens: CodeToken[] = [{ content: "old", color: "#111111" }];
  const newTokens: CodeToken[] = [{ content: "new", color: "#222222" }];

  render(
    <AnnotatedCode
      file="a.css"
      rows={rows}
      annotations={[]}
      tokens={[newTokens, [{ content: "another line" }]]}
      removedTokens={new Map([[1, oldTokens]])}
    />,
  );

  expect(vi.mocked(TokenText).mock.calls.map(([props]) => props)).toEqual([
    { text: "old", tokens: oldTokens },
    { text: "new", tokens: newTokens },
    { text: "@@", tokens: undefined },
  ]);
});
