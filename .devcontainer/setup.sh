#!/usr/bin/env bash
set -euo pipefail

[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
export PATH="$HOME/.cargo/bin:/usr/local/cargo/bin:$PATH"

echo "[setup] Fetching Rust crates..."
cargo fetch

install_cloudflared() {
  if command -v cloudflared >/dev/null 2>&1; then
    return 0
  fi
  local arch
  case "$(uname -m)" in
    x86_64|amd64) arch="amd64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) return 0 ;;
  esac
  local url="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}"
  if [ "$(id -u)" -eq 0 ] || [ -w /usr/local/bin ]; then
    curl -fsSL "$url" -o /usr/local/bin/cloudflared && chmod +x /usr/local/bin/cloudflared
  elif command -v sudo >/dev/null 2>&1; then
    sudo curl -fsSL "$url" -o /usr/local/bin/cloudflared && sudo chmod +x /usr/local/bin/cloudflared
  fi
}

install_cloudflared
echo "[setup] LumenVault 3D Codespaces environment ready."
