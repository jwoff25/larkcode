import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "rooms-"));
const program = join(dir, process.platform === "win32" ? "rooms.exe" : "rooms");
execFileSync("go", ["build", "-o", program, "."], { stdio: "pipe" });

const DAY = ["--from", "2026-03-01T08:00:00Z", "--to", "2026-03-01T18:00:00Z"];
const at = (time) => `2026-03-01T${time}:00Z`;

function rooms(args, lines) {
  const file = join(dir, "bookings.csv");
  writeFileSync(file, `${lines.join("\n")}\n`);
  const { status, stdout, stderr } = spawnSync(program, [...args, file], { encoding: "utf8" });
  return { status, stdout, stderr, gaps: stdout.trim() === "" ? [] : stdout.trim().split(/\r?\n/) };
}
const gaps = (lines, args = []) => rooms(["free", ...DAY, ...args], lines).gaps;

test("prints the gaps before, between and after bookings", () => {
  assert.deepEqual(gaps([`A,${at("09:00")},${at("10:00")}`, `A,${at("12:00")},${at("13:00")}`]), [
    `A,${at("08:00")},${at("09:00")}`,
    `A,${at("10:00")},${at("12:00")}`,
    `A,${at("13:00")},${at("18:00")}`,
  ]);
});

test("sorts rooms and bookings that come in any order", () => {
  const found = gaps([
    `B,${at("08:00")},${at("17:00")}`,
    `A,${at("12:00")},${at("18:00")}`,
    `A,${at("08:00")},${at("11:00")}`,
  ]);
  assert.deepEqual(found, [`A,${at("11:00")},${at("12:00")}`, `B,${at("17:00")},${at("18:00")}`]);
});

test("a short booking inside a long one frees nothing", () => {
  assert.deepEqual(gaps([`A,${at("08:00")},${at("16:00")}`, `A,${at("09:00")},${at("10:00")}`]), [
    `A,${at("16:00")},${at("18:00")}`,
  ]);
});

test("bookings that meet leave no gap, and a room booked throughout has no line", () => {
  assert.deepEqual(gaps([`A,${at("07:00")},${at("12:00")}`, `A,${at("12:00")},${at("19:00")}`]), []);
});

test("cuts gaps to the period, whatever is booked outside it", () => {
  assert.deepEqual(gaps([`A,${at("05:00")},${at("09:00")}`, `A,${at("20:00")},${at("21:00")}`]), [
    `A,${at("09:00")},${at("18:00")}`,
  ]);
});

test("lists a room whose bookings are all outside the period", () => {
  assert.deepEqual(gaps([`A,2026-02-01T09:00:00Z,2026-02-01T10:00:00Z`]), [`A,${at("08:00")},${at("18:00")}`]);
});

test("--min keeps a gap of exactly that length", () => {
  const lines = [`A,${at("08:30")},${at("10:00")}`, `A,${at("10:29")},${at("18:00")}`];
  assert.deepEqual(gaps(lines, ["--min", "30m"]), [`A,${at("08:00")},${at("08:30")}`]);
});

test("reads any offset and prints UTC", () => {
  const { gaps: found } = rooms(
    ["free", "--from", "2026-03-01T10:00:00+02:00", "--to", at("10:00")],
    ["A,2026-03-01T04:00:00-05:00,2026-03-01T19:00:00+09:00"],
  );
  assert.deepEqual(found, [`A,${at("08:00")},${at("09:00")}`]);
});

test("quotes a room's name as CSV needs", () => {
  assert.deepEqual(gaps([`"Hall, ""east""",${at("08:00")},${at("17:00")}`]), [
    `"Hall, ""east""",${at("17:00")},${at("18:00")}`,
  ]);
});

for (const [name, args] of [
  ["no --to", ["--from", at("08:00")]],
  ["a --from it can't read", ["--from", "today", "--to", at("08:00")]],
  ["a period of no length", ["--from", at("08:00"), "--to", at("08:00")]],
  ["a negative --min", [...DAY, "--min", "-5m"]],
  ["a --min it can't read", [...DAY, "--min", "half"]],
]) {
  test(`refuses ${name}`, () => {
    const { status, stdout, stderr } = rooms(["free", ...args], [`A,${at("09:00")},${at("10:00")}`]);
    assert.equal(status, 2);
    assert.equal(stdout, "");
    assert.notEqual(stderr.trim(), "");
  });
}

test("a file it can't use gives exit code 1 and no output", () => {
  const { status, stdout } = rooms(["free", ...DAY], [`A,${at("09:00")},${at("10:00")}`, "A,soon,later"]);
  assert.deepEqual([status, stdout], [1, ""]);
});

test("count still counts", () => {
  assert.equal(rooms(["count"], [`A,${at("09:00")},${at("10:00")}`]).stdout.trim(), "1");
});
