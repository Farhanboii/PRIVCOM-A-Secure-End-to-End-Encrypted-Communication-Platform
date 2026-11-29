#!/usr/bin/env bash
# Runs PrivCom so people on other devices and networks can use it, through a
# Cloudflare quick tunnel with a temporary https://*.trycloudflare.com address.
#
#   Browser --https--> Cloudflare --> cloudflared --> Vite preview :4173 --> backend :4000
#
# Anyone who has the address can open the app and sign up. Press Ctrl+C to stop
# everything, and the address stops working.
#
# Needs: cloudflared, Docker (with the privcom-pg container), backend/.env, and
# nothing else using ports 4000 or 4173.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
LOG_DIR=$(mktemp -d)
PREVIEW_PORT=4173
pids=()

# Each service runs in its own process group, so stopping it also stops the
# processes it started (npm starts node, npx starts vite).
start() {
  local name=$1 cmd=$2
  setsid bash -c "$cmd 2>&1 | sed -u 's/^/[$name] /'" &
  pids+=($!)
}

cleanup() {
  trap - EXIT INT TERM
  echo
  echo "Stopping..."
  for pid in "${pids[@]}"; do kill -- "-$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$LOG_DIR"
}
trap cleanup EXIT INT TERM

for port in 4000 "$PREVIEW_PORT"; do
  if ss -ltn "sport = :$port" | grep -q LISTEN; then
    echo "Port $port is already in use. Stop whatever runs there (for example the backend dev server) and try again."
    exit 1
  fi
done

command -v cloudflared >/dev/null || { echo "cloudflared is not installed."; exit 1; }

echo "Starting the database..."
docker start privcom-pg >/dev/null

echo "Building the frontend in tunnel mode..."
(cd "$ROOT/frontend" && npx tsc -b && npx vite build --mode tunnel --logLevel warn)

echo "Opening the tunnel..."
setsid cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PREVIEW_PORT" >"$LOG_DIR/cloudflared.log" 2>&1 &
pids+=($!)
url=""
for _ in $(seq 1 30); do
  # The log also mentions api.trycloudflare.com, Cloudflare's own service, so skip it.
  url=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG_DIR/cloudflared.log" | grep -v '^https://api\.' | head -1 || true)
  [[ -n $url ]] && break
  sleep 1
done
if [[ -z $url ]]; then
  echo "cloudflared did not report an address. Its log:"
  cat "$LOG_DIR/cloudflared.log"
  exit 1
fi

echo "Starting the backend..."
# These override backend/.env for this run only. The tunnel address changes every
# run, so it is added here instead of being written to .env.
# TRUST_PROXY=2: cloudflared and the Vite proxy each add an X-Forwarded-For entry.
export CLIENT_ORIGIN="http://localhost:5173,http://127.0.0.1:5173,http://localhost:$PREVIEW_PORT,http://127.0.0.1:$PREVIEW_PORT,$url"
export TRUST_PROXY=2
start backend "cd '$ROOT/backend' && npm run dev"

echo "Starting the web server..."
start web "cd '$ROOT/frontend' && npx vite preview --mode tunnel --host 127.0.0.1 --port $PREVIEW_PORT --strictPort"

for _ in $(seq 1 30); do
  curl -sf "http://127.0.0.1:$PREVIEW_PORT/api/health" >/dev/null 2>&1 && break
  sleep 1
done

cat <<MSG

PrivCom is reachable at:

    $url

Send this address to the other person. On this machine you can use it too,
or http://localhost:$PREVIEW_PORT. Press Ctrl+C to stop.

MSG
wait
