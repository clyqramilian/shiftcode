"""Money helpers. Amounts are integer cents."""

from decimal import ROUND_HALF_UP, Decimal


def round_cents(value):
    """Round an amount of cents half up to a whole cent."""
    return int(Decimal(repr(value)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def calc_total(items, tax_rate):
    """Total in cents for (price_cents, quantity) pairs, with tax added."""
    subtotal = sum(price * quantity for price, quantity in items)
    return round_cents(subtotal * (1 + tax_rate))


def format_money(cents, currency="SEK"):
    """Format cents Swedish style: 1234 -> "12,34 SEK"."""
    sign = "-" if cents < 0 else ""
    cents = abs(cents)
    return f"{sign}{cents // 100},{cents % 100:02d} {currency}"
