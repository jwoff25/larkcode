import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const run = (args, input = "") => {
  const { status, stdout, stderr } = spawnSync("python3", ["logsum.py", ...args], { input, encoding: "utf8" });
  return { status, stdout: stdout.replaceAll("\r\n", "\n"), stderr };
};
const json = (args, input) => {
  const result = run(["-", "--json", ...args], input);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
};
const ago = (seconds) => new Date(Date.now() - seconds * 1_000).toISOString().replace(/\.\d+/, "");

const LOG = [
  "2026-03-01T11:59:59Z INFO Before",
  "2026-03-01T12:00:00Z ERROR At the moment",
  "2026-03-01T12:00:01Z ERROR After",
  "Traceback (most recent call last):",
  "",
  "yesterday ERROR No time",
].join("\n");

test("prints every level for people, and what it skipped on standard error", () => {
  const { status, stdout, stderr } = run(["-"], LOG);
  assert.equal(status, 0);
  assert.equal(stdout, "DEBUG 0\nINFO 1\nWARN 0\nERROR 2\n");
  assert.match(stderr, /2/);
});

test("prints one object for scripts", () => {
  assert.deepEqual(json([], LOG), { counts: { DEBUG: 0, INFO: 1, WARN: 0, ERROR: 2 }, skipped: 2 });
  assert.deepEqual(json([], ""), { counts: { DEBUG: 0, INFO: 0, WARN: 0, ERROR: 0 }, skipped: 0 });
});

for (const since of ["2026-03-01T12:00:00Z", "2026-03-01T13:00:00+01:00", "2026-03-01T04:00:00-08:00"]) {
  test(`counts from ${since} on, and still what isn't a log line`, () => {
    assert.deepEqual(json(["--since", since], LOG), {
      counts: { DEBUG: 0, INFO: 0, WARN: 0, ERROR: 2 },
      skipped: 2,
    });
  });
}

test("counts back from now", () => {
  const log = [ago(30), ago(3_000), ago(80_000), ago(200_000)].map((time) => `${time} WARN x`).join("\n");
  const counts = ["60s", "90m", "24h", "3d"].map((since) => json(["--since", since], log).counts.WARN);
  assert.deepEqual(counts, [1, 2, 3, 4]);
});

for (const since of ["soon", "", "90", "m", "1.5h", "-5m", "10w", "2026-03-01T12:00:00", "2026-13-01T12:00:00Z"]) {
  test(`refuses --since=${since}`, () => {
    const { status, stdout, stderr } = run(["-", `--since=${since}`], LOG);
    assert.equal(status, 2);
    assert.equal(stdout, "");
    assert.ok(stderr.includes(since) && !stderr.includes("Traceback"), stderr);
  });
}

test("refuses a length of time from before the calendar began without a crash", () => {
  const { status, stderr } = run(["-", "--since", "99999999999d"], LOG);
  assert.equal(status, 2);
  assert.doesNotMatch(stderr, /Traceback/);
});

test("says it can't read a file", () => {
  const { status, stdout, stderr } = run(["missing.log", "--json"]);
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /missing\.log/);
});
