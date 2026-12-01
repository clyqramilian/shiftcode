import unittest

from config import get, parse


class ParseTest(unittest.TestCase):
    def test_sections_and_keys(self):
        sections = parse("[server]\nhost = example.org\nport=8080\n\n# comment\n[client]\nname = shiftcode\n")
        self.assertEqual(get(sections, "server.host"), "example.org")
        self.assertEqual(get(sections, "client.name"), "shiftcode")
        self.assertEqual(get(sections, "client.missing", "x"), "x")


if __name__ == "__main__":
    unittest.main()
