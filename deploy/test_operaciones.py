"""Ejecutar dentro de la imagen de operaciones, exclusivamente en proyecto aislado."""
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
import unittest.mock

import operaciones as ops


class ParserTests(unittest.TestCase):
    def test_dollar_quoted_begin_is_preserved(self):
        source = "-- encabezado\nBEGIN; DO $x$ BEGIN PERFORM 1; END $x$; COMMIT; -- final"
        result = ops.body(source)
        self.assertIn('DO $x$ BEGIN PERFORM 1; END $x$;', result)
        self.assertNotIn('COMMIT;', result)

    def test_no_wrapper(self):
        self.assertIn('SELECT 1;', ops.body('SELECT 1;'))

    def test_internal_transaction_rejected(self):
        with self.assertRaises(ValueError):
            ops.body('BEGIN; SELECT 1; COMMIT; BEGIN; SELECT 2; COMMIT;')

    def test_missing_commit_rejected(self):
        with self.assertRaises(ValueError):
            ops.body('BEGIN; SELECT 1;')

    def test_destructive_top_level_rejected(self):
        for command in ('DELETE FROM public.evaluaciones;', 'TRUNCATE public.evaluaciones;',
                        'DROP TABLE public.evaluaciones;', 'BEGIN; DROP SCHEMA public CASCADE; COMMIT;',
                        'drop owned by app_rw;'):
            with self.assertRaises(ValueError, msg=command):
                ops.body(command)

    def test_drop_of_rebuildable_objects_allowed(self):
        # Las migraciones reales rehacen triggers e índices.
        source = 'BEGIN; DROP TRIGGER IF EXISTS t ON public.x; DROP INDEX IF EXISTS public.i; COMMIT;'
        self.assertIn('DROP INDEX', ops.body(source))

    def test_adoption_message_explains_supported_procedure(self):
        for fragment in ('deploy_control', 'respaldar.ps1', 'restaurar.ps1 -EnInstalacionVacia', 'update'):
            self.assertIn(fragment, ops.MENSAJE_ADOPCION)


class CursorGuion:
    """Cursor falso: responde por fragmento de SQL; registra lo ejecutado."""
    def __init__(self, respuestas):
        self.respuestas, self.sql, self._ultima = respuestas, [], None
    def __enter__(self): return self
    def __exit__(self, *a): pass
    def execute(self, query, params=None):
        self.sql.append((query, params))
        self._ultima = next((v for k, v in self.respuestas.items() if k in query), None)
    def fetchone(self):
        valor = self._ultima
        return valor() if callable(valor) else valor


class ConexionGuion:
    def __init__(self, cursor): self.cur, self.commits = cursor, 0
    def cursor(self): return self.cur
    def commit(self): self.commits += 1


class ModeloTests(unittest.TestCase):
    """P-01 (revisión 2026-11-09): artefacto por versión y regenerar-modelo."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ruta = Path(self.tmp.name) / 'rf_x.joblib'
        self.ruta.write_bytes(b'modelo')
        self.sha = ops.digest(self.ruta)
        self.stop = unittest.mock.patch.object(ops, 'require_stopped', lambda cur: None)
        self.stop.start()

    def tearDown(self):
        self.stop.stop()
        self.tmp.cleanup()
        sys.modules.pop('app.preentreno', None)

    def activo(self, origen='sintetico_preentrenado', ruta=None, sha=None):
        return (1, origen, ruta, sha)

    def test_problema_artefacto(self):
        casos = [(None, 'No hay versión activa'),
                 (self.activo(), 'anterior a A01'),
                 (self.activo(ruta=str(self.ruta) + '.no', sha=self.sha), 'Falta el archivo'),
                 (self.activo(ruta=str(self.ruta), sha='0' * 64), 'no coincide'),
                 (self.activo(ruta=str(self.ruta), sha=self.sha), None)]
        for fila, esperado in casos:
            problema = ops.problema_artefacto(CursorGuion({'FROM modelo_versiones': fila}))
            if esperado is None:
                self.assertIsNone(problema)
            else:
                self.assertIn(esperado, problema)

    def test_demo_completa_exige_artefacto_verificable(self):
        # Antes miraba un rf_tendencia.joblib fijo que A01 ya no escribe.
        cur = CursorGuion({"nombre='demo'": ('x', 'completo'), 'FROM modelo_versiones': self.activo()})
        with unittest.mock.patch.object(ops, 'digest', return_value='x'), \
             unittest.mock.patch.dict(sys.modules, {'demo_loader': unittest.mock.MagicMock()}):
            with self.assertRaisesRegex(ValueError, 'regenerar-modelo'):
                ops.demo(ConexionGuion(cur))
        cur = CursorGuion({"nombre='demo'": ('x', 'completo'),
                           'FROM modelo_versiones': self.activo(ruta=str(self.ruta), sha=self.sha)})
        with unittest.mock.patch.object(ops, 'digest', side_effect=lambda p: self.sha if p == self.ruta else 'x'), \
             unittest.mock.patch.dict(sys.modules, {'demo_loader': unittest.mock.MagicMock()}):
            ops.demo(ConexionGuion(cur))   # verificable: no hace nada

    def preentreno_falso(self, cur, nueva):
        def main():
            cur.respuestas['FROM modelo_versiones WHERE activo'] = nueva
            return ({'modelo_version_id': 9, 'metricas': {'accuracy': 0.99}},
                    {'clasificados': 7, 'vigencias_retiradas': 0})
        modulo = unittest.mock.MagicMock(main=unittest.mock.MagicMock(side_effect=main))
        sys.modules['app.preentreno'] = modulo
        sys.modules.setdefault('app', unittest.mock.MagicMock())
        sys.modules['app'].preentreno = modulo
        return modulo

    def test_regenera_modelo_sintetico_legado_y_audita(self):
        cur = CursorGuion({'FROM modelo_versiones WHERE activo': self.activo(),
                           "nombre='demo'": ('x', 'completo')})
        modulo = self.preentreno_falso(cur, self.activo(ruta=str(self.ruta), sha=self.sha))
        ops.regenerar_modelo(ConexionGuion(cur))
        self.assertTrue(modulo.main.called)
        hechas = ' '.join(q for q, _ in cur.sql)
        self.assertIn("'regenerar-modelo'", hechas)
        self.assertIn("'regenerar_modelo'", hechas)

    def test_no_regenera_si_ya_es_verificable(self):
        cur = CursorGuion({'FROM modelo_versiones WHERE activo': self.activo(ruta=str(self.ruta), sha=self.sha)})
        modulo = self.preentreno_falso(cur, None)
        ops.regenerar_modelo(ConexionGuion(cur))
        self.assertFalse(modulo.main.called)

    def test_no_reemplaza_modelo_entrenado_con_datos_reales(self):
        cur = CursorGuion({'FROM modelo_versiones WHERE activo': self.activo(origen='hitl_reentrenamiento'),
                           "nombre='demo'": ('x', 'completo')})
        modulo = self.preentreno_falso(cur, None)
        with self.assertRaisesRegex(ValueError, 'Dashboard'):
            ops.regenerar_modelo(ConexionGuion(cur))
        self.assertFalse(modulo.main.called)

    def test_sin_modelo_ni_demo_no_crea_sintetico(self):
        cur = CursorGuion({'FROM modelo_versiones WHERE activo': None, "nombre='demo'": None})
        modulo = self.preentreno_falso(cur, None)
        with self.assertRaisesRegex(ValueError, 'no cargó la demo'):
            ops.regenerar_modelo(ConexionGuion(cur))
        self.assertFalse(modulo.main.called)

    def test_regeneracion_sin_artefacto_final_falla(self):
        cur = CursorGuion({'FROM modelo_versiones WHERE activo': self.activo(),
                           "nombre='demo'": ('x', 'completo')})
        self.preentreno_falso(cur, self.activo())
        with self.assertRaisesRegex(ValueError, 'sin un artefacto'):
            ops.regenerar_modelo(ConexionGuion(cur))

    def test_parser_exige_confirmacion(self):
        with unittest.mock.patch.object(sys, 'argv', ['operaciones.py', 'regenerar-modelo']), \
             unittest.mock.patch.object(ops, 'connect', side_effect=AssertionError('no conectar')):
            with self.assertRaises(SystemExit):
                ops.main()


@unittest.skipUnless(os.environ.get('TIPTI_TEST_ISOLATED') == '1', 'Solo base aislada')
class IntegrationTests(unittest.TestCase):
    def setUp(self):
        self.conn = ops.connect()
        ops.lock(self.conn)
        self.original = ops.DATA
        self.temp = tempfile.TemporaryDirectory()
        shutil.copytree(self.original, Path(self.temp.name) / 'data')
        ops.DATA = Path(self.temp.name) / 'data'

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()
        ops.DATA = self.original
        self.temp.cleanup()

    def test_failed_migration_has_no_effect_or_control_row(self):
        name = '2099-01-01-fallo-prueba.sql'
        (ops.DATA / 'migraciones' / name).write_text(
            'BEGIN; CREATE TABLE public.probe_failure(id int); SELECT 1/0; COMMIT;')
        with self.assertRaises(Exception):
            ops.migrate(self.conn)
        self.conn.rollback()
        with self.conn.cursor() as cur:
            cur.execute("SELECT to_regclass('public.probe_failure')")
            self.assertIsNone(cur.fetchone()[0])
            cur.execute('SELECT count(*) FROM deploy_control.migrations WHERE archivo=%s', (name,))
            self.assertEqual(cur.fetchone()[0], 0)

    def test_recorded_hash_change_rejected(self):
        path = sorted((ops.DATA / 'migraciones').glob('*.sql'))[0]
        path.write_bytes(path.read_bytes() + b'\n-- changed\n')
        with self.assertRaisesRegex(ValueError, 'Hash modificado'):
            ops.migrate(self.conn)

    def test_second_runner_cannot_lock(self):
        other = ops.connect()
        try:
            with self.assertRaisesRegex(ValueError, 'Otra operación'):
                ops.lock(other)
        finally:
            other.close()

    def test_migration_rejected_with_app_connection(self):
        other = ops.psycopg2.connect(host=os.environ['PGHOST'], dbname=os.environ['PGDATABASE'],
                                   user='app_rw', password=os.environ['APP_RW_PASSWORD'])
        try:
            with self.assertRaisesRegex(ValueError, 'Detener backend'):
                ops.migrate(self.conn)
        finally:
            other.close()

    def test_pending_migration_rejected_outside_update(self):
        name = '2099-01-02-pendiente-prueba.sql'
        (ops.DATA / 'migraciones' / name).write_text('CREATE TABLE public.probe_pending(id int);')
        with self.assertRaisesRegex(ValueError, 'pendiente.*update'):
            ops.migrate(self.conn, permitir_pendientes=False)
        self.conn.rollback()
        with self.conn.cursor() as cur:
            cur.execute("SELECT to_regclass('public.probe_pending')")
            self.assertIsNone(cur.fetchone()[0])
            cur.execute('SELECT count(*) FROM deploy_control.migrations WHERE archivo=%s', (name,))
            self.assertEqual(cur.fetchone()[0], 0)

    def test_bootstrap_repeat_is_noop_and_other_identities_rejected(self):
        def system_accounts():
            with self.conn.cursor() as cur:
                cur.execute("""SELECT count(*) FROM colaboradores
                               WHERE rol IN ('superadministrador','administrador')""")
                return cur.fetchone()[0]
        before = system_accounts()
        ops.bootstrap(self.conn)
        self.assertEqual(system_accounts(), before)
        original = os.environ['BOOTSTRAP_ADMIN_CEDULA']
        os.environ['BOOTSTRAP_ADMIN_CEDULA'] = 'X' + original[:14]
        try:
            with self.assertRaisesRegex(ValueError, 'otras identidades'):
                ops.bootstrap(self.conn)
        finally:
            os.environ['BOOTSTRAP_ADMIN_CEDULA'] = original
        self.conn.rollback()
        self.assertEqual(system_accounts(), before)

    def test_prepare_restore_refuses_database_in_use(self):
        with self.assertRaisesRegex(ValueError, 'no está vacía'):
            ops.prepare_restore(self.conn)

    def test_reapply_preserves_counts(self):
        with self.conn.cursor() as cur:
            cur.execute('SELECT count(*) FROM evaluaciones')
            before = cur.fetchone()[0]
            cur.execute('SELECT count(*) FROM deploy_control.migrations')
            control = cur.fetchone()[0]
        ops.migrate(self.conn)
        with self.conn.cursor() as cur:
            cur.execute('SELECT count(*) FROM evaluaciones')
            self.assertEqual(cur.fetchone()[0], before)
            cur.execute('SELECT count(*) FROM deploy_control.migrations')
            self.assertEqual(cur.fetchone()[0], control)


@unittest.skipUnless(os.environ.get('TIPTI_TEST_ISOLATED') == '1', 'Solo base aislada')
class OtherDatabaseTests(unittest.TestCase):
    """Bases desechables tipti_test_* en el mismo PostgreSQL aislado."""

    def setUp(self):
        self.admin = ops.connect()
        self.admin.autocommit = True
        self.created = []
        self.connections = []

    def tearDown(self):
        for conn in self.connections:
            conn.close()
        with self.admin.cursor() as cur:
            for name in self.created:
                cur.execute(ops.sql.SQL('DROP DATABASE IF EXISTS {}').format(ops.sql.Identifier(name)))
        self.admin.close()

    def database(self, name):
        with self.admin.cursor() as cur:
            cur.execute(ops.sql.SQL('CREATE DATABASE {} TEMPLATE template0').format(ops.sql.Identifier(name)))
        self.created.append(name)
        conn = ops.psycopg2.connect(dbname=name, application_name='tipti-ops', connect_timeout=10)
        self.connections.append(conn)
        ops.lock(conn)
        return conn

    def test_existing_data_without_control_is_not_adopted(self):
        """FP-04: datos sin deploy_control -> se niega ANTES de aplicar nada."""
        conn = self.database('tipti_test_adopcion')
        with conn.cursor() as cur:
            # Aspecto de una instalación real (pasaba la comprobación de «base parcial»).
            cur.execute('CREATE TABLE public.config_empresa(id int)')
            cur.execute('CREATE TABLE public.colaboradores(cedula text PRIMARY KEY)')
            cur.execute("INSERT INTO public.colaboradores VALUES ('0102030405')")
        conn.commit()
        with self.assertRaises(ValueError) as error:
            ops.migrate(conn)  # incluso con permitir_pendientes (update)
        self.assertEqual(str(error.exception), ops.MENSAJE_ADOPCION)
        conn.rollback()
        with conn.cursor() as cur:
            cur.execute("SELECT to_regnamespace('deploy_control'), to_regclass('public.formatos')")
            self.assertEqual(cur.fetchone(), (None, None))
            cur.execute('SELECT cedula FROM public.colaboradores')
            self.assertEqual(cur.fetchall(), [('0102030405',)])

    def test_empty_database_initialises_in_strict_mode(self):
        conn = self.database('tipti_test_vacia')
        ops.migrate(conn, permitir_pendientes=False)
        with conn.cursor() as cur:
            cur.execute('SELECT count(*) FROM deploy_control.migrations')
            expected = 1 + len(list((ops.DATA / 'migraciones').glob('*.sql')))
            self.assertEqual(cur.fetchone()[0], expected)
            cur.execute('SELECT count(*) FROM colaboradores')
            self.assertEqual(cur.fetchone()[0], 0)
        ops.migrate(conn, permitir_pendientes=False)  # al día: no aplica nada

    def test_prepare_restore_accepts_only_empty_database(self):
        conn = self.database('tipti_test_restaurar')
        ops.prepare_restore(conn)
        with conn.cursor() as cur:
            self.assertTrue(ops.is_empty(cur))
            cur.execute('CREATE TYPE public.residuo AS ENUM (\'x\')')
        conn.commit()
        with self.assertRaisesRegex(ValueError, 'no está vacía'):
            ops.prepare_restore(conn)


if __name__ == '__main__':
    unittest.main(verbosity=2)
