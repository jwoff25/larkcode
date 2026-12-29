import unittest

from logsum import count_levels


class CountLevelsTest(unittest.TestCase):
    def test_counts_each_level_and_skips_other_lines(self):
        lines = ["2026-03-01T12:00:00Z ERROR Full\n", "\n", "Traceback\n", "2026-03-01T12:00:01Z INFO Ok\n"]
        counts, skipped = count_levels(lines)
        self.assertEqual((counts["ERROR"], counts["INFO"], skipped), (1, 1, 1))


if __name__ == "__main__":
    unittest.main()
