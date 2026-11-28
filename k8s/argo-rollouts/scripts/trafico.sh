#!/usr/bin/env bash
# Envia N peticiones a un servicio DESDE DENTRO del cluster y cuenta que
# version respondio. Sirve para ver el reparto de trafico de cada etapa.
#
#   ./scripts/trafico.sh rollouts-canary    tipti-frontend          [200]
#   ./scripts/trafico.sh rollouts-bluegreen tipti-frontend-activo   [200]
#   ./scripts/trafico.sh rollouts-bluegreen tipti-frontend-preview  [200]
#
# (kubectl port-forward no sirve para esto: se pega a un solo pod.)
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
NS="${1:?namespace}"; SVC="${2:?servicio}"; N="${3:-200}"

# Dentro del pod: una linea por peticion, "v1", "v2"... o "ERROR-500".
# El sleep inicial da tiempo a que kubectl se conecte a la salida del pod:
# sin el, las primeras lineas se perdian.
SCRIPT='sleep 3; for i in $(seq 1 '"$N"'); do
  cuerpo=$(curl -s -m 3 -w "|%{http_code}" http://'"$SVC"'/version.json | tr -d "\n")
  codigo=${cuerpo##*|}
  if [ "$codigo" = "200" ]; then
    echo "$cuerpo" | sed -E "s/.*\"version\":\"([^\"]+)\".*/\1/"
  else
    echo "ERROR-$codigo"
  fi
done'

echo "== $N peticiones a $SVC ($NS)"
kubectl -n "$NS" run "trafico-$RANDOM" --rm -i --restart=Never --quiet \
  --image=curlimages/curl:8.10.1 --command -- sh -c "$SCRIPT" \
  | sort | uniq -c \
  | awk -v n="$N" '{ printf "  %-10s %3d peticiones (%d%%)\n", $2, $1, $1*100/n }'
