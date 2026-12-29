"""Counts the messages in a log by level.

Each line looks like `2026-03-01T12:00:00Z ERROR The disk is full`. The time is in UTC.
"""

import argparse
import sys
from collections import Counter

LEVELS = ("DEBUG", "INFO", "WARN", "ERROR")


def parse_line(line):
    """Returns a line's time, level and message as text, or None when it isn't a log line."""
    parts = line.rstrip("\n").split(" ", 2)
    if len(parts) < 3 or parts[1] not in LEVELS:
        return None
    return tuple(parts)


def count_levels(lines):
    """Returns how many messages each level has, and how many lines aren't log lines."""
    counts = Counter()
    skipped = 0
    for line in lines:
        if line.strip() == "":
            continue
        entry = parse_line(line)
        if entry is None:
            skipped += 1
        else:
            counts[entry[1]] += 1
    return counts, skipped


def main(argv=None):
    """Runs the command and returns its exit code."""
    parser = argparse.ArgumentParser(prog="logsum", description="Counts the messages in a log by level.")
    parser.add_argument("file", help="the log to read")
    args = parser.parse_args(argv)
    try:
        with open(args.file, encoding="utf-8") as log:
            counts, skipped = count_levels(log)
    except OSError as error:
        print(f"logsum: can't read {args.file}: {error.strerror}", file=sys.stderr)
        return 1
    for level in LEVELS:
        print(f"{level} {counts[level]}")
    if skipped:
        print(f"logsum: skipped {skipped} lines that aren't log lines", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
