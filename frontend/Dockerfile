# Etapa 1: build de la SPA
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Vite fija las variables VITE_* AL CONSTRUIR: cambiar el client ID de Google o
# el modo de autenticación exige reconstruir esta imagen. Llegan como build
# args desde docker-compose.yml (que las toma del .env). El client ID de Google
# no es secreto: está pensado para ir en el navegador.
ARG VITE_GOOGLE_CLIENT_ID=""
ARG VITE_AUTH_MODE="dev"
ENV VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID \
    VITE_AUTH_MODE=$VITE_AUTH_MODE
RUN npm run build

# Etapa 2: Nginx sirve estáticos y proxya /api al backend
FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
