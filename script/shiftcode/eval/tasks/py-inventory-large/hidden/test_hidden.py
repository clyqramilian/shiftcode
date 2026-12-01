import unittest

import inventory
from inventory import load_catalog, reorder_report

ROWS = [
    ("A-1", "At level", "tea", 1000, 10, 10),
    ("A-2", "Below level", "tea", 1000, 9, 10),
    ("A-3", "Empty", "coffee", 2000, 0, 5),
    ("A-4", "Plenty", "coffee", 2000, 50, 5),
    ("A-5", "Just below", "coffee", 500, 4, 5),
]


class HiddenReorderTest(unittest.TestCase):
    def test_only_below_level(self):
        report = reorder_report(load_catalog(ROWS))
        self.assertEqual(report, [("A-3", "Empty", 15), ("A-5", "Just below", 11), ("A-2", "Below level", 21)])

    def test_cover(self):
        report = reorder_report(load_catalog(ROWS), cover=1)
        self.assertEqual(report, [("A-3", "Empty", 5), ("A-5", "Just below", 1), ("A-2", "Below level", 1)])

    def test_category(self):
        products = load_catalog(ROWS)
        self.assertEqual(reorder_report(products, category="tea"), [("A-2", "Below level", 21)])
        self.assertEqual(reorder_report(products, category="coffee"), [("A-3", "Empty", 15), ("A-5", "Just below", 11)])
        self.assertEqual(reorder_report(products, category="milk"), [])
        self.assertEqual(reorder_report(products, cover=2, category="tea"), [("A-2", "Below level", 11)])

    def test_full_catalog(self):
        products = load_catalog()
        report = reorder_report(products)
        skus = {sku for sku, _, _ in report}
        expected = {p.sku for p in products.values() if p.quantity < p.reorder_level}
        self.assertEqual(skus, expected)
        self.assertTrue(any(p.quantity == p.reorder_level for p in products.values()))
        quantities = [products[sku].quantity for sku, _, _ in report]
        self.assertEqual(quantities, sorted(quantities))

    def test_rest_unchanged(self):
        products = load_catalog()
        self.assertEqual(len(products), 420)
        self.assertEqual(inventory.out_of_stock(products), sorted(p.sku for p in products.values() if p.quantity == 0))
        with self.assertRaises(inventory.InventoryError):
            inventory.find(products, "SKU-9999")


if __name__ == "__main__":
    unittest.main()
