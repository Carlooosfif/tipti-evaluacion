// ============================================================================
// config/db.js — Pool de conexiones PostgreSQL (rol app_rw)
// ----------------------------------------------------------------------------
// Un único pool compartido. Los repositorios reciben query() y tx() para
// operaciones transaccionales; nadie más abre conexiones por su cuenta.
// ============================================================================
const { Pool } = require('pg');
const { DATABASE_URL } = require('./env');

const pool = new Pool({ connectionString: DATABASE_URL, max: 10 });

pool.on('error', (err) => {
  console.error('[db] error inesperado en cliente inactivo', err);
});

module.exports = {
  query: (text, params) => pool.query(text, params),

  // Ejecuta fn(client) dentro de una transacción con commit/rollback automático.
  tx: async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  },

  pool,
};
