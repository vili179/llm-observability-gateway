#!/usr/bin/env bash
# Runs the AWS Compose file on this machine and applies the same seed and smoke test as deploy.sh.
# Removes everything it created, also after a failure.
set -euo pipefail
cd "$(dirname "$0")/../.."

export COMPOSE_PROJECT_NAME=llm-obs-aws-check
export AWS_REGION=unused
export BACKEND_IMAGE=llm-obs-aws-check/backend:local FRONTEND_IMAGE=llm-obs-aws-check/frontend:local
API_KEY=$(openssl rand -hex 24)
ADMIN_API_KEY=$(openssl rand -hex 24)
export API_KEY ADMIN_API_KEY
compose() { docker compose -f deploy/compose.aws.yaml -f deploy/test/compose.local.yaml "$@"; }

cleanup() {
  compose down --volumes --timeout 10 >/dev/null 2>&1 || true
  docker image rm "$BACKEND_IMAGE" "$FRONTEND_IMAGE" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker build --quiet --platform linux/arm64 -t "$BACKEND_IMAGE" backend
docker build --quiet --platform linux/arm64 -t "$FRONTEND_IMAGE" frontend
compose up -d --wait --wait-timeout 180
compose exec -T backend node dist/scripts/seed-demo.js </dev/null
compose exec -T backend node dist/scripts/seed-demo.js </dev/null
deploy/smoke.sh http://127.0.0.1:18080
docker stats --no-stream --format '{{.Name}}: {{.MemUsage}}' | grep "$COMPOSE_PROJECT_NAME"
