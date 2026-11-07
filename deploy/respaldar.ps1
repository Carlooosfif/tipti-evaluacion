param(
    [Parameter(Mandatory)][string]$Destino,
    [string]$EnvFile = (Join-Path (Split-Path $PSScriptRoot -Parent) '.env.prod'),
    [string]$Project = 'tipti-prod'
)
. (Join-Path $PSScriptRoot 'common.ps1')
Initialize-Tipti $EnvFile $Project
$folder = Assert-OutsideRepo $Destino
$null = New-Item -ItemType Directory -Force -Path $folder
$dbId = Get-TiptiDbId
$name = 'tipti-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8)
$remote = '/tmp/' + $name + '.dump'
$partial = Join-Path $folder ($name + '.partial')
$final = Join-Path $folder ($name + '.dump')
try {
    Invoke-DockerChecked exec $dbId pg_dump -U postgres -d tipti_eval -Fc -f $remote
    Invoke-DockerChecked exec $dbId pg_restore --list $remote | Out-Null
    # docker cp evita corromper binarios con redirección en Windows PowerShell 5.1.
    Invoke-DockerChecked cp "${dbId}:$remote" $partial
    # Checksum ANTES del renombrado: un .dump visible siempre tiene su .sha256
    # (restaurar.ps1 no restaura sin él).
    $hash = (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash
    [IO.File]::WriteAllText($final + '.sha256', $hash + [Environment]::NewLine)
    Move-Item -LiteralPath $partial -Destination $final
    Write-Host "Respaldo verificado: $final ($((Get-Item -LiteralPath $final).Length) bytes)"
} finally {
    Invoke-DockerChecked exec $dbId rm -f $remote
}
