#!/usr/bin/env bash
# Quick check: bash test_rotate.sh
set -u
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
touch -t 202601010000 "$dir/a.log"
touch -t 202601020000 "$dir/b.log"
touch -t 202601030000 "$dir/c.log"
bash "$(dirname "$0")/rotate.sh" "$dir" 2
if [ -e "$dir/a.log" ] || [ ! -e "$dir/b.log" ] || [ ! -e "$dir/c.log" ]; then
  echo "FAIL"
  exit 1
fi
echo "ok"
