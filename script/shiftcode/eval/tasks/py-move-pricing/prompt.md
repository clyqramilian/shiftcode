Move `calc_total` out of `shop/utils.py` into a new module `shop/pricing.py` and rename it to `order_total`. While you're at it, give it a discount: `order_total(items, tax_rate, discount=0)`, where `discount` is a fraction between 0 and 1 taken off the subtotal before tax (raise `ValueError` outside that range). Rounding stays as it is.

Update every caller in the `shop` package. `shop/utils.py` should no longer define `calc_total`; `format_money` and `round_cents` stay there. Tests run with `python3 -m unittest`.
