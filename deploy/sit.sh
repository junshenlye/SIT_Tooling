#!/usr/bin/env bash
# deploy/sit.sh setup [person] | up | down | logs | status
set -euo pipefail
cd "$(dirname "$0")"
umask 077

# Each person's copy is its own Compose project. `setup alex` saves "sit-alex" in the file `name`.
project() { if [ -f name ]; then cat name; else echo sit; fi; }

containers_in() {
  docker ps -a --filter "label=com.docker.compose.project=$1" \
    --format '{{.Label "com.docker.compose.project.working_dir"}}' | sort -u
}

set_person() {
  [[ "$1" =~ ^[a-z0-9][a-z0-9-]*$ ]] || { echo "A name is lowercase letters, numbers and dashes, like: alex"; exit 1; }
  local new="sit-$1" old; old="$(project)"
  [ "$new" = "$old" ] && return
  # Renaming a running copy would leave its old containers behind, with the same bot and tunnel.
  if containers_in "$old" | grep -qxF "$(pwd -P)"; then
    echo "This folder is running as $old. Run '$0 down' first, then set the name."; exit 1
  fi
  echo "$new" > name
}

setup() {
  mkdir -p secrets data/rbs data/xsite/snapshot data/deployer
  for name in sit tunnel access rbs-bot; do
    [ -f "secrets/$name.env" ] || cp "secrets/$name.env.example" "secrets/$name.env"
  done
  # Made once. They let the containers trust each other; you never need to type them.
  [ -f secrets/tokens.env ] || printf 'RBS_TOKEN=%s\nXSITE_TOKEN=%s\n' "$(openssl rand -hex 32)" \
    "$(openssl rand -hex 32)" > secrets/tokens.env
  # Only the router and the two bots get this one: it lets a message pass as coming from you.
  [ -f secrets/router.env ] || printf 'ROUTER_SECRET=%s\n' "$(openssl rand -hex 32)" > secrets/router.env
  # Lets only the hub ask the deployer to run. The deployer stays off until DEPLOY_DIR is filled in.
  [ -f secrets/deploy.env ] || { printf 'DEPLOY_TOKEN=%s\n' "$(openssl rand -hex 32)"
    cat secrets/deploy.env.example; } > secrets/deploy.env
  [ -f data/rbs/book-token ] || openssl rand -hex 32 > data/rbs/book-token
  [ -f data/xsite/owner-token ] || openssl rand -hex 32 > data/xsite/owner-token
  chmod 600 secrets/*.env
}

compose() {
  local name dir; name="$(project)"
  # Never touch containers that another folder started under this name: they are someone else's.
  dir="$(containers_in "$name" | grep -vxF "$(pwd -P)" || true)"
  if [ -n "$dir" ]; then
    echo "$name is already running from $dir."
    echo "Give this copy its own name first, for example: $0 setup alex"; exit 1
  fi
  local args=(-p "$name" -f compose.yaml)
  # The bot is started only once its token has been filled in.
  if grep -q '^TELEGRAM_BOT_TOKEN=.' secrets/rbs-bot.env 2>/dev/null; then args+=(--profile bot); fi
  # The deployer is started only once an app's folder has been filled in.
  local deploy_dir; deploy_dir="$(sed -n 's/^DEPLOY_DIR=//p' secrets/deploy.env 2>/dev/null | tail -1)"
  if [ -n "$deploy_dir" ]; then
    [[ "$deploy_dir" =~ ^/[A-Za-z0-9._/-]+$ ]] || { echo "DEPLOY_DIR must be an absolute path, like /srv/apps/myapp"; exit 1; }
    if [ -d "$deploy_dir/.git" ]; then args+=(--profile deploy)
    else echo "DEPLOY_DIR ($deploy_dir) is not a git clone, so the deployer is not started."; deploy_dir=""; fi
  fi
  DEPLOY_DIR="$deploy_dir" DOCKER_GID="$(stat -c %g /var/run/docker.sock 2>/dev/null || echo 999)" \
    SIT_UID="$(id -u)" SIT_GID="$(id -g)" docker compose "${args[@]}" "$@"
}

case "${1:-}" in
  setup)  [ -z "${2:-}" ] || set_person "$2"
          setup; echo "Now fill in the files in $(pwd)/secrets, then: $0 up" ;;
  up)     setup; compose up -d --build --remove-orphans ;;
  down)   compose down ;;
  logs)   compose logs --tail 100 "${@:2}" ;;
  status) compose ps ;;
  *)      echo "Usage: $0 setup [person] | up | down | logs [service] | status"; exit 1 ;;
esac
