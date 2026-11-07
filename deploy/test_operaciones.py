"""Ejecutar dentro de la imagen de operaciones, exclusivamente en proyecto aislado."""
import os
from pathlib import Path
import shutil
import tempfile
import unittest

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
