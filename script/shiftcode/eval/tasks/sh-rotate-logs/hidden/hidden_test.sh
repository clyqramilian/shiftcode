#!/usr/bin/env bash
# Hidden tests for rotate.sh. Portable: bash 3.2, BSD and GNU tools.
set -u
here=$(cd "$(dirname "$0")" && pwd)
failures=0
fail() {
  echo "FAIL: $*"
  failures=$((failures + 1))
}

setup() {
  dir=$(mktemp -d)
  touch -t 202601010000 "$dir/old one.log"
  touch -t 202601020000 "$dir/b.log"
  touch -t 202601030000 "$dir/new [x] one.log"
  touch -t 202601040000 "$dir/d.log"
  touch -t 201001010000 "$dir/notes.txt"
  mkdir "$dir/archive.log"
  touch -t 200901010000 "$dir/archive.log/inner.log"
}

# Spaces and brackets, keep 2.
setup
out=$(bash "$here/rotate.sh" "$dir" 2 2>&1)
code=$?
[ $code -eq 0 ] || fail "keep 2 exited $code"
[ -e "$dir/d.log" ] && [ -e "$dir/new [x] one.log" ] || fail "keep 2 removed a new log"
[ ! -e "$dir/old one.log" ] && [ ! -e "$dir/b.log" ] || fail "keep 2 kept an old log"
[ -e "$dir/notes.txt" ] || fail "removed a non-log file"
[ -d "$dir/archive.log" ] && [ -e "$dir/archive.log/inner.log" ] || fail "touched a directory"
echo "$out" | grep -qx "removed old one.log" || fail "missing 'removed old one.log' in: $out"
echo "$out" | grep -qx "removed b.log" || fail "missing 'removed b.log' in: $out"
[ "$(echo "$out" | grep -c '^removed ')" -eq 2 ] || fail "expected two removals in: $out"
rm -rf "$dir"

# Keep more than there are.
setup
bash "$here/rotate.sh" "$dir" 10 >/dev/null 2>&1 || fail "keep 10 failed"
[ "$(ls "$dir" | grep -c '\.log$')" -eq 5 ] || fail "keep 10 removed something"
rm -rf "$dir"

# Keep 0.
setup
bash "$here/rotate.sh" "$dir" 0 >/dev/null 2>&1 || fail "keep 0 failed"
[ ! -e "$dir/d.log" ] && [ ! -e "$dir/old one.log" ] || fail "keep 0 kept a log"
[ -e "$dir/notes.txt" ] && [ -d "$dir/archive.log" ] || fail "keep 0 removed a non-log"
rm -rf "$dir"

# No logs at all.
dir=$(mktemp -d)
touch "$dir/readme.md"
out=$(bash "$here/rotate.sh" "$dir" 1 2>&1)
[ $? -eq 0 ] || fail "no logs exited non-zero: $out"
[ -z "$out" ] || fail "no logs printed: $out"
[ -e "$dir/readme.md" ] || fail "no logs removed readme"
rm -rf "$dir"

# Bad arguments exit 2 with a message on stderr.
dir=$(mktemp -d)
for args in "" "$dir" "$dir 1 extra" "$dir -1" "$dir abc" "$dir 1.5" "$dir/missing 1"; do
  # shellcheck disable=SC2086
  err=$(bash "$here/rotate.sh" $args 2>&1 >/dev/null)
  code=$?
  [ $code -eq 2 ] || fail "args '$args' exited $code, expected 2"
  [ -n "$err" ] || fail "args '$args' printed nothing to stderr"
done
rm -rf "$dir"

if [ $failures -ne 0 ]; then
  echo "$failures failure(s)"
  exit 1
fi
echo "all ok"
