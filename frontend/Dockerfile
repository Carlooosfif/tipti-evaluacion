# Etapa 1: build de la SPA
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Vite fija las variables VITE_* AL CONSTRUIR: cambiar el client ID de Google
# exige reconstruir esta imagen. Llega como build arg desde docker-compose.yml
# (que la toma del .env). No es secreto: está pensado para ir en el navegador.
# El MÉTODO de acceso no se fija aquí: la pantalla lo lee del backend
# (GET /config-empresa, metodo_acceso) en tiempo de ejecución.
ARG VITE_GOOGLE_CLIENT_ID=""
ENV VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID
RUN npm run build

# Etapa 2: Nginx sirve estáticos y proxya /api al backend
FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
