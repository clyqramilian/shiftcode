`rotate.sh DIR KEEP` should keep the KEEP most recently modified `*.log` files in DIR and delete the older ones, printing `removed <name>` for each. It breaks on log names with spaces, errors out when DIR has no logs, and doesn't validate its arguments. Fix it:

- Names with spaces (or other odd characters except newlines) must work.
- No `.log` files, or fewer than KEEP: do nothing and exit 0. `KEEP=0` deletes all logs.
- Other files and subdirectories in DIR are never touched.
- Wrong number of arguments, a KEEP that isn't a non-negative integer, or a DIR that doesn't exist: print a message to stderr and exit 2.

It has to run on macOS's bash 3.2 and BSD tools as well as Linux, so no `mapfile`, GNU-only flags or `find -printf`. There's a quick test in `test_rotate.sh`.
