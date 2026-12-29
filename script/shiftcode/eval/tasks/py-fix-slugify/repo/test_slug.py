import unittest

from slug import slugify


class SlugifyTest(unittest.TestCase):
    def test_simple(self):
        self.assertEqual(slugify("Hello World"), "hello-world")

    def test_accents(self):
        self.assertEqual(slugify("Smörgåsbord på Södermalm"), "smorgasbord-pa-sodermalm")

    def test_punctuation_collapses(self):
        self.assertEqual(slugify("  Rock & Roll -- Live!  "), "rock-roll-live")


if __name__ == "__main__":
    unittest.main()
