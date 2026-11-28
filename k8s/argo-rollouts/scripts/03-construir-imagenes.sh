#!/usr/bin/env bash
# Construye las tres versiones del frontend y las carga en el cluster kind:
#   v1        azul   -> version estable inicial
#   v2        verde  -> version nueva y sana
#   v3-falla  rojo   -> version con falla simulada (/version.json = 500)
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../../.." && pwd)"
export PATH="$HOME/.local/bin:$PATH"
DF="$RAIZ/k8s/argo-rollouts/imagen/Dockerfile"

construir() {  # tag color falla
  echo ">> tipti-frontend:$1"
  docker build -f "$DF" \
    --build-arg VERSION="$1" --build-arg COLOR="$2" --build-arg FALLA="$3" \
    -t "tipti-frontend:$1" "$RAIZ"
  kind load docker-image "tipti-frontend:$1" --name rollouts
}

construir v1       '#1d4ed8' 0
construir v2       '#15803d' 0
construir v3-falla '#b91c1c' 1

docker images tipti-frontend
