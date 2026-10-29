-- ============================================================================
-- 2026-10-29 — Origen 'csv' para los colaboradores cargados desde un CSV
-- ----------------------------------------------------------------------------
-- Lleva una base EXISTENTE al estado que schema.sql ya describe:
-- origen_colaborador = ('manual', 'sincronizado', 'csv'), en ese orden.
-- La carga CSV marca sus altas con 'csv', y las bajas implícitas de la
-- sincronización solo alcanzan a 'sincronizado'.
--
-- No reetiqueta filas: la carga CSV no se publicó con el origen anterior, así
-- que no hay filas 'sincronizado' que en realidad vinieran de un CSV. (Si una
-- base de pruebas las tuviera, el evento 'cargar_colaboradores_csv' de la
-- bitácora dice qué cédulas fueron alta; se corrigen a mano.)
--
-- Idempotente: ADD VALUE IF NOT EXISTS no hace nada si el valor ya existe
-- (base creada con el schema.sql nuevo, o migración aplicada dos veces).
-- Desde PostgreSQL 12 puede ir dentro de una transacción, siempre que el
-- valor nuevo no se USE en ella; por eso este archivo no hace nada más.
-- ============================================================================
BEGIN;

ALTER TYPE public.origen_colaborador ADD VALUE IF NOT EXISTS 'csv';

COMMIT;
