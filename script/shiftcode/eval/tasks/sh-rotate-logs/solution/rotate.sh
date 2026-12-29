#!/usr/bin/env bash
# Keep the KEEP newest *.log files in DIR; delete the rest.
set -u
if [ $# -ne 2 ]; then
  echo "usage: rotate.sh DIR KEEP" >&2
  exit 2
fi
dir=$1
keep=$2
case $keep in
  '' | *[!0-9]*)
    echo "KEEP must be a non-negative integer: $keep" >&2
    exit 2
    ;;
esac
if [ ! -d "$dir" ]; then
  echo "no such directory: $dir" >&2
  exit 2
fi

n=0
# ls -t lists newest first, one name per line; names with newlines are not supported.
ls -t "$dir" | while IFS= read -r name; do
  case $name in *.log) ;; *) continue ;; esac
  [ -f "$dir/$name" ] || continue
  n=$((n + 1))
  if [ "$n" -gt "$keep" ]; then
    rm -f -- "$dir/$name"
    echo "removed $name"
  fi
done
