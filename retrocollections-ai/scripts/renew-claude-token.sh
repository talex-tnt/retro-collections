#!/usr/bin/env bash
# Renews the Claude token used by retrocollections-ai (it lasts one year).
# The easiest way is the "Renew Claude token" button in the page; this script
# is the terminal alternative.
#
# Run it on the Raspberry Pi:   ~/docker/retrocollections-ai/renew-claude-token.sh
# or from the Mac:              ./scripts/deploy.sh --renew-claude-token
#
# It runs `claude setup-token` (open the link it prints, sign in with the
# Claude account, paste the code back), saves the new token in
# secrets/claude.env and restarts the container. The token never leaves the Pi.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
SECRETS="$DIR/secrets"
TARGET="$SECRETS/claude.env"
CLAUDE_BIN="${CLAUDE_BIN:-$(command -v claude || echo "$HOME/.local/bin/claude")}"

if [[ ! -x "$CLAUDE_BIN" ]]; then
  echo "Claude Code is not installed on this machine. Install it with:" >&2
  echo "  curl -fsSL https://claude.ai/install.sh | bash" >&2
  exit 1
fi

mkdir -p "$SECRETS"
chmod 700 "$SECRETS"
LOG="$(mktemp "$SECRETS/.setup-token.XXXXXX")"
trap 'rm -f "$LOG"' EXIT

echo "1. Open the link below in a browser and sign in with your Claude account."
echo "2. Paste the code back here."
echo

# `script` keeps the command interactive while saving its output, so the token
# can be picked up without copying it by hand. The wide terminal keeps it on
# one line.
if command -v script >/dev/null; then
  script -q -e -c "stty cols 500 2>/dev/null; '$CLAUDE_BIN' setup-token" "$LOG" || true
else
  "$CLAUDE_BIN" setup-token || true
fi

TOKEN="$(sed 's/\x1b\[[0-9;?]*[A-Za-z]//g' "$LOG" 2>/dev/null | grep -oE 'sk-ant-oat01-[A-Za-z0-9_-]+' | tail -1 || true)"
if [[ -z "$TOKEN" ]]; then
  echo
  read -rsp "Paste the token printed above (starts with sk-ant-oat01-, hidden): " TOKEN
  echo
  TOKEN="$(echo "$TOKEN" | tr -d '[:space:]')"
fi
if [[ ! "$TOKEN" =~ ^sk-ant-oat01-[A-Za-z0-9_-]{20,}$ ]]; then
  echo "That doesn't look like a Claude token; nothing was changed." >&2
  exit 1
fi

[[ -f "$TARGET" ]] && cp -p "$TARGET" "$TARGET.bak"
umask 077
TMP="$(mktemp "$SECRETS/.claude.env.XXXXXX")"
{
  echo "CLAUDE_CODE_OAUTH_TOKEN=$TOKEN"
  echo "CLAUDE_TOKEN_CREATED=$(date -u +%Y-%m-%d)"
} > "$TMP"
chmod 600 "$TMP"
mv "$TMP" "$TARGET"
# A token renewed from the page (data/auth/) would take precedence: drop it.
rm -f "$DIR/data/auth/claude-token.json"
echo "Saved the new token in $TARGET (the old one is in claude.env.bak)."

if [[ -f "$DIR/docker-compose.yml" ]]; then
  echo "Restarting retrocollections-ai..."
  (cd "$DIR" && docker compose up -d --force-recreate >/dev/null)
  for _ in $(seq 1 30); do
    if curl -fsS http://127.0.0.1:5057/health >/dev/null 2>&1; then
      echo "Done. The new token is valid until about $(date -d '+365 days' +%Y-%m-%d 2>/dev/null || echo 'one year from now')."
      exit 0
    fi
    sleep 2
  done
  echo "The service did not come back; check: cd $DIR && docker compose logs --tail 50" >&2
  exit 1
fi
