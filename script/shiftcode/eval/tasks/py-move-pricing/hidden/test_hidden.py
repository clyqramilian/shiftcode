import importlib
import unittest

import shop.utils
from shop.cart import Cart
from shop.invoice import invoice_text
from shop.pricing import order_total
from shop.report import daily_report
from shop.utils import format_money, round_cents


class HiddenPricingTest(unittest.TestCase):
    def test_moved_and_renamed(self):
        self.assertFalse(hasattr(importlib.reload(shop.utils), "calc_total"))
        self.assertEqual(format_money(123), "1,23 SEK")
        self.assertEqual(round_cents(2.5), 3)

    def test_order_total(self):
        self.assertEqual(order_total([(4900, 2), (12900, 1)], 0.25), 28375)
        self.assertEqual(order_total([], 0.25), 0)
        self.assertEqual(order_total([(999, 3)], 0.12), 3357)

    def test_discount_before_tax(self):
        self.assertEqual(order_total([(10000, 1)], 0.25, discount=0.1), 11250)
        self.assertEqual(order_total([(10000, 1)], 0.25, 0.5), 6250)
        self.assertEqual(order_total([(333, 1)], 0.0, discount=0.5), 167)
        self.assertEqual(order_total([(10000, 1)], 0.25, discount=1), 0)

    def test_discount_out_of_range(self):
        for discount in (-0.1, 1.5):
            with self.subTest(discount=discount):
                with self.assertRaises(ValueError):
                    order_total([(100, 1)], 0.25, discount)

    def test_callers(self):
        cart = Cart()
        cart.add("tea", 4900, 2)
        cart.add("mug", 12900)
        cart.add("tea", 4900)
        self.assertEqual(cart.total(), 34500)
        self.assertEqual(
            invoice_text(cart, "Ada"),
            "Invoice for Ada\nmug x1 129,00 SEK\ntea x3 147,00 SEK\nTotal incl. tax: 345,00 SEK",
        )
        self.assertEqual(daily_report([[(1000, 1)], [(2000, 2)]]), (2, 6250, "62,50 SEK"))
        self.assertEqual(daily_report([]), (0, 0, "0,00 SEK"))


if __name__ == "__main__":
    unittest.main()
