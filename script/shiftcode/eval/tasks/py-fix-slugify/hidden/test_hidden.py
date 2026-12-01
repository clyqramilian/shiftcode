import unittest

from slug import slugify


class HiddenSlugifyTest(unittest.TestCase):
    def test_simple(self):
        self.assertEqual(slugify("Hello World"), "hello-world")

    def test_accents(self):
        self.assertEqual(slugify("Smörgåsbord på Södermalm"), "smorgasbord-pa-sodermalm")

    def test_punctuation_collapses(self):
        self.assertEqual(slugify("  Rock & Roll -- Live!  "), "rock-roll-live")

    def test_empty_and_symbols_only(self):
        self.assertEqual(slugify(""), "")
        self.assertEqual(slugify("!!! ???"), "")

    def test_digits_kept(self):
        self.assertEqual(slugify("Top 10 Tips (2026)"), "top-10-tips-2026")

    def test_max_length_does_not_end_in_dash(self):
        self.assertEqual(slugify("hello wonderful world", max_length=6), "hello")
        self.assertEqual(slugify("hello wonderful world", max_length=15), "hello-wonderful")

    def test_unicode_without_ascii_form(self):
        self.assertEqual(slugify("日本 tokyo"), "tokyo")


if __name__ == "__main__":
    unittest.main()
