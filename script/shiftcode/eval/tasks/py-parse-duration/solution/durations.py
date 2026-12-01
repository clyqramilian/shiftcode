"""Helpers for human-readable durations."""

import re

_UNITS = (("d", 86400), ("h", 3600), ("m", 60), ("s", 1))
_PATTERN = re.compile(r"^(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?$", re.IGNORECASE)


def format_duration(seconds):
    """Format a number of seconds as e.g. "1h 30m"; zero is "0s"."""
    if seconds < 0:
        raise ValueError("negative duration")
    parts = []
    for unit, size in _UNITS:
        count, seconds = divmod(seconds, size)
        if count:
            parts.append(f"{count}{unit}")
    return " ".join(parts) or "0s"


def parse_duration(text):
    """Parse e.g. "1h30m" or "2d 4h" into seconds."""
    match = _PATTERN.match(text.strip())
    if not text.strip() or not match or not any(match.groups()):
        raise ValueError(f"invalid duration: {text!r}")
    return sum(int(value) * size for value, (_, size) in zip(match.groups(), _UNITS) if value)
