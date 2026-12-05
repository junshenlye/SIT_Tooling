#!/usr/bin/env bash
# On the homelab:  deploy/rbs.sh up | down | logs | <any rbs command>
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "Missing .env. Copy .env.example, fill it in, then chmod 600 .env" >&2; exit 1; }
RBS_UID="$(id -u)"; RBS_GID="$(id -g)"; export RBS_UID RBS_GID
mkdir -p deploy/data && chmod 700 deploy/data
# Made here so that it exists as a file before the bot's container mounts it.
[ -f deploy/data/book-token ] || (umask 077 && openssl rand -hex 32 > deploy/data/book-token)
compose=(docker compose -f deploy/compose.yaml)
[ -f telegram.env ] && compose+=(--profile telegram)

case "${1:-}" in
  up)    "${compose[@]}" up -d --build ;;
  down)  "${compose[@]}" down ;;
  logs)  "${compose[@]}" logs --tail 100 ;;
  *)     exec "${compose[@]}" exec -T server node cli/rbs.js "$@" ;;
esac
