"""A small INI-style config parser."""


class ConfigError(ValueError):
    pass


def parse(text):
    """Parse INI-style text into {section: {key: value}}."""
    sections = {}
    current = None
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("["):
            current = sections.setdefault(line[1:-1].strip(), {})
            continue
        key, value = line.split("=", 1)
        current[key.strip()] = value.strip()
    return sections


def get(sections, path, default=None):
    """Look up "section.key", returning `default` when it is missing."""
    section, _, key = path.partition(".")
    return sections.get(section, {}).get(key, default)
