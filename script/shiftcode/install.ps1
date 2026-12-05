# Build shiftcode from this checkout and install it as %LOCALAPPDATA%\Programs\shiftcode\shiftcode.exe.
#
#   powershell -ExecutionPolicy Bypass -File script\shiftcode\install.ps1
#
# Needs Bun 1.4.4 or newer and Git. Re-run after pulling changes.
$ErrorActionPreference = "Stop"

$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$binDir = if ($env:SHIFTCODE_BIN_DIR) { $env:SHIFTCODE_BIN_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\shiftcode" }

# shiftcode has its own versions, tagged shiftcode-v<version>; opencode's v* tags in the same history are
# ignored. A build after a release reads like 0.3.0-3-gabc1234. SHIFTCODE_VERSION overrides it.
$version = $env:SHIFTCODE_VERSION
if (-not $version) {
  $tag = git -C $root describe --tags --match "shiftcode-v*" 2>$null
  if ($LASTEXITCODE -eq 0 -and $tag) { $version = $tag -replace "^shiftcode-v", "" }
}
if (-not $version) { $version = "0.0.0-dev" }

Set-Location $root
bun install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw "bun install failed" }

Set-Location (Join-Path $root "packages\cli")
$env:OPENCODE_CHANNEL = "shiftcode"
$env:OPENCODE_VERSION = $version
bun run build --single --skip-web-ui
if ($LASTEXITCODE -ne 0) { throw "build failed" }

$arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
$built = Join-Path $root "packages\cli\dist\cli-windows-$arch\bin\shiftcode.exe"
if (-not (Test-Path $built)) { throw "Expected build output not found: $built" }

New-Item -ItemType Directory -Force -Path $binDir | Out-Null
Copy-Item -Force $built (Join-Path $binDir "shiftcode.exe")
Write-Host "Installed $binDir\shiftcode.exe"

# Put the install directory on the user's PATH for new terminals.
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (($userPath -split ";") -notcontains $binDir) {
  [Environment]::SetEnvironmentVariable("Path", (($userPath, $binDir) -ne "" -join ";"), "User")
  Write-Host "Added $binDir to your PATH. Open a new terminal to run shiftcode."
}
