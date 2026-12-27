#!/usr/bin/env bash
# Starts a local kind cluster and runs two backends, MongoDB and Redis in it. Safe to run again,
# for example after a code change. Uses mock providers only.
set -euo pipefail
cd "$(dirname "$0")/../.."
source deploy/k8s/lib.sh

if ! grep -qx "$CLUSTER" <<<"$(kind get clusters 2>/dev/null)"; then
  kind create cluster --name "$CLUSTER" --config deploy/k8s/kind.yaml --wait 120s
fi

# A tag per image: with a fixed tag, Kubernetes would not notice that the image has changed.
id=$(docker build --quiet backend)
image=llm-obs-backend:${id:7:12}
docker tag "$id" "$image"
kind load docker-image --name "$CLUSTER" "$image"

k apply -f deploy/k8s/namespace.yaml
if ! k get secret backend-keys >/dev/null 2>&1; then
  # Through stdin, because arguments are visible to every process on this machine.
  k create secret generic backend-keys --from-env-file=/dev/stdin <<EOF
API_KEY=$(openssl rand -hex 24)
ADMIN_API_KEY=$(openssl rand -hex 24)
EOF
fi

kubectl kustomize deploy/k8s | sed "s|image: llm-obs-backend:dev|image: $image|" | k apply -f -
k rollout status statefulset/mongo --timeout 180s
k rollout status deployment/redis --timeout 120s
k rollout status deployment/backend --timeout 180s
k get pods
echo "The API is at $URL. Delete everything with: kind delete cluster --name $CLUSTER"
