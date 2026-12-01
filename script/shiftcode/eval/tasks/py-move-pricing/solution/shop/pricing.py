from shop.utils import round_cents


def order_total(items, tax_rate, discount=0):
    """Total in cents for (price_cents, quantity) pairs: discount off the subtotal, then tax added."""
    if not 0 <= discount <= 1:
        raise ValueError(f"discount must be between 0 and 1, got {discount}")
    subtotal = sum(price * quantity for price, quantity in items)
    return round_cents(subtotal * (1 - discount) * (1 + tax_rate))
