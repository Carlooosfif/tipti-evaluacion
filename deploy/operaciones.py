"""Operaciones explícitas. Nunca importa el seed destructivo de desarrollo."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys

import time

import psycopg2
from psycopg2 import sql
import sqlparse

DATA = Path(os.environ.get('TIPTI_SQL_DIR', '/data'))
LOCK = 742019231

# FP-04 (revisión 2026-11-07): una base con datos y sin registro del runner no
# se adopta. Sin deploy_control no se sabe qué migraciones ya están aplicadas, y
# reaplicarlas a ciegas puede fallar o, peor, rehacer restricciones sobre datos
# que ya usaron la versión nueva.
MENSAJE_ADOPCION = (
    'Base existente sin registro del runner (deploy_control.migrations): no se '
    'adopta ni se aplica nada. Sin ese registro no se sabe qué migraciones ya '
    'tiene, y reaplicarlas sobre datos que quizá ya las usaron puede romperlos. '
    'Procedimiento soportado: en la instalación de origen, deploy/respaldar.ps1 '
    '(el respaldo conserva deploy_control); en esta, con un proyecto cuya base '
    'está vacía, deploy/restaurar.ps1 -EnInstalacionVacia y después '
    'deploy/ejecutar.ps1 update. Una base que nunca tuvo el runner (p. ej. la de '
    'desarrollo) no se adopta: instalar en base vacía y cargar con bootstrap/demo '
    'o la carga CSV. Ver docs/despliegue.md.')

_VACIA = """SELECT
    (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public')
  + (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public')
  + (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public')
  + (SELECT count(*) FROM pg_namespace WHERE nspname NOT IN ('public','information_schema')
                                         AND nspname NOT LIKE 'pg\\_%')"""


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def body(source):
    """Retira solo envoltura externa; DO/funciones/dollar quoting quedan intactos."""
    statements = sqlparse.split(source)
    meaningful = []
    for statement in statements:
        parsed = sqlparse.parse(statement)[0]
        tokens = [t for t in parsed.flatten()
                  if not t.is_whitespace and t.ttype not in sqlparse.tokens.Comment]
        if tokens:
            meaningful.append((statement, tokens))
    if meaningful and meaningful[0][1][0].normalized == 'BEGIN':
        if len(meaningful) < 2 or meaningful[-1][1][0].normalized not in ('COMMIT', 'END'):
            raise ValueError('BEGIN exterior sin COMMIT final')
        meaningful = meaningful[1:-1]
    for statement, tokens in meaningful:
        first = tokens[0].normalized.upper()
        if first in {'BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'START', 'SAVEPOINT',
                     'RELEASE', 'PREPARE', 'DELETE', 'TRUNCATE'}:
            raise ValueError(f'Sentencia no admitida en runner: {first}')
        # DROP de objetos que contienen datos. DROP TRIGGER/INDEX/CONSTRAINT/
        # FUNCTION siguen admitidos (las migraciones los usan para rehacerlos).
        if first == 'DROP' and len(tokens) > 1 and tokens[1].normalized.upper() in {
                'TABLE', 'SCHEMA', 'DATABASE', 'OWNED', 'MATERIALIZED', 'SEQUENCE'}:
            raise ValueError(f'Sentencia no admitida en runner: DROP {tokens[1].normalized.upper()}')
        if statement.lstrip().startswith('\\'):
            raise ValueError('Metacomandos psql no admitidos')
    return '\n'.join(statement for statement, _ in meaningful)


def connect():
    # libpq toma PGHOST/PGDATABASE/PGUSER/PGPASSWORD, sin interpolar secretos.
    return psycopg2.connect(application_name='tipti-ops', connect_timeout=10)


def lock(conn):
    with conn.cursor() as cur:
        cur.execute('SELECT pg_try_advisory_lock(%s)', (LOCK,))
        if not cur.fetchone()[0]:
            raise ValueError('Otra operación está en curso')
    conn.commit()


def require_stopped(cur, espera=5.0):
    # Una sesión recién cerrada (p. ej. la comprobación de la clave de app_rw)
    # puede seguir visible unos milisegundos: se espera un poco antes de fallar.
    limite = time.monotonic() + espera
    while True:
        cur.execute("""SELECT count(*) FROM pg_stat_activity
                       WHERE datname=current_database() AND pid<>pg_backend_pid()
                       AND usename IN ('app_rw','analytics_ro')""")
        if not cur.fetchone()[0]:
            return
        if time.monotonic() >= limite:
            raise ValueError('Detener backend y analytics antes de migrar/cargar datos')
        time.sleep(0.25)


def is_empty(cur):
    """Base nueva de verdad: nada en public y ningún esquema propio."""
    cur.execute(_VACIA)
    return cur.fetchone()[0] == 0


def has_control(cur):
    cur.execute("SELECT to_regclass('deploy_control.migrations')")
    return cur.fetchone()[0] is not None


def ensure_roles(cur):
    for role, variable in [('app_rw', 'APP_RW_PASSWORD'), ('analytics_ro', 'ANALYTICS_RO_PASSWORD')]:
        password = os.environ[variable]
        if not re.fullmatch(r'[a-fA-F0-9]{64}', password):
            raise ValueError(f'{variable} debe tener 64 caracteres hex independientes')
        cur.execute('SELECT 1 FROM pg_roles WHERE rolname=%s', (role,))
        if not cur.fetchone():
            cur.execute(sql.SQL('CREATE ROLE {} LOGIN PASSWORD %s').format(sql.Identifier(role)), (password,))
            continue
        # No rotar claves automáticamente: detectar .env inconsistente.
        try:
            check = psycopg2.connect(host=os.environ['PGHOST'], dbname=os.environ['PGDATABASE'],
                                     user=role, password=password, connect_timeout=5,
                                     application_name='tipti-ops-check')
        except psycopg2.OperationalError:
            # Sin el texto del error: libpq podría citar parámetros de conexión.
            raise ValueError(f'{variable} no coincide con la clave del rol {role} ya creado. '
                             'No se rota automáticamente: restaurar el valor original en el .env.') from None
        check.close()


def control(cur):
    cur.execute('CREATE SCHEMA IF NOT EXISTS deploy_control')
    cur.execute('REVOKE ALL ON SCHEMA deploy_control FROM PUBLIC, app_rw, analytics_ro')
    cur.execute('''CREATE TABLE IF NOT EXISTS deploy_control.migrations
                   (archivo text PRIMARY KEY, sha256 text NOT NULL,
                    aplicado_en timestamptz NOT NULL DEFAULT now())''')
    cur.execute('''CREATE TABLE IF NOT EXISTS deploy_control.operations
                   (nombre text PRIMARY KEY, sha256 text NOT NULL,
                    estado text NOT NULL, detalle jsonb,
                    actualizado_en timestamptz NOT NULL DEFAULT now())''')


def migrate(conn, permitir_pendientes=True):
    """Inicializa una base vacía o aplica las pendientes de una base registrada.

    permitir_pendientes=False (arranque ordinario, bootstrap, demo) solo
    inicializa una base vacía o verifica una al día: aplicar una migración a
    datos existentes queda reservado a `update`, que respalda antes.
    """
    with conn.cursor() as cur:
        require_stopped(cur)
        cur.execute("SET lock_timeout='15s'")
        empty = is_empty(cur)
        # Antes de crear roles o esquema: rechazar sin haber tocado nada.
        if not empty and not has_control(cur):
            raise ValueError(MENSAJE_ADOPCION)
        ensure_roles(cur)
        if empty:
            cur.execute(body((DATA / 'schema.sql').read_text(encoding='utf-8-sig')))
        else:
            cur.execute("SELECT to_regclass('public.config_empresa'), to_regclass('public.colaboradores')")
            if any(v is None for v in cur.fetchone()):
                raise ValueError('Base parcial/desconocida: no se aplicará schema.sql')
        control(cur)
        if empty:
            cur.execute('INSERT INTO deploy_control.migrations VALUES (%s,%s,now())',
                        ('schema.sql', digest(DATA / 'schema.sql')))
    conn.commit()
    applied = 0
    paths = sorted((DATA / 'migraciones').glob('*.sql'), key=lambda p: p.name)
    with conn.cursor() as cur:
        cur.execute('SELECT archivo,sha256 FROM deploy_control.migrations')
        recorded = dict(cur.fetchall())
    # Preflight completo: detectar alteraciones antes de aplicar ninguna pendiente.
    available = {p.name for p in paths}
    if set(recorded) - available - {'schema.sql'}:
        raise ValueError('Faltan archivos de migraciones ya registradas')
    for path in paths:
        if path.name in recorded and recorded[path.name] != digest(path):
            raise ValueError(f'Hash modificado: {path.name}; crear otra migración')
    pending = [p.name for p in paths if p.name not in recorded]
    if pending and not empty and not permitir_pendientes:
        # La base ya tenía datos: el control (schema/roles) se confirmó arriba,
        # pero ningún SQL de dominio se aplica sin el respaldo de `update`.
        raise ValueError(f'Hay {len(pending)} migración(es) pendiente(s) ({", ".join(pending)}). '
                         'Aplicarlas solo con deploy/ejecutar.ps1 update -BackupDirectory <carpeta>, '
                         'que respalda antes de migrar.')
    for path in paths:
        if path.name in recorded:
            continue
        with conn.cursor() as cur:
            require_stopped(cur)
            cur.execute(body(path.read_text(encoding='utf-8-sig')))
            cur.execute('INSERT INTO deploy_control.migrations VALUES (%s,%s,now())', (path.name, digest(path)))
        conn.commit()
        applied += 1
        print(f'Migración aplicada: {path.name}', flush=True)
    print(f'Migraciones OK: {len(paths)} verificadas, {applied} aplicadas; esquema nuevo={empty}', flush=True)


def accounts():
    result = []
    for prefix, role in [('SUPERADMIN', 'superadministrador'), ('ADMIN', 'administrador')]:
        values = [os.environ.get(f'BOOTSTRAP_{prefix}_{field}', '').strip()
                  for field in ('CEDULA', 'NOMBRE', 'CORREO')]
        cedula, nombre, correo = values
        correo = correo.lower()
        if not (1 <= len(cedula) <= 15 and 1 <= len(nombre) <= 160
                and len(correo) <= 160 and re.fullmatch(r'[\w.%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}', correo)):
            raise ValueError(f'Completar BOOTSTRAP_{prefix}_CEDULA/NOMBRE/CORREO válidos')
        result.append((cedula, nombre, correo, role))
    if result[0][0] == result[1][0] or result[0][2] == result[1][2]:
        raise ValueError('Las dos cuentas deben ser distintas')
    return result


def bootstrap(conn):
    desired = accounts()
    # Huella de las identidades: repetir con las mismas es inocuo; con otras
    # (p. ej. un .env editado) crearía cuentas de sistema adicionales sin que
    # nadie lo decida. El superadmin solo existe por esta vía.
    huella = hashlib.sha256(json.dumps(desired, ensure_ascii=False).encode('utf-8')).hexdigest()
    with conn.cursor() as cur:
        require_stopped(cur)
        cur.execute("SELECT sha256 FROM deploy_control.operations WHERE nombre='bootstrap'")
        previous = cur.fetchone()
        if previous and previous[0] != huella:
            raise ValueError('Bootstrap ya se ejecutó con otras identidades; no se crean cuentas de '
                             'sistema adicionales. Restaurar BOOTSTRAP_* originales en el .env; las '
                             'cuentas de administrador se gestionan desde la aplicación.')
        if not previous:
            cur.execute("""SELECT count(*) FROM colaboradores
                           WHERE rol IN ('superadministrador','administrador') AND NOT (cedula = ANY(%s))""",
                        ([a[0] for a in desired],))
            if cur.fetchone()[0]:
                raise ValueError('Ya existen cuentas de sistema distintas de las de BOOTSTRAP_*; '
                                 'no se crean otras.')
        cur.execute('SELECT count(*) FROM config_empresa')
        if cur.fetchone()[0] == 0:
            cur.execute('''INSERT INTO config_empresa
                           (nombre_empresa,nombre_sistema,color_primario,dominios_correo,logo_texto,actualizado_por)
                           VALUES ('Tipti S.A.','Evaluación de Desempeño','#F26A21',%s,'tipti','bootstrap')''',
                        ([a[2] for a in desired],))
        for cedula, nombre, correo, role in desired:
            cur.execute('''SELECT cedula,nombre_completo,correo,rol,activo_app,origen
                           FROM colaboradores WHERE cedula=%s OR lower(correo)=%s''', (cedula, correo))
            rows = cur.fetchall()
            if rows:
                if rows != [(cedula, nombre, correo, role, True, 'manual')]:
                    raise ValueError('Colisión de cuenta bootstrap; no se sobrescribe')
                continue
            cur.execute('''INSERT INTO colaboradores (cedula,nombre_completo,correo,cargo,rol,activo_app,origen)
                           VALUES (%s,%s,%s,'Cuenta de sistema',%s,TRUE,'manual')''', (cedula, nombre, correo, role))
            cur.execute("INSERT INTO bitacora(usuario,accion,detalle) VALUES ('bootstrap','bootstrap_cuenta',%s)",
                        (json.dumps({'cedula': cedula, 'rol': role}),))
        cur.execute('SELECT dominios_correo FROM config_empresa')
        permitted = cur.fetchone()[0]
        for _, _, email, _ in desired:
            if email not in permitted and email.split('@')[1] not in permitted:
                raise ValueError('Configuración existente no permite un correo bootstrap; no se modifica')
        if not previous:
            cur.execute("INSERT INTO deploy_control.operations VALUES ('bootstrap',%s,'completo',NULL,now())",
                        (huella,))
    conn.commit()
    print('Bootstrap OK: dos cuentas verificadas, sin sobrescrituras')


def demo(conn):
    from demo_loader import load
    path = DATA / 'demo.json'
    sha = digest(path)
    with conn.cursor() as cur:
        require_stopped(cur)
        cur.execute("SELECT sha256,estado FROM deploy_control.operations WHERE nombre='demo'")
        previous = cur.fetchone()
        if previous and previous[0] != sha:
            raise ValueError('Cambió demo.json después de cargarlo; no se sobrescribe')
        if previous and previous[1] == 'completo':
            # A01: ya no existe un rf_tendencia.joblib fijo; cada versión tiene
            # su archivo y su SHA-256 en modelo_versiones.
            problema = problema_artefacto(cur)
            if problema:
                raise ValueError(f'{problema}. Restaurar el respaldo de modelos o ejecutar '
                                 'deploy/ejecutar.ps1 regenerar-modelo')
            print('Demo ya completada; no se duplican datos ni modelo')
            return
        if not previous:
            load(cur, json.loads(path.read_text(encoding='utf-8-sig')), accounts())
            cur.execute("INSERT INTO deploy_control.operations VALUES ('demo',%s,'datos',NULL,now())", (sha,))
    conn.commit()
    # No es una transacción distribuida: los datos ya quedaron confirmados.
    from app import preentreno
    trained, classified = preentreno.main()
    if classified['clasificados'] != 7:
        raise ValueError('La demo debe clasificar exactamente siete personas')
    with conn.cursor() as cur:
        cur.execute("""UPDATE deploy_control.operations SET estado='completo',detalle=%s,actualizado_en=now()
                       WHERE nombre='demo'""", (json.dumps({'modelo': trained, 'clasificacion': classified}),))
    conn.commit()
    print('Demo completa: datos, entrenamiento sintético y siete clasificaciones')


def problema_artefacto(cur):
    """None si la versión ACTIVA del RF tiene un archivo cuyo SHA-256 coincide
    con el registrado (el mismo control que hace analytics al clasificar)."""
    return _problema(modelo_activo(cur))


def modelo_activo(cur):
    cur.execute('SELECT id, origen, artefacto, artefacto_sha256 FROM modelo_versiones WHERE activo')
    return cur.fetchone()


def _problema(fila):
    if not fila:
        return 'No hay versión activa del modelo'
    _, _, ruta, sha = fila
    if not ruta or not sha:
        return 'La versión activa del modelo es anterior a A01 y no tiene artefacto verificable'
    path = Path(ruta)
    if not path.is_file():
        return 'Falta el archivo de la versión activa del modelo'
    if digest(path) != sha:
        return 'El archivo de la versión activa del modelo no coincide con su SHA-256'
    return None


def regenerar_modelo(conn):
    """Vuelve a publicar el RF PREENTRENADO (cohorte sintética de app/preentreno)
    cuando la versión activa no es verificable: típicamente, una instalación con
    la demo actualizada a la versión con artefactos por versión (A01).

    Nunca sustituye un modelo entrenado con datos reales por uno sintético: ese
    se reentrena desde el Dashboard. Si el activo ya es verificable, no hace nada."""
    with conn.cursor() as cur:
        require_stopped(cur)
        activo = modelo_activo(cur)
        problema = _problema(activo)
        if problema is None:
            print('El modelo activo ya tiene artefacto verificable; no se regenera')
            return
        cur.execute("SELECT estado FROM deploy_control.operations WHERE nombre='demo'")
        demo_hecha = cur.fetchone()
        if activo and activo[1] != 'sintetico_preentrenado':
            raise ValueError(f'{problema}, y fue entrenada con datos de la instalación (origen '
                             f'{activo[1]}): no se reemplaza por el modelo sintético. Reentrenar '
                             'desde el Dashboard o restaurar el respaldo de modelos')
        if not activo and not (demo_hecha and demo_hecha[0] == 'completo'):
            raise ValueError('No hay modelo activo y la instalación no cargó la demo: no se crea '
                             'un modelo sintético. Entrenar desde el Dashboard (mínimo 100 registros)')
    conn.commit()
    # Fuera de la transacción del runner: entrena y clasifica con analytics_ro,
    # que publica la versión nueva bajo su propio bloqueo (A01/A02).
    from app import preentreno
    trained, classified = preentreno.main()
    with conn.cursor() as cur:
        if problema_artefacto(cur):
            raise ValueError('La regeneración terminó sin un artefacto activo verificable')
        detalle = {'motivo': problema, 'modelo_version_id': trained['modelo_version_id'],
                   'accuracy': trained['metricas']['accuracy'],
                   'clasificados': classified['clasificados'],
                   'vigencias_retiradas': classified.get('vigencias_retiradas')}
        cur.execute("""INSERT INTO deploy_control.operations VALUES ('regenerar-modelo',%s,'completo',%s,now())
                       ON CONFLICT (nombre) DO UPDATE SET sha256=EXCLUDED.sha256, estado=EXCLUDED.estado,
                       detalle=EXCLUDED.detalle, actualizado_en=now()""",
                    (str(trained['modelo_version_id']), json.dumps(detalle)))
        cur.execute("INSERT INTO bitacora(usuario,accion,detalle) VALUES ('deploy','regenerar_modelo',%s)",
                    (json.dumps(detalle),))
    conn.commit()
    print(f"Modelo regenerado: versión {trained['modelo_version_id']}, accuracy "
          f"{trained['metricas']['accuracy']}, {classified['clasificados']} clasificados")


def prepare_restore(conn):
    """Antes de restaurar un respaldo en la base de la instalación: solo si está
    vacía de verdad y sin la app; crea los roles para que el dump conserve ACL."""
    with conn.cursor() as cur:
        require_stopped(cur)
        if not is_empty(cur):
            raise ValueError('La base de esta instalación no está vacía: no se restaura encima. '
                             'Usar un proyecto nuevo (otros volúmenes) o -BaseAislada.')
        ensure_roles(cur)
    conn.commit()
    print('Base vacía verificada y roles listos para restaurar')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=['migrate', 'bootstrap', 'demo', 'regenerar-modelo',
                                            'preparar-restauracion'])
    parser.add_argument('--confirm-demo', action='store_true')
    parser.add_argument('--confirmar-regeneracion', action='store_true')
    parser.add_argument('--sin-pendientes', action='store_true',
                        help='migrate: inicializar base vacía o verificar; no aplicar pendientes a datos')
    args = parser.parse_args()
    if args.command == 'demo' and not args.confirm_demo:
        parser.error('demo requiere --confirm-demo explícito')
    if args.command == 'regenerar-modelo' and not args.confirmar_regeneracion:
        parser.error('regenerar-modelo requiere --confirmar-regeneracion explícito')
    conn = connect()
    try:
        lock(conn)
        if args.command == 'migrate':
            migrate(conn, permitir_pendientes=not args.sin_pendientes)
        else:
            {'bootstrap': bootstrap, 'demo': demo, 'regenerar-modelo': regenerar_modelo,
             'preparar-restauracion': prepare_restore}[args.command](conn)
    except Exception as exc:
        conn.rollback()
        # No volcar SQL, DSN, contraseñas ni filas del diagnóstico en logs.
        if isinstance(exc, psycopg2.Error):
            print(f'Operación detenida: error PostgreSQL {exc.pgcode or "conexión"}; revisar SQL/datos sin borrarlos', file=sys.stderr)
        else:
            print(f'Operación detenida: {exc}', file=sys.stderr)
        raise SystemExit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
