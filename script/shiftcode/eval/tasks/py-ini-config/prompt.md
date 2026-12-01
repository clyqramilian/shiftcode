`config.py` has a minimal INI parser. Extend `parse(text)` so it handles our real config files:

1. Lines starting with `;` are comments too (as well as `#`). An inline comment starts at ` #` or ` ;` (whitespace before the marker) and runs to the end of the line.
2. A value in double or single quotes has its quotes removed, and comment markers inside the quotes are kept as text.
3. Unquoted values are converted: `true`/`yes`/`on` and `false`/`no`/`off` (any case) become booleans, and integers (optionally negative) become `int`. A key ending in `[]` holds a comma-separated list: store it under the name without `[]` as a list of stripped strings (empty value: empty list). Quoted values are never converted.
4. Section names are case-insensitive: store them lowercased. Keys before the first section go into a section named `"default"`.
5. Raise `ConfigError` (already defined) for a line without `=`, an unterminated `[section` header, or a key that appears twice in the same section. The message must contain `line N` with the 1-based line number.

Keep the existing behavior otherwise, update the tests in `test_config.py`, and run them with `python3 -m unittest`.
