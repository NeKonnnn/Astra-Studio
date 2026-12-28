#!/bin/sh
# Start AstraStudio: Docker engine (if needed), compose stack, then the UI.
set -e

ROOT="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

step() { printf "==> %s\n" "$*"; }
ok() { printf "[ok] %s\n" "$*"; }
warn() { printf "[warn] %s\n" "$*"; }
die() { printf "[error] %s\n" "$*" >&2; exit 1; }

env_val() {
  key="$1"
  default="$2"
  if [ -f .env ]; then
    val="$(awk -F= -v k="$key" '$1==k {sub(/^[^=]*=/,""); print; exit}' .env | tr -d '\r' | sed 's/^["'\'']//;s/["'\'']$//')"
    if [ -n "$val" ]; then
      printf "%s" "$val"
      return
    fi
  fi
  printf "%s" "$default"
}

if [ "${1:-}" = "--install-shortcut" ]; then
  exec sh "$ROOT/scripts/install-shortcut.sh"
fi

if [ ! -f docker-compose.yml ]; then
  die "docker-compose.yml not found in $ROOT"
fi

if ! docker info >/dev/null 2>&1; then
  step "Starting Docker"
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user start docker >/dev/null 2>&1 || sudo systemctl start docker >/dev/null 2>&1 || true
  fi
  i=0
  while [ "$i" -lt 60 ]; do
    if docker info >/dev/null 2>&1; then
      break
    fi
    i=$((i + 1))
    sleep 2
  done
fi
docker info >/dev/null 2>&1 || die "Docker is not running"
ok "Docker engine is ready"

if docker compose version >/dev/null 2>&1; then
  COMPOSE="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE="docker-compose"
else
  die "docker compose is required"
fi

FILES=""
PROFILES=""
PROJECT=""

if [ -f data/astra-launch.json ] && command -v python3 >/dev/null 2>&1; then
  eval "$(python3 - <<'PY'
import json
from pathlib import Path
p = Path("data/astra-launch.json")
data = json.loads(p.read_text(encoding="utf-8"))
files = " ".join(f"-f {name}" for name in data.get("compose_files") or [] if Path(name).is_file())
profiles = " ".join(f"--profile {name}" for name in data.get("profiles") or [] if name)
project = data.get("project") or ""
print(f'FILES="{files}"')
print(f'PROFILES="{profiles}"')
print(f'PROJECT="{project}"')
PY
)"
fi

if [ -z "$FILES" ]; then
  BACKEND_ID="$(docker ps --filter "label=com.docker.compose.service=astrachat-backend" --format "{{.ID}}" | head -n 1)"
  if [ -z "$BACKEND_ID" ]; then
    BACKEND_ID="$(docker ps -a --filter "label=com.docker.compose.service=astrachat-backend" --format "{{.ID}}" | head -n 1)"
  fi
  if [ -n "$BACKEND_ID" ]; then
    PROJECT="$(docker inspect "$BACKEND_ID" --format '{{index .Config.Labels "com.docker.compose.project"}}' 2>/dev/null || true)"
    CONFIG_FILES="$(docker inspect "$BACKEND_ID" --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' 2>/dev/null || true)"
    OLDIFS=$IFS
    IFS=,
    for f in $CONFIG_FILES; do
      f="$(printf "%s" "$f" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
      if [ -n "$f" ] && [ -f "$f" ]; then
        FILES="$FILES -f $f"
      fi
    done
    IFS=$OLDIFS
    if [ -n "$PROJECT" ]; then
      SERVICES="$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Label "com.docker.compose.service"}}')"
    else
      SERVICES="$(docker ps -a --format '{{.Label "com.docker.compose.service"}}')"
    fi
    echo "$SERVICES" | grep -qx "stt-service" && PROFILES="$PROFILES --profile speech"
    echo "$SERVICES" | grep -qx "comfyui" && PROFILES="$PROFILES --profile vision"
  fi
fi

if [ -z "$FILES" ]; then
  FILES="-f docker-compose.yml"
  VARIANT="$(env_val ASTRA_LLM_VARIANT "")"
  if [ "$VARIANT" = "cpu" ]; then
    FILES="$FILES -f docker-compose.cpu.yml"
  elif [ "$VARIANT" = "cuda" ] || [ "$VARIANT" = "gpu" ]; then
    FILES="$FILES -f docker-compose.gpu.yml"
  elif command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi >/dev/null 2>&1; then
    FILES="$FILES -f docker-compose.gpu.yml"
  else
    FILES="$FILES -f docker-compose.cpu.yml"
  fi
  BACKEND_IMAGE=""
  if [ -n "${BACKEND_ID:-}" ]; then
    BACKEND_IMAGE="$(docker inspect "$BACKEND_ID" --format '{{.Config.Image}}' 2>/dev/null || true)"
  fi
  case "$BACKEND_IMAGE" in
    ghcr.io/*/astrastudio-backend*)
      [ -f docker-compose.release.yml ] && FILES="$FILES -f docker-compose.release.yml"
      ;;
  esac
fi

if [ -z "$PROFILES" ]; then
  PROFILE="$(env_val ASTRA_PROFILE full)"
  if [ "$PROFILE" != "minimal" ]; then
    PROFILES="--profile speech --profile vision"
  fi
fi

PROJECT_ARGS=""
if [ -n "$PROJECT" ]; then
  PROJECT_ARGS="-p $PROJECT"
fi

step "Starting services"
# shellcheck disable=SC2086
if ! $COMPOSE $PROJECT_ARGS $FILES $PROFILES up -d --pull never; then
  warn "Local images are missing, pulling and starting"
  # shellcheck disable=SC2086
  $COMPOSE $PROJECT_ARGS $FILES $PROFILES up -d
fi
ok "Containers started"

UI_PORT="$(env_val FRONTEND_PORT 3000)"
UI_URL="http://localhost:${UI_PORT}"
step "Waiting for UI at $UI_URL"
i=0
ready=0
while [ "$i" -lt 90 ]; do
  if curl -fsS "$UI_URL" >/dev/null 2>&1 || curl -fsS "http://127.0.0.1:8000/health" >/dev/null 2>&1; then
    ready=1
    break
  fi
  i=$((i + 1))
  sleep 2
done
if [ "$ready" = "1" ]; then
  ok "AstraStudio is ready"
else
  warn "UI is not responding yet. Opening the browser anyway."
fi

if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$UI_URL" >/dev/null 2>&1 || true
elif command -v open >/dev/null 2>&1; then
  open "$UI_URL" >/dev/null 2>&1 || true
fi

printf "\n Open: %s\n\n" "$UI_URL"
