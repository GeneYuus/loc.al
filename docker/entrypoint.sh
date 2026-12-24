#!/bin/sh
set -eu

# Map Jellyserve loc.al .env database password into PGPASSWORD when not explicitly set
if [ -z "${PGPASSWORD:-}" ]; then
  if [ -n "${LOC_AL_DB_PASSWORD:-}" ]; then
    export PGPASSWORD="${LOC_AL_DB_PASSWORD}"
  elif [ -n "${ARENA_DB_PASSWORD:-}" ]; then
    export PGPASSWORD="${ARENA_DB_PASSWORD}"
  fi
fi

export NODE_ENV="${NODE_ENV:-production}"
export PORT="${PORT:-3080}"
export HOSTNAME="${HOSTNAME:-0.0.0.0}"
export MEDIA_ROOT="${MEDIA_ROOT:-/data/media}"

mkdir -p "${MEDIA_ROOT}" 2>/dev/null || true
if [ ! -w "${MEDIA_ROOT}" ]; then
  echo "[loc.al] Warning: MEDIA_ROOT (${MEDIA_ROOT}) is not writable by uid $(id -u)." >&2
fi

# Startup secret hygiene check (warns loudly without breaking existing installs)
if [ -z "${SESSION_ENCRYPTION_KEY:-}" ]; then
  echo "[loc.al][SECURITY WARNING] SESSION_ENCRYPTION_KEY is unset. Generate a 32-byte hex key in your .env file to protect per-user Are.na credentials." >&2
fi
EFFECTIVE_DB_PASS="${LOC_AL_DB_PASSWORD:-${ARENA_DB_PASSWORD:-${PGPASSWORD:-}}}"
case "${EFFECTIVE_DB_PASS}" in
  *change_me_*)
    echo "[loc.al][SECURITY WARNING] Database password still contains a 'change_me_' placeholder. Replace LOC_AL_DB_PASSWORD with a strong random secret." >&2
    ;;
esac
EFFECTIVE_API_KEY="${LOCAL_API_KEY:-${LOCAL_NA_API_KEY:-}}"
case "${EFFECTIVE_API_KEY}" in
  *change_me_*)
    echo "[loc.al][SECURITY WARNING] LOCAL_API_KEY still contains a 'change_me_' placeholder and will be rejected in production. Set a strong random secret." >&2
    ;;
esac

WEB_PID=""
WORKER_PID=""
SHUTTING_DOWN=0

shutdown() {
  if [ "${SHUTTING_DOWN}" -eq 1 ]; then
    return
  fi
  SHUTTING_DOWN=1
  SIGNAL_NAME="${1:-SIGTERM}"
  echo "[loc.al] Received ${SIGNAL_NAME}; stopping web server and BullMQ worker..."

  if [ -n "${WEB_PID}" ] && kill -0 "${WEB_PID}" 2>/dev/null; then
    kill -TERM "${WEB_PID}" 2>/dev/null || true
  fi
  if [ -n "${WORKER_PID}" ] && kill -0 "${WORKER_PID}" 2>/dev/null; then
    kill -TERM "${WORKER_PID}" 2>/dev/null || true
  fi

  if [ -n "${WEB_PID}" ]; then
    wait "${WEB_PID}" 2>/dev/null || true
  fi
  if [ -n "${WORKER_PID}" ]; then
    wait "${WORKER_PID}" 2>/dev/null || true
  fi
  exit 0
}

trap 'shutdown SIGTERM' TERM
trap 'shutdown SIGINT' INT
trap 'shutdown SIGHUP' HUP
trap 'shutdown SIGQUIT' QUIT

echo "[loc.al] Running idempotent PostgreSQL 17 startup migration..."
MIGRATE_ATTEMPTS=0
MAX_MIGRATE_ATTEMPTS=15
until node /app/dist-runtime/migrate.cjs; do
  if [ "${SHUTTING_DOWN}" -eq 1 ]; then
    exit 0
  fi
  MIGRATE_ATTEMPTS=$((MIGRATE_ATTEMPTS + 1))
  if [ "${MIGRATE_ATTEMPTS}" -ge "${MAX_MIGRATE_ATTEMPTS}" ]; then
    echo "[loc.al] Database migration failed after ${MAX_MIGRATE_ATTEMPTS} attempts." >&2
    exit 1
  fi
  echo "[loc.al] Waiting for PostgreSQL (${MIGRATE_ATTEMPTS}/${MAX_MIGRATE_ATTEMPTS})..."
  sleep 2 &
  wait $! 2>/dev/null || true
done

echo "[loc.al] Starting BullMQ worker (arena-bridge)..."
node /app/dist-runtime/worker.mjs &
WORKER_PID=$!

echo "[loc.al] Starting Next.js standalone server on ${HOSTNAME}:${PORT}..."
echo "[loc.al] Target URL: ${APP_URL:-${BASE_URL:-http://localhost:${PORT}}} (health: http://127.0.0.1:${PORT}/api/health)"
node /app/server.js &
WEB_PID=$!

# Supervise both processes so Docker restarts the container if either exits unexpectedly
while true; do
  if ! kill -0 "${WEB_PID}" 2>/dev/null; then
    WEB_EXIT=0
    wait "${WEB_PID}" || WEB_EXIT=$?
    echo "[loc.al] Web server exited unexpectedly (code ${WEB_EXIT}); stopping worker..." >&2
    if kill -0 "${WORKER_PID}" 2>/dev/null; then
      kill -TERM "${WORKER_PID}" 2>/dev/null || true
      wait "${WORKER_PID}" 2>/dev/null || true
    fi
    exit "${WEB_EXIT}"
  fi

  if ! kill -0 "${WORKER_PID}" 2>/dev/null; then
    WORKER_EXIT=0
    wait "${WORKER_PID}" || WORKER_EXIT=$?
    echo "[loc.al] BullMQ worker exited unexpectedly (code ${WORKER_EXIT}); stopping web server..." >&2
    if kill -0 "${WEB_PID}" 2>/dev/null; then
      kill -TERM "${WEB_PID}" 2>/dev/null || true
      wait "${WEB_PID}" 2>/dev/null || true
    fi
    exit "${WORKER_EXIT}"
  fi

  sleep 1 &
  wait $! 2>/dev/null || true
done
