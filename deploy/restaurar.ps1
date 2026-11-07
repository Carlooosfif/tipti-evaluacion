[CmdletBinding(DefaultParameterSetName = 'Aislada')]
param(
    [Parameter(Mandatory)][string]$Archivo,
    # Ensayo: base NUEVA tipti_restore_* junto a la de la app, que no se toca.
    [Parameter(Mandatory, ParameterSetName = 'Aislada')][ValidatePattern('^tipti_restore_[a-z0-9_]+$')][string]$BaseAislada,
    # Recuperación/traslado (FP-04): restaurar en la base de la instalación, solo
    # si está VACÍA (proyecto nuevo, volúmenes nuevos). Nunca encima de datos.
    [Parameter(Mandatory, ParameterSetName = 'Instalacion')][switch]$EnInstalacionVacia,
    [string]$EnvFile = (Join-Path (Split-Path $PSScriptRoot -Parent) '.env.prod'),
    [string]$Project = 'tipti-prod'
)
. (Join-Path $PSScriptRoot 'common.ps1')
Initialize-Tipti $EnvFile $Project
$file = (Resolve-Path -LiteralPath $Archivo).Path
$null = Assert-OutsideRepo $file
$expected = (Get-Content -LiteralPath ($file + '.sha256') -Raw).Trim()
if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) {
    throw 'Checksum inválido; no se restauró nada.'
}
if ($EnInstalacionVacia) {
    # Nada escribe mientras tanto; la base se levanta sola si es un proyecto nuevo.
    Invoke-TiptiCompose --profile ops build tools
    Invoke-TiptiCompose up -d --wait db
    # Lectura previa, ANTES de detener nada: un error de proyecto no debe tumbar
    # una instalación en servicio. La comprobación con autoridad la repite
    # preparar-restauracion bajo el bloqueo del runner.
    $objetos = Invoke-DockerChecked exec (Get-TiptiDbId) psql -X -U postgres -d tipti_eval -tAc "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','deploy_control')"
    if ([int]([string]$objetos).Trim() -ne 0) {
        throw 'La base de este proyecto no está vacía: no se restaura encima y la app no se detuvo. Usar un proyecto nuevo (otros volúmenes) o -BaseAislada.'
    }
    Stop-TiptiApp
    $destino = 'tipti_eval'
} else {
    $destino = $BaseAislada
}
$dbId = Get-TiptiDbId
$remote = '/tmp/restore-' + [guid]::NewGuid().ToString('N') + '.dump'
try {
    Invoke-DockerChecked cp $file "${dbId}:$remote"
    $indice = Invoke-DockerChecked exec $dbId pg_restore --list $remote
    if ($EnInstalacionVacia) {
        # Sin el registro del runner, migrate se negaría a adoptar la base
        # restaurada (FP-04): comprobarlo ANTES de escribir nada.
        if (-not ($indice | Select-String -SimpleMatch 'TABLE deploy_control migrations' -Quiet)) {
            throw 'El respaldo no contiene deploy_control.migrations (no lo hizo respaldar.ps1 de una instalación con el runner). No se restauró nada.'
        }
        # Verifica bajo el bloqueo del runner que la base está vacía y sin la
        # app conectada, y crea los roles con las claves de este .env.
        Invoke-TiptiCompose --profile ops run --rm --no-deps tools preparar-restauracion
    } else {
        # Si existe, createdb falla. Nunca DROP, --clean ni sobrescritura.
        Invoke-DockerChecked exec $dbId createdb -U postgres -T template0 $destino
    }
    # Una sola transacción: si falla, el destino queda como estaba (vacío).
    Invoke-DockerChecked exec $dbId pg_restore -U postgres --exit-on-error --single-transaction -d $destino $remote
    $revoke = "REVOKE TEMPORARY ON DATABASE $destino FROM PUBLIC, app_rw, analytics_ro;"
    Invoke-DockerChecked exec $dbId psql -X -U postgres -d $destino -v ON_ERROR_STOP=1 -c $revoke
    Invoke-DockerChecked exec $dbId psql -X -U postgres -d $destino -v ON_ERROR_STOP=1 -c 'SELECT count(*) AS evaluaciones FROM public.evaluaciones; SELECT count(*) AS migraciones FROM deploy_control.migrations;'
    if ($EnInstalacionVacia) {
        Write-Host 'Restaurado en tipti_eval. App detenida. Siguiente paso: .\deploy\ejecutar.ps1 update -BackupDirectory <carpeta> (aplica las migraciones pendientes, si las hay). Copiar también los modelos (ver docs/despliegue.md).'
    } else {
        Write-Host "Restauración aislada terminada: $destino. La app sigue usando tipti_eval."
    }
} finally {
    Invoke-DockerChecked exec $dbId rm -f $remote
}
