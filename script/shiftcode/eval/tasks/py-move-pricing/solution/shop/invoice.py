from shop import utils
from shop.pricing import order_total


def invoice_text(cart, customer):
    lines = [f"Invoice for {customer}"]
    for sku, (price, quantity) in sorted(cart.lines.items()):
        lines.append(f"{sku} x{quantity} {utils.format_money(price * quantity)}")
    total = order_total(cart.lines.values(), cart.tax_rate)
    lines.append(f"Total incl. tax: {utils.format_money(total)}")
    return "\n".join(lines)
