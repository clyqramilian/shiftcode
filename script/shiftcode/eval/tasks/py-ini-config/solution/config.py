"""A small INI-style config parser."""

import re

_TRUE = {"true", "yes", "on"}
_FALSE = {"false", "no", "off"}
_INLINE_COMMENT = re.compile(r"\s[#;].*$")


class ConfigError(ValueError):
    pass


def parse(text):
    """Parse INI-style text into {section: {key: value}}."""
    sections = {}
    current = None
    for number, line in enumerate(text.splitlines(), start=1):
        line = line.strip()
        if not line or line.startswith(("#", ";")):
            continue
        if line.startswith("["):
            if not line.endswith("]"):
                raise ConfigError(f"line {number}: unterminated section header")
            current = sections.setdefault(line[1:-1].strip().lower(), {})
            continue
        if "=" not in line:
            raise ConfigError(f"line {number}: expected key = value")
        if current is None:
            current = sections.setdefault("default", {})
        key, value = (part.strip() for part in line.split("=", 1))
        is_list = key.endswith("[]")
        if is_list:
            key = key[:-2].strip()
        if key in current:
            raise ConfigError(f"line {number}: duplicate key {key!r}")
        current[key] = _value(value, is_list)
    return sections


def _value(raw, is_list):
    if len(raw) >= 2 and raw[0] in "\"'" and raw.find(raw[0], 1) > 0:
        return raw[1 : raw.find(raw[0], 1)]
    raw = _INLINE_COMMENT.sub("", raw).strip()
    if is_list:
        return [item.strip() for item in raw.split(",")] if raw else []
    if raw.lower() in _TRUE:
        return True
    if raw.lower() in _FALSE:
        return False
    if re.fullmatch(r"-?\d+", raw):
        return int(raw)
    return raw


def get(sections, path, default=None):
    """Look up "section.key", returning `default` when it is missing."""
    section, _, key = path.partition(".")
    return sections.get(section, {}).get(key, default)
