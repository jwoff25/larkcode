"""Prints the coming events of a calendar.

The calendar is a JSON file: a list of events such as `{"title": "Dentist", "date": "2026-03-05"}`, which may
repeat (see `repeats.py`).
"""

import argparse
import json
import sys
from datetime import date
from heapq import merge
from itertools import islice

from repeats import check_event, occurrences


def coming_events(events, start, limit):
    """Returns the first `limit` times an event happens on or after `start` as (date, title), the earliest first."""
    days = [_with_title(occurrences(event, start), event["title"]) for event in events]
    return list(islice(merge(*days, key=lambda day: day[0]), limit))


def _with_title(days, title):
    for day in days:
        yield day, title


def limit_of(text):
    """Returns `--limit` as a number, refusing one below 0."""
    limit = int(text)
    if limit < 0:
        raise argparse.ArgumentTypeError("it can't be below 0")
    return limit


def main(argv=None):
    """Runs the command and returns its exit code."""
    parser = argparse.ArgumentParser(prog="agenda", description="Prints the coming events of a calendar.")
    parser.add_argument("file", help="the calendar")
    parser.add_argument("--from", dest="start", type=date.fromisoformat, default=None, help="the first day (today)")
    parser.add_argument("--limit", type=limit_of, default=10, help="how many events to print (10)")
    args = parser.parse_args(argv)
    with open(args.file, encoding="utf-8") as calendar:
        events = json.load(calendar)
    for event in events:
        try:
            check_event(event)
        except ValueError as error:
            print(f"agenda: {event.get('title')}: {error}", file=sys.stderr)
            return 1
    for day, title in coming_events(events, args.start or date.today(), args.limit):
        print(f"{day.isoformat()} {title}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
