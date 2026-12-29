"""Prints the coming events of a calendar.

The calendar is a JSON file: a list of events such as `{"title": "Dentist", "date": "2026-03-05"}`.
"""

import argparse
import json
import sys
from datetime import date


def coming_events(events, start, limit):
    """Returns the first `limit` events on or after `start` as (date, title), the earliest first."""
    days = [(date.fromisoformat(event["date"]), event["title"]) for event in events]
    return sorted((day for day in days if day[0] >= start), key=lambda day: day[0])[:limit]


def main(argv=None):
    """Runs the command and returns its exit code."""
    parser = argparse.ArgumentParser(prog="agenda", description="Prints the coming events of a calendar.")
    parser.add_argument("file", help="the calendar")
    parser.add_argument("--from", dest="start", type=date.fromisoformat, default=None, help="the first day (today)")
    parser.add_argument("--limit", type=int, default=10, help="how many events to print (10)")
    args = parser.parse_args(argv)
    with open(args.file, encoding="utf-8") as calendar:
        events = json.load(calendar)
    for day, title in coming_events(events, args.start or date.today(), args.limit):
        print(f"{day.isoformat()} {title}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
