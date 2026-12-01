import re
import unicodedata


def slugify(text, max_length=None):
    """Turn arbitrary text into a URL slug: lowercase ASCII words joined by single dashes."""
    text = unicodedata.normalize("NFKD", text)
    text = text.encode("ascii", "ignore").decode("ascii")
    text = text.lower()
    text = re.sub(r"[^a-z0-9]+", "-", text).strip("-")
    if max_length is not None:
        text = text[:max_length].rstrip("-")
    return text
