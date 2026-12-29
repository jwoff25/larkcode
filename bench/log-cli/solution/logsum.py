"""Counts the messages in a log by level.

Each line looks like `2026-03-01T12:00:00Z ERROR The disk is full`. The time is in UTC.
"""

import argparse
import json
import re
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone

LEVELS = ("DEBUG", "INFO", "WARN", "ERROR")
UNITS = {"s": "seconds", "m": "minutes", "h": "hours", "d": "days"}


def parse_time(text):
    """Returns the moment `text` names, or None when it isn't a time with its time zone."""
    try:
        time = datetime.fromisoformat(re.sub(r"Z$", "+00:00", text))
    except ValueError:
        return None
    return None if time.tzinfo is None else time


def parse_since(text):
    """Returns the moment `--since` names: a time, or a length of time before now."""
    length = re.fullmatch(r"([0-9]+)([smhd])", text)
    try:
        since = (
            datetime.now(timezone.utc) - timedelta(**{UNITS[length[2]]: int(length[1])}) if length else parse_time(text)
        )
    except OverflowError:
        since = None
    if since is None:
        raise argparse.ArgumentTypeError(f"{text!r} is neither a time such as 2026-03-01T12:00:00Z nor one such as 90m")
    return since


def parse_line(line):
    """Returns a line's time, level and message, or None when it isn't a log line."""
    parts = line.rstrip("\n").split(" ", 2)
    if len(parts) < 3 or parts[1] not in LEVELS:
        return None
    time = parse_time(parts[0])
    return None if time is None else (time, parts[1], parts[2])


def count_levels(lines, since=None):
    """Returns how many messages each level has from `since` on, and how many lines aren't log lines."""
    counts = Counter()
    skipped = 0
    for line in lines:
        if line.strip() == "":
            continue
        entry = parse_line(line)
        if entry is None:
            skipped += 1
        elif since is None or entry[0] >= since:
            counts[entry[1]] += 1
    return counts, skipped


def main(argv=None):
    """Runs the command and returns its exit code."""
    parser = argparse.ArgumentParser(prog="logsum", description="Counts the messages in a log by level.")
    parser.add_argument("file", help="the log to read, or - for standard input")
    parser.add_argument("--since", type=parse_since, metavar="WHEN", help="count only from this time on, or from 90m ago")
    parser.add_argument("--json", action="store_true", help="print one JSON object")
    args = parser.parse_args(argv)
    try:
        if args.file == "-":
            counts, skipped = count_levels(sys.stdin, args.since)
        else:
            with open(args.file, encoding="utf-8") as log:
                counts, skipped = count_levels(log, args.since)
    except OSError as error:
        print(f"logsum: can't read {args.file}: {error.strerror}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps({"counts": {level: counts[level] for level in LEVELS}, "skipped": skipped}))
        return 0
    for level in LEVELS:
        print(f"{level} {counts[level]}")
    if skipped:
        print(f"logsum: skipped {skipped} lines that aren't log lines", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
