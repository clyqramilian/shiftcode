#!/bin/sh
# Connects the Claude Agent provider in the current sandbox and waits until it has listed Claude Code's models, which
# a one-shot `run` would not wait for. Usage: connect-claude.sh <bin> <model>
set -eu
bin=$1 model=$2
OPENCODE_PASSWORD=eval
export OPENCODE_PASSWORD
"$bin" auth login claude-agent --standalone >/dev/null
log=$(mktemp)
"$bin" serve --port 0 >"$log" 2>&1 &
pid=$!
trap 'kill $pid 2>/dev/null; rm -f "$log"' EXIT
i=0
while [ $i -lt 60 ]; do
  url=$(sed -n 's/.*listening on \(http[^ ]*\).*/\1/p' "$log" | head -1)
  if [ -n "$url" ] && "$bin" models --server "$url" 2>/dev/null | grep -q "claude-agent/$model$"; then exit 0; fi
  i=$((i + 1))
  sleep 0.5
done
echo "Claude Code did not list $model:" >&2
[ -n "${url:-}" ] && "$bin" models --server "$url" 2>&1 | grep claude-agent >&2
exit 1
