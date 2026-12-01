#!/usr/bin/env bash
# Keep the KEEP newest *.log files in DIR; delete the rest.
dir=$1
keep=$2
for f in $(ls -t $dir/*.log | tail -n +$((keep + 1))); do
  rm $f
  echo "removed $(basename $f)"
done
