# RNF-03: corre la prueba de carga con k6 en Docker (no hay que instalar nada).
#   .\validacion\carga\ejecutar-carga.ps1 -Token "<token de admin>" [-EvalId 12] [-Anio 2026 -Trimestre 1] [-BaseUrl https://tipti-evaluacion.com]
param(
    [Parameter(Mandatory)][string]$Token,
    [string]$BaseUrl = 'http://host.docker.internal:18080',
    [string]$EvalId = '',
    [string]$Anio = '2026',
    [string]$Trimestre = '1'
)
$repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$evid = Join-Path $repo 'docs\validacion\evidencias'
New-Item -ItemType Directory -Force -Path $evid | Out-Null
$sello = (Get-Date).ToString('yyyyMMdd-HHmm')
docker run --rm -i `
  -e BASE_URL=$BaseUrl -e TOKEN=$Token -e EVAL_ID=$EvalId -e ANIO=$Anio -e TRIMESTRE=$Trimestre `
  -v "${PSScriptRoot}:/scripts:ro" -v "${evid}:/out" `
  grafana/k6 run --summary-export "/out/carga-$sello.json" /scripts/carga.js 2>&1 |
  Tee-Object -FilePath (Join-Path $evid "carga-$sello.txt")
Write-Host "Evidencia: docs\validacion\evidencias\carga-$sello.txt y .json"
