import unittest

from shop.cart import Cart
from shop.invoice import invoice_text
from shop.report import daily_report
from shop.utils import format_money


class ShopTest(unittest.TestCase):
    def test_cart_total(self):
        cart = Cart()
        cart.add("tea", 4900, 2)
        cart.add("mug", 12900)
        self.assertEqual(cart.total(), 28375)

    def test_invoice(self):
        cart = Cart()
        cart.add("tea", 4900, 2)
        self.assertEqual(invoice_text(cart, "Ada"), "Invoice for Ada\ntea x2 98,00 SEK\nTotal incl. tax: 122,50 SEK")

    def test_report(self):
        self.assertEqual(daily_report([[(1000, 1)], [(2000, 2)]]), (2, 6250, "62,50 SEK"))

    def test_format_money(self):
        self.assertEqual(format_money(5), "0,05 SEK")
        self.assertEqual(format_money(-12345), "-123,45 SEK")


if __name__ == "__main__":
    unittest.main()
