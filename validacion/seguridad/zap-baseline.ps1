# RNF-01: escaneo OWASP ZAP (modo baseline, pasivo: no ataca ni modifica datos).
#   .\validacion\seguridad\zap-baseline.ps1 [-Url https://tipti-evaluacion.com]
# Meta del anteproyecto: 0 alertas de riesgo ALTO. El reporte HTML queda en
# docs\validacion\evidencias.
param([string]$Url = 'http://host.docker.internal:18080')
$repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$evid = Join-Path $repo 'docs\validacion\evidencias'
New-Item -ItemType Directory -Force -Path $evid | Out-Null
$sello = (Get-Date).ToString('yyyyMMdd-HHmm')
docker run --rm -v "${evid}:/zap/wrk:rw" -t ghcr.io/zaproxy/zaproxy:stable `
  zap-baseline.py -t $Url -r "zap-$sello.html" -J "zap-$sello.json" -I
Write-Host "Reporte: docs\validacion\evidencias\zap-$sello.html (revisar que no haya alertas High)"
