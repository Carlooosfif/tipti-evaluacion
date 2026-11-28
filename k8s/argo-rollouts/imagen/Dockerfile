# ============================================================================
# Imagen del frontend de la tesis para el Taller Argo Rollouts.
# Contexto de build: la RAIZ del repo.
#
#   docker build -f k8s/argo-rollouts/imagen/Dockerfile \
#     --build-arg VERSION=v1 --build-arg COLOR=#1d4ed8 -t tipti-frontend:v1 .
#
# No toca el codigo de la app: compila la SPA de frontend/ igual que su
# Dockerfile original y, encima del resultado, agrega:
#   - /version.json  -> {"version":"vN"}  (lo que consulta el script de trafico)
#   - /healthz       -> 200 ok            (readinessProbe)
#   - una franja de color con la version en la pantalla (para las capturas)
# FALLA=1 produce la version "con falla": /version.json responde 500.
# ============================================================================

# Etapa 1: build de la SPA (identica al Dockerfile de frontend/)
FROM node:22-alpine AS build
WORKDIR /app
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ .
RUN npm run build

# Etapa 2: Nginx sirve los estaticos con la marca de version
FROM nginx:1.27-alpine
ARG VERSION=v1
ARG COLOR=#1d4ed8
ARG FALLA=0
COPY --from=build /app/dist /usr/share/nginx/html
COPY k8s/argo-rollouts/imagen/nginx.conf /etc/nginx/conf.d/default.conf
RUN set -eu; \
    html=/usr/share/nginx/html; \
    etiqueta="Version ${VERSION}"; \
    if [ "$FALLA" = "1" ]; then etiqueta="${etiqueta} (con falla simulada)"; fi; \
    printf '{"version":"%s"}\n' "$VERSION" > "$html/version.json"; \
    banner="<div style=\"position:fixed;bottom:0;left:0;right:0;z-index:99999;padding:8px;text-align:center;font:600 14px sans-serif;color:#fff;background:${COLOR}\">Tipti Evaluacion - ${etiqueta}</div>"; \
    sed -i "s|</body>|${banner}</body>|" "$html/index.html"; \
    if [ "$FALLA" = "1" ]; then \
      sed -i 's|location = /version.json {.*}|location = /version.json { default_type application/json; return 500 "{\\"error\\":\\"falla simulada\\"}\\n"; }|' /etc/nginx/conf.d/default.conf; \
    fi; \
    nginx -t
LABEL org.opencontainers.image.version=$VERSION
EXPOSE 80
