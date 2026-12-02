from shop.utils import calc_total, format_money


def daily_report(orders, tax_rate=0.25):
    """orders is a list of item lists. Returns (order count, total cents, formatted total)."""
    totals = [calc_total(items, tax_rate) for items in orders]
    return len(totals), sum(totals), format_money(sum(totals))
