from shop.pricing import order_total


class Cart:
    def __init__(self, tax_rate=0.25):
        self.tax_rate = tax_rate
        self.lines = {}

    def add(self, sku, price_cents, quantity=1):
        price, current = self.lines.get(sku, (price_cents, 0))
        self.lines[sku] = (price, current + quantity)

    def total(self):
        return order_total(self.lines.values(), self.tax_rate)
