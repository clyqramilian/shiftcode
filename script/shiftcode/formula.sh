#!/bin/sh
# Print the Homebrew formula for a shiftcode release.
#
#   script/shiftcode/formula.sh <version> <sha256 of shiftcode-<version>-darwin-arm64.tar.gz>
#
# The release workflow commits its output to clyqramilian/homebrew-tap as Formula/shiftcode.rb.
set -eu

version=$1
sha256=$2
repo=${SHIFTCODE_REPO:-clyqramilian/shiftcode}

cat <<EOF
class Shiftcode < Formula
  desc "opencode for local models served by MoEShift"
  homepage "https://github.com/$repo"
  url "https://github.com/$repo/releases/download/shiftcode-v$version/shiftcode-$version-darwin-arm64.tar.gz"
  version "$version"
  sha256 "$sha256"
  license "MIT"

  depends_on arch: :arm64
  depends_on :macos

  def install
    bin.install "shiftcode"
  end

  test do
    assert_match "shiftcode v#{version}", shell_output("#{bin}/shiftcode --version")
  end
end
EOF
