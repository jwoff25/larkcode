import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "agenda-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function run(events, args) {
  const file = join(dir, "calendar.json");
  writeFileSync(file, JSON.stringify(events));
  const result = spawnSync("python3", ["agenda.py", file, ...args], { encoding: "utf8", timeout: 5_000 });
  return { status: result.status, stderr: result.stderr, stdout: result.stdout.replaceAll("\r\n", "\n") };
}
function agenda(events, from, limit = 10) {
  const { status, stdout, stderr } = run(events, ["--from", from, "--limit", String(limit)]);
  assert.equal(status, 0, stderr);
  return stdout.split("\n").filter((line) => line !== "");
}
/** The days one repeating event happens on. */
const days = (date, repeat, from = date, limit = 4) =>
  agenda([{ title: "X", date, repeat }], from, limit).map((line) => line.replace(" X", ""));

test("still prints single events", () => {
  const events = [
    { title: "B", date: "2026-03-09" },
    { title: "Past", date: "2026-03-01" },
    { title: "A", date: "2026-03-05" },
  ];
  assert.deepEqual(agenda(events, "2026-03-05"), ["2026-03-05 A", "2026-03-09 B"]);
});

test("repeats every few days", () => {
  assert.deepEqual(days("2026-02-27", { every: "day", interval: 2 }), [
    "2026-02-27",
    "2026-03-01",
    "2026-03-03",
    "2026-03-05",
  ]);
  assert.deepEqual(days("2026-02-27", { every: "day", interval: 2 }, "2026-03-02", 1), ["2026-03-03"]);
});

test("repeats weekly on its own weekday", () => {
  assert.deepEqual(days("2026-03-05", { every: "week" }, undefined, 2), ["2026-03-05", "2026-03-12"]);
});

test("repeats on several days in whatever order, without the days before its start", () => {
  const repeat = { every: "week", days: ["sun", "mon", "thu"] };
  assert.deepEqual(days("2026-03-04", repeat), ["2026-03-05", "2026-03-08", "2026-03-09", "2026-03-12"]);
});

test("counts every other week from the Monday of its first week", () => {
  const repeat = { every: "week", interval: 2, days: ["mon", "fri"] };
  assert.deepEqual(days("2026-03-05", repeat), ["2026-03-06", "2026-03-16", "2026-03-20", "2026-03-30"]);
  assert.deepEqual(days("2026-03-08", { every: "week", interval: 2, days: ["mon"] }, undefined, 2), [
    "2026-03-16",
    "2026-03-30",
  ]);
  assert.deepEqual(days("2026-03-05", repeat, "2026-03-10", 1), ["2026-03-16"]);
});

test("a month that is too short gets its last day, and the next its own again", () => {
  assert.deepEqual(days("2026-01-31", { every: "month" }), ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
  assert.deepEqual(days("2027-11-30", { every: "month", interval: 3 }), [
    "2027-11-30",
    "2028-02-29",
    "2028-05-30",
    "2028-08-30",
  ]);
});

test("a leap day comes a day early in other years", () => {
  assert.deepEqual(days("2024-02-29", { every: "year" }, "2027-01-01", 2), ["2027-02-28", "2028-02-29"]);
  assert.deepEqual(days("2024-02-29", { every: "year", interval: 4 }, "2025-01-01", 2), ["2028-02-29", "2032-02-29"]);
});

test("ends on the last day it may happen on, that day included", () => {
  assert.deepEqual(days("2026-03-01", { every: "day", until: "2026-03-03" }), [
    "2026-03-01",
    "2026-03-02",
    "2026-03-03",
  ]);
  assert.deepEqual(days("2026-03-01", { every: "day", until: "2026-02-01" }), []);
});

test("counts how often it happened from the start, not from the day asked for", () => {
  assert.deepEqual(days("2026-03-01", { every: "day", count: 5 }, "2026-03-04"), ["2026-03-04", "2026-03-05"]);
  assert.deepEqual(days("2026-03-05", { every: "week", days: ["mon", "fri"], count: 3 }), [
    "2026-03-06",
    "2026-03-09",
    "2026-03-13",
  ]);
});

test("skips exceptions, which still count", () => {
  const repeat = { every: "day", count: 4, except: ["2026-03-02", "2030-01-01"] };
  assert.deepEqual(days("2026-03-01", repeat), ["2026-03-01", "2026-03-03", "2026-03-04"]);
});

test("puts all events in order, and those of one day in the order of the file", () => {
  const events = [
    { title: "Late", date: "2026-03-03" },
    { title: "Daily", date: "2026-03-01", repeat: { every: "day" } },
    { title: "Early", date: "2026-03-02" },
  ];
  assert.deepEqual(agenda(events, "2026-03-02", 4), [
    "2026-03-02 Daily",
    "2026-03-02 Early",
    "2026-03-03 Late",
    "2026-03-03 Daily",
  ]);
});

test("is fast for old events that never end", () => {
  const events = Array.from({ length: 200 }, (_, i) => ({
    title: `E${i}`,
    date: "1976-01-01",
    repeat: { every: "day" },
  }));
  const at = performance.now();
  assert.equal(agenda(events, "2026-03-01", 300).length, 300);
  assert.ok(performance.now() - at < 2_500);
});

test("comes to an end at the end of the calendar", () => {
  assert.deepEqual(days("9999-12-30", { every: "day" }), ["9999-12-30", "9999-12-31"]);
  assert.deepEqual(days("9999-11-30", { every: "month" }), ["9999-11-30", "9999-12-30"]);
});

for (const [name, event] of Object.entries({
  "an unknown every": { repeat: { every: "hour" } },
  "no every": { repeat: {} },
  "an interval of 0": { repeat: { every: "day", interval: 0 } },
  "half an interval": { repeat: { every: "day", interval: 1.5 } },
  "an interval that is true": { repeat: { every: "day", interval: true } },
  "a count of 0": { repeat: { every: "day", count: 0 } },
  "both until and count": { repeat: { every: "day", until: "2026-04-01", count: 2 } },
  "days without a week": { repeat: { every: "month", days: ["mon"] } },
  "no days": { repeat: { every: "week", days: [] } },
  "an unknown day": { repeat: { every: "week", days: ["mon", "monday"] } },
  "an unknown key": { repeat: { every: "day", times: 3 } },
  "an until that isn't a date": { repeat: { every: "day", until: "2026-02-30" } },
  "an exception that isn't a date": { repeat: { every: "day", except: ["soon"] } },
  "a date that isn't one": { date: "2026-02-30" },
})) {
  test(`reports ${name}`, () => {
    const good = { title: "Fine", date: "2026-03-01" };
    const { status, stdout, stderr } = run(
      [good, { title: "Broken one", date: "2026-03-01", ...event }],
      ["--from", "2026-03-01"],
    );
    assert.deepEqual([status, stdout], [1, ""], stderr);
    assert.match(stderr, /^[^\n]*Broken one[^\n]*\n$/);
  });
}

test("takes a limit of 0 and refuses one below", () => {
  const events = [{ title: "X", date: "2026-03-01", repeat: { every: "day" } }];
  assert.deepEqual(agenda(events, "2026-03-01", 0), []);
  assert.equal(run(events, ["--limit=-1"]).status, 2);
});

test("leaves out monthly and yearly events from before the day asked for in its own month", () => {
  assert.deepEqual(days("2026-01-05", { every: "month" }, "2026-03-20", 2), ["2026-04-05", "2026-05-05"]);
  assert.deepEqual(days("2024-03-05", { every: "year" }, "2026-03-20", 2), ["2027-03-05", "2028-03-05"]);
});

test("stops quietly at the last days of the calendar", () => {
  assert.deepEqual(days("9999-12-25", { every: "week" }), ["9999-12-25"]);
  assert.deepEqual(days("2026-03-05", { every: "day", interval: 1_000_000_000 }), ["2026-03-05"]);
  assert.deepEqual(days("9998-01-31", { every: "month", interval: 7 }), [
    "9998-01-31",
    "9998-08-31",
    "9999-03-31",
    "9999-10-31",
  ]);
  assert.deepEqual(days("9990-02-28", { every: "year", interval: 7 }), ["9990-02-28", "9997-02-28"]);
  assert.deepEqual(days("2026-06-15", { every: "year", interval: 5 }, "9999-12-31"), []);
  assert.deepEqual(days("2026-06-15", { every: "month", interval: 5 }, "9999-12-31"), []);
  // The calendar ends on a Friday, so the last week has no weekend.
  assert.deepEqual(days("9999-12-18", { every: "week", days: ["sat"] }), ["9999-12-18", "9999-12-25"]);
});
