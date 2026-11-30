#!/usr/bin/env bash
set -euo pipefail

[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
export PATH="$HOME/.cargo/bin:/usr/local/cargo/bin:$PATH"

echo "[setup] Installing ffmpeg for adaptive video qualities..."
if ! command -v ffmpeg >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
  if [ "$(id -u)" -eq 0 ]; then
    apt-get update -qq && apt-get install -y -qq ffmpeg >/dev/null
  elif command -v sudo >/dev/null 2>&1; then
    sudo apt-get update -qq && sudo apt-get install -y -qq ffmpeg >/dev/null
  fi
fi

echo "[setup] Building release binary so Codespaces starts instantaneously..."
cargo build --release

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

install_ngrok() {
  if command -v ngrok >/dev/null 2>&1; then
    return 0
  fi
  local arch
  case "$(uname -m)" in
    x86_64|amd64) arch="amd64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) return 0 ;;
  esac
  local url="https://bin.ngrok.com/c/bNyj1mQVY4c/ngrok-v3-stable-linux-${arch}.tgz"
  if [ "$(id -u)" -eq 0 ] || [ -w /usr/local/bin ]; then
    curl -fsSL "$url" | tar -xz -C /usr/local/bin ngrok && chmod +x /usr/local/bin/ngrok
  elif command -v sudo >/dev/null 2>&1; then
    curl -fsSL "$url" | sudo tar -xz -C /usr/local/bin ngrok && sudo chmod +x /usr/local/bin/ngrok
  fi
}

install_cloudflared
install_ngrok
echo "[setup] LumenVault 3D Codespaces environment ready."
