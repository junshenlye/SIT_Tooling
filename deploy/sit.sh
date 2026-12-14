#!/usr/bin/env bash
# deploy/sit.sh setup | up | down | logs | status
set -euo pipefail
cd "$(dirname "$0")"
umask 077

setup() {
  mkdir -p secrets data/rbs data/xsite/snapshot
  for name in sit tunnel access rbs-bot xsite-bot; do
    [ -f "secrets/$name.env" ] || cp "secrets/$name.env.example" "secrets/$name.env"
  done
  # Made once. They let the containers trust each other; you never need to type them.
  [ -f secrets/tokens.env ] || printf 'RBS_TOKEN=%s\nXSITE_TOKEN=%s\n' "$(openssl rand -hex 32)" \
    "$(openssl rand -hex 32)" > secrets/tokens.env
  [ -f data/rbs/book-token ] || openssl rand -hex 32 > data/rbs/book-token
  [ -f data/xsite/owner-token ] || openssl rand -hex 32 > data/xsite/owner-token
  chmod 600 secrets/*.env
}

compose() {
  local args=(-f compose.yaml) bot
  # A bot is started only once its token has been filled in.
  for bot in rbs-bot xsite-bot; do
    if grep -q '^TELEGRAM_BOT_TOKEN=.' "secrets/$bot.env" 2>/dev/null; then args+=(--profile "$bot"); fi
  done
  SIT_UID="$(id -u)" SIT_GID="$(id -g)" docker compose "${args[@]}" "$@"
}

case "${1:-}" in
  setup)  setup; echo "Now fill in the files in $(pwd)/secrets, then: $0 up" ;;
  up)     setup; compose up -d --build --remove-orphans ;;
  down)   compose down ;;
  logs)   compose logs --tail 100 "${@:2}" ;;
  status) compose ps ;;
  *)      echo "Usage: $0 setup | up | down | logs [service] | status"; exit 1 ;;
esac
