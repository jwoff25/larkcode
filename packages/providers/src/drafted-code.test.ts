import { describe, expect, it } from "vitest";
import { DraftedCode } from "./drafted-code.js";

function linesOfCode(thoughts: string): number {
  const draft = new DraftedCode();
  let count = 0;
  // In pieces, as a stream brings them.
  for (const piece of `${thoughts}\n`.match(/[\s\S]{1,7}/g) ?? []) count = draft.push(piece);
  return count;
}

describe("DraftedCode", () => {
  it.each([
    [
      "Go",
      `func freeGaps(bookings []Booking, from, to time.Time) []Gap {
    byRoom := map[string][]Booking{}
    for _, b := range bookings {
        byRoom[b.Room] = append(byRoom[b.Room], b)
    }
    return gaps
}`,
      6,
    ],
    [
      "Python",
      `def next_dates(rule, start):
    day = start
    while day <= rule.until:
        yield day
        day += timedelta(days=rule.interval)`,
      3,
    ],
    ["Rust", "    let mut state = State::new();\n    match event {\n        Event::Quit => break,\n    }", 4],
    ["HTML", '  <form action="/save">\n    <label>Name</label>\n  </form>', 3],
    ["fenced", "```sql\nSELECT id\nFROM notes\n\nWHERE id = 1\n```\nThat reads one note.", 3],
  ])("counts code in %s", (_, thoughts, least) => {
    expect(linesOfCode(thoughts)).toBeGreaterThanOrEqual(least);
  });

  it("doesn't count what a model works out in prose and lists", () => {
    const thoughts = `Let me understand the problem.

Current code splits on "\\n", splits on ",", then strips quotes. Problems:

1. Quoted fields with line breaks split into two contacts. Need a proper parser (RFC 4180).
2. Commas inside quoted fields cut fields.
- BOM: the first header becomes \`\\uFEFFname\`, so a lookup by "name" fails.
- header from the first line; rows from the rest;
  - \`row[i] ?? ""\`: missing columns are empty.
  - \`importContacts("")\` returns [].

Is \`min = 0\` allowed? Yes: a gap has a length, so end - start >= min holds.
Edge: source = ",": two empty fields.
What about \`--min\` without a value (exit code 2)?`;
    expect(linesOfCode(thoughts)).toBe(0);
  });
});
