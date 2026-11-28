#!/usr/bin/env bash
# Crea el cluster kind "rollouts" e instala el controlador de Argo Rollouts.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PATH"

if ! kind get clusters | grep -qx rollouts; then
  kind create cluster --config kind-config.yaml
fi

kubectl create namespace argo-rollouts --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -n argo-rollouts \
  -f https://github.com/argoproj/argo-rollouts/releases/latest/download/install.yaml
kubectl -n argo-rollouts rollout status deployment/argo-rollouts --timeout=180s

kubectl get nodes
kubectl -n argo-rollouts get pods
