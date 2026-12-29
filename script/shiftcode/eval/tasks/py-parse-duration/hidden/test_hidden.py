import unittest

from durations import format_duration, parse_duration


class HiddenParseDurationTest(unittest.TestCase):
    def test_single_units(self):
        self.assertEqual(parse_duration("45s"), 45)
        self.assertEqual(parse_duration("2m"), 120)
        self.assertEqual(parse_duration("3h"), 10800)
        self.assertEqual(parse_duration("1d"), 86400)

    def test_combined(self):
        self.assertEqual(parse_duration("1h30m"), 5400)
        self.assertEqual(parse_duration("2d 4h"), 187200)
        self.assertEqual(parse_duration("1d1h1m1s"), 90061)

    def test_zero_and_large(self):
        self.assertEqual(parse_duration("0s"), 0)
        self.assertEqual(parse_duration("0h0m"), 0)
        self.assertEqual(parse_duration("100m"), 6000)

    def test_whitespace_and_case(self):
        self.assertEqual(parse_duration("  1H 30M  "), 5400)
        self.assertEqual(parse_duration("1d\t2h"), 93600)

    def test_round_trip(self):
        for seconds in (1, 59, 61, 3600, 90061, 200000):
            self.assertEqual(parse_duration(format_duration(seconds)), seconds)

    def test_invalid(self):
        for text in ["", "   ", "10", "1x", "1 h", "-5m", "30m1h", "1h1h", "1.5h", "h", "1h 2", "1hm", "abc"]:
            with self.subTest(text=text):
                with self.assertRaises(ValueError):
                    parse_duration(text)


if __name__ == "__main__":
    unittest.main()
