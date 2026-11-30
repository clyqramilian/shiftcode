#!/bin/sh
# Build shiftcode from this checkout and install it as ~/.local/bin/shiftcode.
#
#   script/shiftcode/install.sh
#
# Needs Bun 1.4.4 or newer. Re-run after pulling changes.
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
bin_dir=${SHIFTCODE_BIN_DIR:-$HOME/.local/bin}
# shiftcode has its own versions, tagged shiftcode-v<version>; opencode's v* tags in the same history are
# ignored. A build after a release reads like 0.1.0-3-gabc1234. SHIFTCODE_VERSION overrides it.
tag=$(git -C "$root" describe --tags --match 'shiftcode-v*' 2>/dev/null || true)
version=${SHIFTCODE_VERSION:-${tag#shiftcode-v}}
version=${version:-0.0.0-dev}

cd "$root"
bun install --frozen-lockfile
cd packages/cli
OPENCODE_CHANNEL=shiftcode OPENCODE_VERSION="$version" bun run build --single --skip-web-ui

built="$root/packages/cli/dist/cli-$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/x86_64/x64/')/bin/shiftcode"
mkdir -p "$bin_dir"
ln -sf "$built" "$bin_dir/shiftcode"
echo "Installed $bin_dir/shiftcode -> $built"
case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) echo "Add $bin_dir to PATH to run shiftcode from anywhere." ;;
esac
