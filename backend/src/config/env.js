// ============================================================================
// config/env.js — Configuración centralizada del backend
// ----------------------------------------------------------------------------
// Toda variable de entorno se lee UNA sola vez aquí. El resto del código
// importa este módulo; así los valores por defecto de desarrollo quedan
// documentados en un único lugar y Docker Compose los sobreescribe.
// ============================================================================
require('dotenv').config();

module.exports = {
  PORT: parseInt(process.env.PORT || '4000', 10),
  NODE_ENV: process.env.NODE_ENV || 'development',

  // Conexión como app_rw: el backend NUNCA usa el superusuario.
  DATABASE_URL:
    process.env.DATABASE_URL ||
    'postgresql://app_rw:app_rw_dev@127.0.0.1:5432/tipti_eval',

  // JWT de sesión propia (el token de Google solo se usa para autenticar;
  // la sesión del sistema es un JWT firmado por el backend).
  JWT_SECRET: process.env.JWT_SECRET || 'dev-secret-cambiar-en-produccion',
  JWT_EXPIRES: process.env.JWT_EXPIRES || '8h',

  // Autenticación: en desarrollo se habilita el login simulado por rol.
  // En producción AUTH_MODE=google exige OAuth 2.0 contra el dominio de
  // correo configurado (config_empresa.dominio_correo, Fase 1 de
  // generalización). Esta variable es solo el FALLBACK si esa tabla llegara
  // vacía — ver auth.service.js.
  AUTH_MODE: process.env.AUTH_MODE || 'dev',
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || '',
  GOOGLE_ALLOWED_DOMAIN: process.env.GOOGLE_ALLOWED_DOMAIN || 'tipti.market',

  // URL del microservicio analítico (Fase 5)
  ANALYTICS_URL: process.env.ANALYTICS_URL || 'http://127.0.0.1:8000',
};
