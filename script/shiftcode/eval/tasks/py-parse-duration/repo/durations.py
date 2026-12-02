"""Helpers for human-readable durations."""


def format_duration(seconds):
    """Format a number of seconds as e.g. "1h 30m"; zero is "0s"."""
    if seconds < 0:
        raise ValueError("negative duration")
    parts = []
    for unit, size in (("d", 86400), ("h", 3600), ("m", 60), ("s", 1)):
        count, seconds = divmod(seconds, size)
        if count:
            parts.append(f"{count}{unit}")
    return " ".join(parts) or "0s"
