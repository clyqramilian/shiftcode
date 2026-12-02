Two things in `inventory.py`:

1. The reorder report is wrong: it lists products whose stock is exactly at their reorder level. Only products below their reorder level should be on it.
2. Give `reorder_report` an optional `category` keyword argument that limits the report to that category (default: all categories).

Add a test file `test_inventory.py` covering both, and run it with `python3 -m unittest`.
