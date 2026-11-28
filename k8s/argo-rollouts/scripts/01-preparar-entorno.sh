#!/usr/bin/env bash
# Instala kind, kubectl y el plugin kubectl-argo-rollouts (Linux x86_64, p. ej.
# GitHub Codespaces). Idempotente: si una herramienta ya esta, no la reinstala.
set -euo pipefail

BIN="${HOME}/.local/bin"
mkdir -p "$BIN"
export PATH="$BIN:$PATH"

if ! command -v kind >/dev/null; then
  echo ">> Instalando kind"
  curl -fsSLo "$BIN/kind" https://kind.sigs.k8s.io/dl/v0.24.0/kind-linux-amd64
  chmod +x "$BIN/kind"
fi

if ! command -v kubectl >/dev/null; then
  echo ">> Instalando kubectl"
  ver="$(curl -fsSL https://dl.k8s.io/release/stable.txt)"
  curl -fsSLo "$BIN/kubectl" "https://dl.k8s.io/release/${ver}/bin/linux/amd64/kubectl"
  chmod +x "$BIN/kubectl"
fi

if ! command -v kubectl-argo-rollouts >/dev/null; then
  echo ">> Instalando el plugin kubectl-argo-rollouts"
  curl -fsSLo "$BIN/kubectl-argo-rollouts" \
    https://github.com/argoproj/argo-rollouts/releases/latest/download/kubectl-argo-rollouts-linux-amd64
  chmod +x "$BIN/kubectl-argo-rollouts"
fi

docker info >/dev/null || { echo "Docker no responde: este taller necesita Docker." >&2; exit 1; }

kind version
kubectl version --client
kubectl argo rollouts version
echo
echo "Listo. Si 'kind' no se encuentra en una terminal nueva, ejecuta:"
echo "  export PATH=\"\$HOME/.local/bin:\$PATH\""
