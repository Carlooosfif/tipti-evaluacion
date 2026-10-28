-- ============================================================================
-- 2026-10-28 — Ningún rol de la aplicación crea objetos temporales (S1)
-- ----------------------------------------------------------------------------
-- S1 de docs/revisiones/2026-10-28-sesiones.md: app_rw creaba
-- pg_temp.seq_sesion_generacion para que el trigger de revocación de sesiones
-- la usara en lugar de la secuencia pública. La corrección de fondo está en
-- 2026-10-27-sesion-generacion.sql (nombres calificados y search_path fijo);
-- esta es una defensa adicional: sin TEMPORARY no hay pg_temp que interponer
-- frente a ninguna función.
--
-- Ni el backend (app_rw) ni la analítica (analytics_ro) usan tablas, vistas
-- ni secuencias temporales. El seed y las migraciones corren como postgres,
-- al que esto no afecta.
--
-- PostgreSQL concede TEMPORARY a PUBLIC por defecto. Se revoca a PUBLIC y,
-- por si alguien lo concedió directamente, a los dos roles. Idempotente:
-- revocar lo que ya no está concedido no hace nada.
-- ============================================================================
BEGIN;

DO $$
BEGIN
    EXECUTE pg_catalog.format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC, app_rw, analytics_ro',
                              pg_catalog.current_database());
END $$;

COMMIT;
