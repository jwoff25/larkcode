import unittest
from datetime import date

from agenda import coming_events


class ComingEventsTest(unittest.TestCase):
    def test_gives_the_earliest_events_first(self):
        events = [
            {"title": "Later", "date": "2026-03-09"},
            {"title": "Past", "date": "2026-03-01"},
            {"title": "Sooner", "date": "2026-03-05"},
        ]
        self.assertEqual(
            coming_events(events, date(2026, 3, 5), 10),
            [(date(2026, 3, 5), "Sooner"), (date(2026, 3, 9), "Later")],
        )


if __name__ == "__main__":
    unittest.main()
