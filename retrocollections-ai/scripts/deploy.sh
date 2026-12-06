#!/usr/bin/env bash
# Releases retrocollections-ai to the Raspberry Pi.
#
#   ./scripts/deploy.sh                 build and start the committed version
#   ./scripts/deploy.sh --allow-dirty   also ship uncommitted changes (marked "-dirty")
#   ./scripts/deploy.sh --rollback      go back to the image that ran before the last deploy
#   ./scripts/deploy.sh --status        show /health and the container state
#   ./scripts/deploy.sh --renew-claude-token
#                                       renew the yearly Claude token on the Pi
#
# Env: PI_HOST (default talex@rasp-pi4.local), PI_DIR (default docker/retrocollections-ai,
# relative to the Pi user's home).
set -euo pipefail

PI_HOST="${PI_HOST:-talex@rasp-pi4.local}"
PI_DIR="${PI_DIR:-docker/retrocollections-ai}"
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MODE="deploy"
ALLOW_DIRTY=0

for arg in "$@"; do
  case "$arg" in
    --allow-dirty) ALLOW_DIRTY=1 ;;
    --rollback) MODE="rollback" ;;
    --status) MODE="status" ;;
    --renew-claude-token) MODE="renew" ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

remote() { ssh -o ConnectTimeout=10 "$PI_HOST" "$@"; }

wait_for_health() {
  echo "Waiting for /health..."
  for _ in $(seq 1 45); do
    if out=$(remote "curl -fsS http://127.0.0.1:5057/health" 2>/dev/null); then
      echo "$out"
      return 0
    fi
    sleep 2
  done
  echo "The service did not answer /health. Logs:" >&2
  remote "cd $PI_DIR && docker compose logs --tail 60" >&2 || true
  return 1
}

if [[ "$MODE" == "status" ]]; then
  remote "cd $PI_DIR && docker compose ps && curl -fsS http://127.0.0.1:5057/health && echo"
  exit 0
fi

if [[ "$MODE" == "renew" ]]; then
  # Interactive: the script on the Pi prints a link and waits for the code.
  scp -q "$APP_DIR/scripts/renew-claude-token.sh" "$PI_HOST:$PI_DIR/renew-claude-token.sh"
  exec ssh -t "$PI_HOST" "$PI_DIR/renew-claude-token.sh"
fi

if [[ "$MODE" == "rollback" ]]; then
  remote "docker image inspect retrocollections-ai:previous >/dev/null" \
    || { echo "No previous image to roll back to." >&2; exit 1; }
  remote "docker tag retrocollections-ai:previous retrocollections-ai:current && cd $PI_DIR && docker compose up -d --no-build"
  wait_for_health
  exit 0
fi

# --- Version -------------------------------------------------------------
cd "$APP_DIR"
VERSION="$(node -p "require('./package.json').version")"
COMMIT="$(git rev-parse --short HEAD)"
if [[ -n "$(git status --porcelain -- .)" ]]; then
  if [[ "$ALLOW_DIRTY" != 1 ]]; then
    echo "retrocollections-ai has uncommitted changes. Commit them, or use --allow-dirty." >&2
    git status --short -- .
    exit 1
  fi
  COMMIT="${COMMIT}-dirty"
fi
BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "Deploying retrocollections-ai $VERSION ($COMMIT) to $PI_HOST:~/$PI_DIR"

# --- First install checks ------------------------------------------------
remote "mkdir -p $PI_DIR/app $PI_DIR/data $PI_DIR/secrets && chmod 700 $PI_DIR/secrets"
if ! remote "test -f $PI_DIR/.env"; then
  scp -q .env.example "$PI_HOST:$PI_DIR/.env"
  echo "Created ~/$PI_DIR/.env from .env.example: set APP_ENV and USER_UID there, then run this again." >&2
  exit 1
fi
if ! remote "test -f $PI_DIR/secrets/claude.env"; then
  echo "Missing ~/$PI_DIR/secrets/claude.env with CLAUDE_CODE_OAUTH_TOKEN (see README, 'Install')." >&2
  exit 1
fi

# --- Ship sources and build on the Pi --------------------------------------
rsync -az --delete \
  --exclude node_modules --exclude server/dist --exclude ui/dist \
  --exclude data --exclude secrets --exclude .env \
  "$APP_DIR/" "$PI_HOST:$PI_DIR/app/"
scp -q deploy/docker-compose.yml "$PI_HOST:$PI_DIR/docker-compose.yml"
scp -q scripts/renew-claude-token.sh "$PI_HOST:$PI_DIR/renew-claude-token.sh"

remote "cd $PI_DIR \
  && (docker image inspect retrocollections-ai:current >/dev/null 2>&1 \
      && docker tag retrocollections-ai:current retrocollections-ai:previous || true) \
  && APP_VERSION='$VERSION' GIT_COMMIT='$COMMIT' BUILD_DATE='$BUILD_DATE' docker compose build \
  && docker compose up -d \
  && docker image prune -f >/dev/null \
  && docker builder prune -af --filter until=72h >/dev/null"

wait_for_health
echo "Open http://192.168.178.43:5057"
