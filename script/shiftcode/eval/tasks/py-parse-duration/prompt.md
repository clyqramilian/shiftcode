Add a function `parse_duration(text)` to `durations.py` that turns a duration like `"1h30m"`, `"45s"` or `"2d 4h"` into a whole number of seconds.

Rules:
- Units are `d` (days), `h` (hours), `m` (minutes) and `s` (seconds). Each unit may appear at most once, and only in that order (`"30m1h"` is invalid).
- Whitespace between parts and around the whole string is allowed; the number must touch its unit (`"1 h"` is invalid).
- Numbers are non-negative integers. `"0s"` is 0.
- Matching is case-insensitive.
- Anything else (empty string, unknown unit, a bare number, a negative number, a repeated unit) raises `ValueError`.

Add tests for it to `test_durations.py` and run them with `python3 -m unittest`.
