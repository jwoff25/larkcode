"""Works out on which days an event happens."""

import calendar
from datetime import date, timedelta
from itertools import count as count_up

WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
KEYS = {"every", "interval", "days", "until", "count", "except"}


def occurrences(event, start):
    """Yields the days an event happens on from `start` on, in order. It may never end.

    The event is one `check_event` accepts.
    """
    first = date.fromisoformat(event["date"])
    repeat = event.get("repeat")
    if repeat is None:
        if first >= start:
            yield first
        return
    until = date.fromisoformat(repeat["until"]) if "until" in repeat else date.max
    skipped = {date.fromisoformat(day) for day in repeat.get("except", [])}
    times_left = repeat.get("count")
    # Every time has to be gone through to count them; otherwise the periods before `start` can be left out.
    from_period = 0 if times_left is not None else _periods_before(first, repeat, start)
    for day in _days(first, repeat, from_period):
        if day > until or times_left == 0:
            return
        if times_left is not None:
            times_left -= 1
        if day >= start and day not in skipped:
            yield day


def _periods_before(first, repeat, start):
    """Returns how many periods of the repetition surely end before `start`."""
    if start <= first:
        return 0
    longest = {"day": 1, "week": 7, "month": 31, "year": 366}[repeat["every"]] * repeat.get("interval", 1)
    return max(0, (start - first).days // longest - 1)


def _days(first, repeat, from_period):
    """Yields every day of the repetition from its period `from_period` on, up to the last day there is."""
    interval = repeat.get("interval", 1)
    try:
        for period in count_up(from_period):
            for day in _days_in_period(first, repeat, period * interval):
                if day >= first:
                    yield day
    except (OverflowError, ValueError):
        return


def _days_in_period(first, repeat, steps):
    """Yields the days in the period `steps` days, weeks, months or years after the first."""
    every = repeat["every"]
    if every == "day":
        yield first + timedelta(days=steps)
    elif every == "week":
        monday = first - timedelta(days=first.weekday())
        numbers = sorted({WEEKDAYS.index(name) for name in repeat["days"]}) if "days" in repeat else [first.weekday()]
        for number in numbers:
            yield monday + timedelta(days=7 * steps + number)
    else:
        months = first.month - 1 + steps * (12 if every == "year" else 1)
        year, month = first.year + months // 12, months % 12 + 1
        if year > date.max.year:
            raise OverflowError("after the last year")
        yield date(year, month, min(first.day, calendar.monthrange(year, month)[1]))


def check_event(event):
    """Raises a ValueError that says what is wrong when an event has a mistake in it."""
    _check_date(event.get("date"), "date")
    if "repeat" not in event:
        return
    repeat = event["repeat"]
    if not isinstance(repeat, dict):
        raise ValueError("repeat has to be an object")
    unknown = sorted(set(repeat) - KEYS)
    if unknown:
        raise ValueError(f"repeat doesn't know {unknown[0]!r}")
    if repeat.get("every") not in ("day", "week", "month", "year"):
        raise ValueError("every has to be day, week, month or year")
    for key in ("interval", "count"):
        value = repeat.get(key, 1)
        if type(value) is not int or value < 1:
            raise ValueError(f"{key} has to be a whole number of 1 or more, not {value!r}")
    if "until" in repeat and "count" in repeat:
        raise ValueError("it can't have both until and count")
    if "days" in repeat:
        _check_days(repeat)
    if "until" in repeat:
        _check_date(repeat["until"], "until")
    exceptions = repeat.get("except", [])
    if not isinstance(exceptions, list):
        raise ValueError("except has to be a list of dates")
    for day in exceptions:
        _check_date(day, "except")


def _check_days(repeat):
    days = repeat["days"]
    if repeat["every"] != "week":
        raise ValueError("days only go with every week")
    if not isinstance(days, list) or not days or any(day not in WEEKDAYS for day in days):
        raise ValueError(f"days has to be a list of days from mon to sun, not {days!r}")


def _check_date(value, key):
    try:
        date.fromisoformat(value)
    except (TypeError, ValueError):
        raise ValueError(f"{key} has to be a date such as 2026-03-05, not {value!r}") from None
