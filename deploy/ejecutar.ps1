param(
    [Parameter(Mandatory)][ValidateSet('up','update','bootstrap','demo','regenerar-modelo','down','status')][string]$Accion,
    [string]$EnvFile = (Join-Path (Split-Path $PSScriptRoot -Parent) '.env.prod'),
    [string]$Project = 'tipti-prod',
    [switch]$Publicar,
    [string]$BackupDirectory
)
. (Join-Path $PSScriptRoot 'common.ps1')
Initialize-Tipti $EnvFile $Project

if ($Accion -eq 'status') { Invoke-TiptiCompose --profile tunnel ps -a; exit }
if ($Accion -eq 'down') { Invoke-TiptiCompose --profile tunnel --profile ops down; exit }
if ($Accion -eq 'update' -and -not $BackupDirectory) {
    throw 'update requiere -BackupDirectory fuera del repositorio.'
}
if ($BackupDirectory) { $null = Assert-OutsideRepo $BackupDirectory }

# Construir antes de cerrar servicio. Un build fallido deja la versión anterior.
Invoke-TiptiCompose --profile ops build migrate tools backend analytics frontend
if ($Publicar) { Invoke-TiptiCompose --profile tunnel build cloudflared }
Stop-TiptiApp
Invoke-TiptiCompose up -d --wait db
if ($Accion -eq 'update') {
    & (Join-Path $PSScriptRoot 'respaldar.ps1') -EnvFile $EnvFile -Project $Project -Destino $BackupDirectory
}
# Siempre una tarea nueva, nunca reutilizar un migrate terminado de otra versión.
# Solo update (que acaba de respaldar) aplica migraciones pendientes a datos
# existentes; las demás acciones usan el comando por defecto (--sin-pendientes).
if ($Accion -eq 'update') {
    Invoke-TiptiCompose run --rm --no-deps migrate migrate
} else {
    Invoke-TiptiCompose run --rm --no-deps migrate
}
if ($Accion -eq 'bootstrap') {
    Invoke-TiptiCompose --profile ops run --rm --no-deps tools bootstrap
    Write-Host 'Bootstrap terminado. App detenida; ejecutar up para iniciarla.'
    exit
}
if ($Accion -eq 'demo') {
    Invoke-TiptiCompose --profile ops run --rm --no-deps tools demo --confirm-demo
    Write-Host 'Demo terminada. App detenida; ejecutar up para iniciarla.'
    exit
}
if ($Accion -eq 'regenerar-modelo') {
    # Con la app detenida (clasifica de nuevo); después arranca como `up`.
    Invoke-TiptiCompose --profile ops run --rm --no-deps tools regenerar-modelo --confirmar-regeneracion
}
Invoke-TiptiCompose up -d --no-deps --wait analytics backend frontend
if ($Publicar) {
    Invoke-TiptiCompose --profile tunnel up -d --no-deps --wait cloudflared
}
Write-Host 'Pila sana. El túnel solo se inicia con -Publicar.'
