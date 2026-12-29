import unittest

from durations import format_duration


class FormatDurationTest(unittest.TestCase):
    def test_format(self):
        self.assertEqual(format_duration(0), "0s")
        self.assertEqual(format_duration(5400), "1h 30m")
        self.assertEqual(format_duration(90061), "1d 1h 1m 1s")


if __name__ == "__main__":
    unittest.main()
