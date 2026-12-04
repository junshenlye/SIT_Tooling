#!/usr/bin/env bash
# One command for the homelab:  deploy/rbs.sh build | mcp | <any rbs command>
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "Missing .env. Copy .env.example, fill it in, then chmod 600 .env" >&2; exit 1; }
RBS_UID="$(id -u)"; RBS_GID="$(id -g)"; export RBS_UID RBS_GID
mkdir -p deploy/data && chmod 700 deploy/data
compose=(docker compose -f deploy/compose.yaml)

case "${1:-}" in
  build) "${compose[@]}" build ;;
  mcp)   exec "${compose[@]}" run --rm -T rbs node mcp/server.js ;;
  *)     exec "${compose[@]}" run --rm -T rbs node cli/rbs.js "$@" ;;
esac
