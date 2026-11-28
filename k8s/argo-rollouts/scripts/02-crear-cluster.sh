#!/usr/bin/env bash
# Crea el cluster kind "rollouts" e instala el controlador de Argo Rollouts.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PATH"

if ! kind get clusters | grep -qx rollouts; then
  kind create cluster --config kind-config.yaml
fi

kubectl create namespace argo-rollouts --dry-run=client -o yaml | kubectl apply -f -
# --server-side: los CRD de Argo Rollouts superan el limite de 262144 bytes
# de la anotacion que usa el apply normal ("metadata.annotations: Too long").
kubectl apply --server-side --force-conflicts -n argo-rollouts \
  -f https://github.com/argoproj/argo-rollouts/releases/latest/download/install.yaml
kubectl -n argo-rollouts rollout status deployment/argo-rollouts --timeout=180s

kubectl get nodes
kubectl -n argo-rollouts get pods
