# RNF-03: corre la prueba de carga con k6 en Docker (no hay que instalar nada).
#   .\validacion\carga\ejecutar-carga.ps1 -Token "<token de admin>" [-EvalId 12] [-Anio 2026 -Trimestre 1] [-BaseUrl https://tipti-evaluacion.com]
# -EvalId ESCRIBE (~750 guardados, cada uno deja una fila imborrable en la
# bitácora). Solo contra la instalación local de demo; contra otra URL exige
# además -EscribirEnEstaBase (revisión 2026-11-30, R-10).
param(
    [Parameter(Mandatory)][string]$Token,
    [string]$BaseUrl = 'http://host.docker.internal:18080',
    [string]$EvalId = '',
    [string]$Anio = '2026',
    [string]$Trimestre = '1',
    [switch]$EscribirEnEstaBase
)
$local = $BaseUrl -match '^https?://(localhost|127\.0\.0\.1|host\.docker\.internal)(:\d+)?/?$'
if ($EvalId -and -not $local -and -not $EscribirEnEstaBase) {
    Write-Error "La prueba de guardado (-EvalId) escribe en la base de $BaseUrl y deja entradas permanentes en la bitácora. Úsala contra la demo local, o añade -EscribirEnEstaBase si esa base es de prueba."
    exit 1
}
$permitir = if ($EscribirEnEstaBase) { '1' } else { '' }
$repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$evid = Join-Path $repo 'docs\validacion\evidencias'
New-Item -ItemType Directory -Force -Path $evid | Out-Null
$sello = (Get-Date).ToString('yyyyMMdd-HHmm')
docker run --rm -i `
  -e BASE_URL=$BaseUrl -e TOKEN=$Token -e EVAL_ID=$EvalId -e ANIO=$Anio -e TRIMESTRE=$Trimestre -e PERMITIR_ESCRITURA=$permitir `
  -v "${PSScriptRoot}:/scripts:ro" -v "${evid}:/out" `
  grafana/k6 run --summary-export "/out/carga-$sello.json" /scripts/carga.js 2>&1 |
  Tee-Object -FilePath (Join-Path $evid "carga-$sello.txt")
Write-Host "Evidencia: docs\validacion\evidencias\carga-$sello.txt y .json"
