#!/usr/bin/env bash
# Runs as root on the instance, sent by deploy.sh. Safe to run again.
set -euo pipefail
: "${AWS_REGION:?}" "${REGISTRY:?}" "${TAG:?}" "${COMPOSE_FILE_BASE64:?}"
export AWS_DEFAULT_REGION=$AWS_REGION

# Amazon Linux packages Docker but not the Compose plugin.
COMPOSE_VERSION=v5.8.1
COMPOSE_SHA256=e169103deb35aa6633a78eca0a2a0658275d573dd689a33c839c71badfa00cce

echo "installing Docker"
# Errors go to stderr. The package list would fill the limited output that Run Command keeps.
dnf install -y -q docker >/dev/null
systemctl enable --now docker

plugin=/usr/local/lib/docker/cli-plugins/docker-compose
if ! echo "$COMPOSE_SHA256  $plugin" | sha256sum --check --status 2>/dev/null; then
  echo "installing Docker Compose $COMPOSE_VERSION"
  mkdir -p "$(dirname "$plugin")"
  curl -fsSL --retry 3 -o /tmp/docker-compose \
    "https://github.com/docker/compose/releases/download/$COMPOSE_VERSION/docker-compose-linux-aarch64"
  # Checked before it is installed: this file runs as root.
  echo "$COMPOSE_SHA256  /tmp/docker-compose" | sha256sum --check --quiet
  install -m 755 /tmp/docker-compose "$plugin"
fi

mkdir -p /opt/llm-obs
cd /opt/llm-obs
echo "$COMPOSE_FILE_BASE64" | base64 -d >compose.yaml

parameter() {
  aws ssm get-parameter --with-decryption --name "/llm-obs/demo/$1" --query Parameter.Value --output text
}
# Assigned first, because a failure inside the block below would not stop the script.
api_key=$(parameter api-key)
admin_api_key=$(parameter admin-api-key)
(
  # In a subshell, so that only this file is created as readable by root alone.
  umask 077
  rm -f .env
  cat >.env <<EOF
AWS_REGION=$AWS_REGION
BACKEND_IMAGE=$REGISTRY/llm-obs-demo/backend:$TAG
FRONTEND_IMAGE=$REGISTRY/llm-obs-demo/frontend:$TAG
API_KEY=$api_key
ADMIN_API_KEY=$admin_api_key
EOF
)

echo "starting the stack"
aws ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null 2>&1
docker compose pull --quiet
docker logout "$REGISTRY" >/dev/null
docker compose up -d --wait --wait-timeout 300 --quiet-pull 2>&1 | tail -n 5
docker compose exec -T backend node dist/scripts/seed-demo.js </dev/null
docker compose ps --format '{{.Service}}: {{.Status}}'
