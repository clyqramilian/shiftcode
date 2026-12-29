#!/bin/sh
# Builds a ShiftCode binary from this checkout. It installs nothing: link or copy the printed path yourself.
#
#   script/shiftcode/build.sh                    # the command `shiftcode`
#   script/shiftcode/build.sh shiftcode-next     # a test build with its own config, data and background service
#
# The name decides the config, data, cache and state directories (~/.config/<name>, ~/.local/share/<name>, ...), so a
# test build never opens the sessions of an installed one. Needs the Bun version in package.json or a newer 1.x.
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
app=${1:-shiftcode}
case "$app" in
  shiftcode | shiftcode-*) ;;
  *) echo "The name must be shiftcode or start with shiftcode-" >&2; exit 2 ;;
esac
# OpenCode's version first: clients and plugins check it to know which API they are talking to. ShiftCode's own follows
# as build metadata, which version comparisons ignore.
upstream=$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' "$root/packages/cli/package.json" | head -1)
version="$upstream+shiftcode.${SHIFTCODE_VERSION:-$(cat "$root/script/shiftcode/VERSION")}"

cd "$root"
[ -d node_modules ] || bun install --frozen-lockfile
cd packages/cli
SHIFTCODE_APP="$app" OPENCODE_CHANNEL="$app" OPENCODE_VERSION="$version" \
  bun run build --single --skip-install --skip-web-ui --outdir="dist/$app"
echo "Built $root/packages/cli/dist/$app/cli-$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/x86_64/x64/')/bin/$app"
