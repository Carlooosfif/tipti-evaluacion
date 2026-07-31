// ============================================================================
// index.js — Punto de entrada del backend principal (Node.js / Express)
// ============================================================================
const express = require('express');
const cors = require('cors');
const { PORT, NODE_ENV, AUTH_MODE } = require('./config/env');
const routes = require('./routes');
const { errorHandler } = require('./middleware/error');

const app = express();
app.use(cors());
// 3mb: deja margen para el logo de marca en base64 (~1.5 MB de imagen real,
// que pesa ~33% más codificado, más el resto del body de config-empresa).
app.use(express.json({ limit: '3mb' }));

app.get('/api/health', (_req, res) =>
  res.json({ ok: true, servicio: 'backend', env: NODE_ENV, auth: AUTH_MODE }));

app.use('/api', routes);
app.use(errorHandler);

if (require.main === module) {
  app.listen(PORT, () =>
    console.log(`[backend] escuchando en :${PORT} (auth=${AUTH_MODE})`));
}

module.exports = app; // exportado para pruebas con supertest
