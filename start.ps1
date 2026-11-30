$ErrorActionPreference = "Stop"

$w64bin = "$env:LOCALAPPDATA\w64devkit\bin"
if (Test-Path $w64bin) {
  $env:PATH = "$env:USERPROFILE\.cargo\bin;$w64bin;$env:PATH"
} else {
  $env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
}
if (-not $env:RUSTFLAGS) {
  $env:RUSTFLAGS = "-C link-self-contained=yes"
}

if (-not $env:PORT) { $env:PORT = "3080" }

Write-Host "[lumenvault] Building LumenVault 3D..."
cargo build

Write-Host "[lumenvault] Starting server on http://127.0.0.1:$($env:PORT)..."
& "target\debug\lumen_vault_3d.exe"

