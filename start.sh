#!/usr/bin/env bash
set -euo pipefail

if [ "${1:-}" = "--bg" ]; then
  rm -f /tmp/boot.log
  nohup "$0" > /tmp/boot.log 2>&1 </dev/null &
  echo "[lumenvault] Started background supervisor (PID $!). Waiting for startup..."
  for _ in $(seq 1 40); do
    if grep -q "LumenVault 3D dang chay" /tmp/boot.log 2>/dev/null; then
      cat /tmp/boot.log
      exit 0
    fi
    sleep 0.5
  done
  cat /tmp/boot.log || true
  exit 0
fi

load_dotenv() {
  local env_file=".env"
  [ -f "$env_file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in
      ''|\#*) continue ;;
    esac
    if [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      local key="${BASH_REMATCH[1]}"
      local val="${BASH_REMATCH[2]}"
      val="${val#\"}" ; val="${val%\"}"
      val="${val#\'}" ; val="${val%\'}"
      if [ -z "${!key+x}" ]; then
        export "$key=$val"
      fi
    fi
  done < "$env_file"
}

load_dotenv

export PORT="${PORT:-3080}"
export VAULT_DATA_DIR="${VAULT_DATA_DIR:-data}"
export DISABLE_TUNNEL="${DISABLE_TUNNEL:-0}"
export RELEASE_BUILD="${RELEASE_BUILD:-1}"
export AUTO_RESTART="${AUTO_RESTART:-1}"

APP_PID=""
TUNNEL_PID=""
STOP_REQUESTED=0

cleanup() {
  STOP_REQUESTED=1
  echo ""
  echo "[lumenvault] Stopping services..."
  [ -n "$TUNNEL_PID" ] && kill "$TUNNEL_PID" 2>/dev/null || true
  [ -n "$APP_PID" ] && kill "$APP_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

ensure_rust() {
  [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
  export PATH="$HOME/.cargo/bin:/usr/local/cargo/bin:$PATH"

  if ! command -v cc >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
    echo "[lumenvault] Installing build-essential..."
    if [ "$(id -u)" -eq 0 ]; then
      apt-get update -qq && apt-get install -y -qq build-essential
    elif command -v sudo >/dev/null 2>&1; then
      sudo apt-get update -qq && sudo apt-get install -y -qq build-essential
    fi
  fi

  if ! command -v cargo >/dev/null 2>&1; then
    echo "[lumenvault] Installing Rust toolchain via rustup..."
    curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs | sh -s -- -y --default-toolchain stable --profile minimal
    [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
    export PATH="$HOME/.cargo/bin:$PATH"
  fi

  if ! command -v ffmpeg >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
    echo "[lumenvault] Installing ffmpeg (adaptive video quality presets)..."
    if [ "$(id -u)" -eq 0 ]; then
      apt-get update -qq && apt-get install -y -qq ffmpeg >/dev/null 2>&1 || true
    elif command -v sudo >/dev/null 2>&1; then
      sudo apt-get update -qq && sudo apt-get install -y -qq ffmpeg >/dev/null 2>&1 || true
    fi
  fi
}

ensure_cloudflared() {
  if command -v cloudflared >/dev/null 2>&1; then
    command -v cloudflared
    return 0
  fi
  if [ -x /tmp/cloudflared ]; then
    echo "/tmp/cloudflared"
    return 0
  fi
  local arch
  case "$(uname -m)" in
    x86_64|amd64) arch="amd64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) return 1 ;;
  esac
  local url="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}"
  echo "[lumenvault] Downloading cloudflared (${arch}) to /tmp/cloudflared..." >&2
  if curl -fsSL "$url" -o /tmp/cloudflared; then
    chmod +x /tmp/cloudflared
    echo "/tmp/cloudflared"
    return 0
  fi
  return 1
}

ensure_ngrok() {
  if command -v ngrok >/dev/null 2>&1; then
    command -v ngrok
    return 0
  fi
  if [ -x /tmp/ngrok ]; then
    echo "/tmp/ngrok"
    return 0
  fi
  local arch
  case "$(uname -m)" in
    x86_64|amd64) arch="amd64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) return 1 ;;
  esac
  local url="https://bin.ngrok.com/c/bNyj1mQVY4c/ngrok-v3-stable-linux-${arch}.tgz"
  echo "[lumenvault] Downloading ngrok (${arch}) to /tmp/ngrok..." >&2
  if curl -fsSL "$url" | tar -xz -C /tmp ngrok; then
    chmod +x /tmp/ngrok
    echo "/tmp/ngrok"
    return 0
  fi
  return 1
}

start_app_server() {
  echo "[lumenvault] Starting Rust server on 0.0.0.0:${PORT}..."
  "$BIN_PATH" >>/tmp/lumenvault.log 2>&1 &
  APP_PID=$!

  for _ in $(seq 1 40); do
    if ! kill -0 "$APP_PID" 2>/dev/null; then
      echo "[lumenvault] Server exited unexpectedly. Last log lines:" >&2
      tail -n 30 /tmp/lumenvault.log >&2 || true
      return 1
    fi
    if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
  done
}

start_tunnel() {
  PUBLIC_URL=""
  TUNNEL_PID=""
  TUNNEL_MODE="Local Only"

  local cf_proto_args=(--edge-ip-version 4)
  if [ -n "${http_proxy:-}${https_proxy:-}${HTTP_PROXY:-}${HTTPS_PROXY:-}" ]; then
    cf_proto_args+=(--protocol http2)
  fi

  [ "$DISABLE_TUNNEL" = "1" ] && return 0

  if [ -n "${CF_TUNNEL_TOKEN:-}" ]; then
    if CF_BIN="$(ensure_cloudflared)"; then
      echo "[lumenvault] Starting Cloudflare Named Tunnel..."
      "$CF_BIN" tunnel --no-autoupdate "${cf_proto_args[@]}" run --token "$CF_TUNNEL_TOKEN" >/tmp/tunnel.log 2>&1 &
      TUNNEL_PID=$!
      TUNNEL_MODE="Cloudflare Named Tunnel (Fixed Domain)"
      PUBLIC_URL="Check your Public Hostname in Cloudflare Zero Trust Dashboard"
    fi
  elif [ -n "${NGROK_AUTHTOKEN:-}" ]; then
    if NGROK_BIN="$(ensure_ngrok)"; then
      "$NGROK_BIN" config add-authtoken "$NGROK_AUTHTOKEN" >/tmp/tunnel.log 2>&1 || true
      if [ -n "${NGROK_DOMAIN:-}" ]; then
        echo "[lumenvault] Starting Ngrok Static Domain (${NGROK_DOMAIN})..."
        "$NGROK_BIN" http "http://127.0.0.1:${PORT}" --url="https://${NGROK_DOMAIN}" --log=/tmp/tunnel.log --log-format=logfmt >>/tmp/tunnel.log 2>&1 &
        TUNNEL_PID=$!
        TUNNEL_MODE="Ngrok Static Domain (Fixed Domain)"
        PUBLIC_URL="https://${NGROK_DOMAIN}"
      else
        echo "[lumenvault] Starting Ngrok Dynamic Tunnel..."
        "$NGROK_BIN" http "http://127.0.0.1:${PORT}" --log=/tmp/tunnel.log --log-format=logfmt >>/tmp/tunnel.log 2>&1 &
        TUNNEL_PID=$!
        TUNNEL_MODE="Ngrok Dynamic Tunnel"
        for _ in $(seq 1 25); do
          PUBLIC_URL="$(curl -fsS http://127.0.0.1:4040/api/tunnels 2>/dev/null | grep -oE 'https://[^"]+' | head -n 1 || true)"
          [ -n "$PUBLIC_URL" ] && break
          sleep 0.4
        done
      fi
    fi
  else
    if CF_BIN="$(ensure_cloudflared)"; then
      echo "[lumenvault] Opening Cloudflare Quick Tunnel -> http://127.0.0.1:${PORT}..."
      "$CF_BIN" tunnel --no-autoupdate "${cf_proto_args[@]}" --url "http://127.0.0.1:${PORT}" >/tmp/tunnel.log 2>&1 &
      TUNNEL_PID=$!
      TUNNEL_MODE="Cloudflare Quick Tunnel (Temporary Test URL)"
      for _ in $(seq 1 30); do
        if ! kill -0 "$TUNNEL_PID" 2>/dev/null; then
          break
        fi
        PUBLIC_URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/tunnel.log 2>/dev/null | grep -v '^https://api\.trycloudflare\.com$' | head -n 1 || true)"
        [ -n "$PUBLIC_URL" ] && break
        sleep 0.5
      done
    fi
  fi

  if [ -n "$TUNNEL_PID" ]; then
    sleep 1
    if ! kill -0 "$TUNNEL_PID" 2>/dev/null; then
      echo "[lumenvault] WARNING: Tunnel process exited! See /tmp/tunnel.log:" >&2
      tail -n 25 /tmp/tunnel.log >&2 || true
      TUNNEL_MODE="Tunnel Failed (See /tmp/tunnel.log)"
      PUBLIC_URL=""
      TUNNEL_PID=""
    fi
  fi
}

ensure_rust

if [ "$RELEASE_BUILD" = "1" ]; then
  echo "[lumenvault] Compiling release binary..."
  cargo build --release
  BIN_PATH="./target/release/lumen_vault_3d"
else
  echo "[lumenvault] Compiling debug binary..."
  cargo build
  BIN_PATH="./target/debug/lumen_vault_3d"
fi

echo "[lumenvault] Stopping previous instances..."
pkill -x lumen_vault_3d >/dev/null 2>&1 || true
pkill -f "cloudflared.*tunnel" >/dev/null 2>&1 || true
pkill -f "ngrok.*http" >/dev/null 2>&1 || true
sleep 0.4

start_app_server
start_tunnel

CODESPACE_PUBLIC_URL=""
if [ -n "${CODESPACE_NAME:-}" ]; then
  DOMAIN_SUFFIX="${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
  CODESPACE_PUBLIC_URL="https://${CODESPACE_NAME}-${PORT}.${DOMAIN_SUFFIX}"
  if command -v gh >/dev/null 2>&1; then
    gh codespace ports visibility "${PORT}:public" -c "$CODESPACE_NAME" >/dev/null 2>&1 || true
  fi
fi

echo ""
echo "================================================================"
echo " LumenVault 3D dang chay (Port :${PORT})"
echo "----------------------------------------------------------------"
echo " Che do Tunnel: ${TUNNEL_MODE}"
if [ -n "$PUBLIC_URL" ]; then
  echo " Link truy cap: ${PUBLIC_URL}"
fi
if [ -n "$CODESPACE_PUBLIC_URL" ]; then
  echo " Codespaces:    ${CODESPACE_PUBLIC_URL}"
fi
echo " Local URL:     http://127.0.0.1:${PORT}"
echo " Health API:    http://127.0.0.1:${PORT}/api/health"
echo " Watchdog:      AUTO_RESTART=${AUTO_RESTART}"
echo " Log server:    /tmp/lumenvault.log"
echo " Log tunnel:    /tmp/tunnel.log"
echo "================================================================"
echo ""

if [ "$AUTO_RESTART" != "1" ]; then
  wait "$APP_PID"
  exit 0
fi

# Watchdog loop keeps both Rust server and tunnel alive across transient drops
while [ "$STOP_REQUESTED" -eq 0 ]; do
  sleep 5
  [ "$STOP_REQUESTED" -eq 1 ] && break

  if ! kill -0 "$APP_PID" 2>/dev/null; then
    echo "[lumenvault][watchdog] Rust server stopped; restarting in 2s..." >&2
    sleep 2
    start_app_server || true
  fi

  if [ "$DISABLE_TUNNEL" != "1" ] && { [ -n "${CF_TUNNEL_TOKEN:-}" ] || [ -n "${NGROK_AUTHTOKEN:-}" ]; }; then
    if [ -z "$TUNNEL_PID" ] || ! kill -0 "$TUNNEL_PID" 2>/dev/null; then
      echo "[lumenvault][watchdog] Tunnel disconnected; reconnecting in 4s..." >&2
      sleep 4
      start_tunnel || true
    fi
  fi
done
