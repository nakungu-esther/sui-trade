#!/usr/bin/env bash
# Deploys reviewed images to one host with docker compose.
#
#   VERSION=<commit sha> SUITRADE_ENV_FILE=/etc/suitrade/suitrade.env infrastructure/deploy/deploy.sh
#
# Order: readiness (before migrate) → confirmation → migrate → readiness → start services.
# It stops at the first BLOCKED check. It never resets, drops or seeds a database.
set -euo pipefail

: "${VERSION:?Set VERSION to the image tag that passed CI}"
: "${SUITRADE_ENV_FILE:?Set SUITRADE_ENV_FILE to the environment file}"
COMPOSE=(docker compose -f "$(dirname "$0")/docker-compose.prod.yml" --env-file "$SUITRADE_ENV_FILE")
export VERSION SUITRADE_ENV_FILE

app_env="$(grep -E '^APP_ENV=' "$SUITRADE_ENV_FILE" | cut -d= -f2- || true)"
echo "Deploying ${VERSION} to APP_ENV=${app_env:-unset}"

"${COMPOSE[@]}" pull api worker web migrate

echo "== Readiness before migration"
"${COMPOSE[@]}" run --rm --no-deps api node dist/readiness.js --before-migrate

if [[ "$app_env" == "production" && "${CONFIRM:-}" != "$VERSION" ]]; then
  echo "Production deploy needs explicit confirmation. Re-run with CONFIRM=${VERSION} after reviewing the output above." >&2
  exit 1
fi

echo "== Database backup"
echo "Take or confirm a fresh managed-database snapshot now (see docs/DISASTER_RECOVERY.md)."
if [[ "$app_env" == "production" && "${BACKUP_CONFIRMED:-}" != "yes" ]]; then
  echo "Re-run with BACKUP_CONFIRMED=yes once the snapshot exists." >&2
  exit 1
fi

echo "== Migrations"
"${COMPOSE[@]}" --profile release run --rm migrate

echo "== Readiness after migration"
"${COMPOSE[@]}" run --rm --no-deps api node dist/readiness.js

echo "== Start"
"${COMPOSE[@]}" up -d api worker web
"${COMPOSE[@]}" ps
