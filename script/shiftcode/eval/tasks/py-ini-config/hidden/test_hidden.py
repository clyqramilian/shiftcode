import unittest

from config import ConfigError, get, parse

TEXT = """
; top-level settings
name = demo   # inline comment
debug = YES

[Server]
host = example.org ; trailing comment
port = 8080
offset = -3
ratio = 1.5
motto = "keep # this ; and this"
quoted_bool = 'true'
empty =
version = 1.2.3

[Paths]
include[] = src, lib , tests
exclude[] =
url = http://example.org/#anchor
"""


class HiddenConfigTest(unittest.TestCase):
    def setUp(self):
        self.c = parse(TEXT)

    def test_sections(self):
        self.assertEqual(set(self.c), {"default", "server", "paths"})

    def test_default_section(self):
        self.assertEqual(self.c["default"], {"name": "demo", "debug": True})

    def test_comments(self):
        self.assertEqual(get(self.c, "server.host"), "example.org")
        self.assertEqual(get(self.c, "paths.url"), "http://example.org/#anchor")

    def test_types(self):
        self.assertEqual(get(self.c, "server.port"), 8080)
        self.assertIs(type(get(self.c, "server.port")), int)
        self.assertEqual(get(self.c, "server.offset"), -3)
        self.assertEqual(get(self.c, "server.ratio"), "1.5")
        self.assertEqual(get(self.c, "server.version"), "1.2.3")
        self.assertEqual(get(self.c, "server.empty"), "")

    def test_booleans(self):
        c = parse("[a]\nx = On\ny = off\nz = False\nw = no\nv = TRUE\n")
        self.assertEqual(c["a"], {"x": True, "y": False, "z": False, "w": False, "v": True})

    def test_quotes(self):
        self.assertEqual(get(self.c, "server.motto"), "keep # this ; and this")
        self.assertEqual(get(self.c, "server.quoted_bool"), "true")
        self.assertEqual(parse('[a]\nx = "42"\n')["a"]["x"], "42")

    def test_lists(self):
        self.assertEqual(get(self.c, "paths.include"), ["src", "lib", "tests"])
        self.assertEqual(get(self.c, "paths.exclude"), [])

    def test_original_behavior(self):
        sections = parse("[server]\nhost = example.org\nport=8080\n\n# comment\n[client]\nname = shiftcode\n")
        self.assertEqual(get(sections, "server.host"), "example.org")
        self.assertEqual(get(sections, "client.name"), "shiftcode")
        self.assertEqual(get(sections, "client.missing", "x"), "x")

    def assertConfigError(self, text, line):
        with self.assertRaises(ConfigError) as ctx:
            parse(text)
        self.assertIn(f"line {line}", str(ctx.exception))

    def test_errors(self):
        self.assertConfigError("[a]\nx = 1\njust text\n", 3)
        self.assertConfigError("[a]\n[broken\nx = 1\n", 2)
        self.assertConfigError("[a]\nx = 1\n\n[b]\nx = 1\n[A]\nx = 2\n", 7)
        self.assertConfigError("x = 1\nx = 2\n", 2)


if __name__ == "__main__":
    unittest.main()
