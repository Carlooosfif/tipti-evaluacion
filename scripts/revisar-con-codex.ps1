<#
.SYNOPSIS
  Revisión independiente de los cambios sin commitear con Codex CLI.

.DESCRIPTION
  Arma el prompt desde docs/revisiones/PLANTILLA-REVISION.md (sustituyendo
  {{TEMA}}, {{FECHA}}, {{INFORME}} y {{FOCO}}) y ejecuta `codex exec` en la raíz
  del repositorio con escritura SOLO en el espacio de trabajo
  (--sandbox workspace-write). La plantilla prohíbe tocar nada salvo el informe;
  el script además comprueba al terminar que no cambió ningún otro archivo.

  Deja:
    docs/revisiones/AAAA-MM-DD-<tema>.md          el informe (lo escribe Codex)
    docs/revisiones/registros/<informe>.log       la salida completa de Codex
    docs/revisiones/registros/<informe>.prompt.md el prompt exacto usado
  y escribe la ruta del informe como última línea (y la devuelve).

  docs/revisiones/registros/ NO se versiona y se VACÍA antes de cada ejecución:
  solo guarda el prompt y el log de la última. La trazabilidad de cada revisión
  está en su informe, que copia en la cabecera el foco que se le pidió (ver la
  plantilla).

  Si el informe ya existe (p. ej. una segunda pasada el mismo día con el mismo
  tema), usa <tema>-2, <tema>-3… en lugar de sobrescribir.

  Compatible con Windows PowerShell 5.1: el prompt va a codex por la entrada
  estándar en UTF-8 (como argumento chocaría con el límite de la línea de
  órdenes y con el escapado de comillas de 5.1), y los archivos se escriben en
  UTF-8 sin BOM.

.PARAMETER Tema
  Nombre corto, en minúsculas y sin espacios (p. ej. "competencias"). Va en el
  nombre del informe.

.PARAMETER Foco
  Puntos que revisar, uno por línea. Lista QUÉ revisar, nunca qué concluir.

.EXAMPLE
  .\scripts\revisar-con-codex.ps1 -Tema competencias -Foco "- que ...`n- que ..."
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][ValidatePattern('^[a-z0-9][a-z0-9-]{0,60}$')][string]$Tema,
  [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string]$Foco
)
$ErrorActionPreference = 'Stop'

$raiz = (& git -C $PSScriptRoot rev-parse --show-toplevel).Trim()
if (-not $raiz) { throw 'No se encontró la raíz del repositorio git.' }
$raiz = $raiz -replace '/', '\'
$plantilla = Join-Path $raiz 'docs\revisiones\PLANTILLA-REVISION.md'
if (-not (Test-Path $plantilla)) { throw "No existe la plantilla: $plantilla" }
if (-not (Get-Command codex -ErrorAction SilentlyContinue)) { throw 'codex no está en el PATH.' }

$fecha = Get-Date -Format 'yyyy-MM-dd'
$base = "$fecha-$Tema"
$n = 1
while (Test-Path (Join-Path $raiz "docs\revisiones\$base.md")) { $n++; $base = "$fecha-$Tema-$n" }
$informeRel = "docs/revisiones/$base.md"
$informe = Join-Path $raiz ($informeRel -replace '/', '\')
$registros = Join-Path $raiz 'docs\revisiones\registros'
New-Item -ItemType Directory -Force -Path $registros | Out-Null
# Solo se conserva la última ejecución (la carpeta está en .gitignore).
Get-ChildItem -LiteralPath $registros -Force | Remove-Item -Recurse -Force
$log = Join-Path $registros "$base.log"
$promptArchivo = Join-Path $registros "$base.prompt.md"

# El prompt es lo que va DESPUÉS de la primera línea '---' de la plantilla (lo
# anterior explica la plantilla a las personas, no al revisor).
$utf8 = New-Object System.Text.UTF8Encoding($false)
$texto = [System.IO.File]::ReadAllText($plantilla, $utf8)
$partes = $texto -split "(?m)^---\s*$", 2
if ($partes.Count -lt 2) { throw 'La plantilla no tiene la línea separadora ---.' }
$prompt = $partes[1].Trim()
$prompt = $prompt.Replace('{{TEMA}}', $Tema).Replace('{{FECHA}}', $fecha)
$prompt = $prompt.Replace('{{INFORME}}', $informeRel).Replace('{{FOCO}}', $Foco.Trim())
[System.IO.File]::WriteAllText($promptArchivo, $prompt, $utf8)

# Foto de los cambios antes de la revisión, para comprobar después que Codex
# solo escribió el informe (y sus registros).
function Get-Estado {
  $lineas = & git -C $raiz status --porcelain=v1 --untracked-files=all
  $mapa = @{}
  foreach ($l in $lineas) {
    $ruta = $l.Substring(3).Trim('"')
    if ($ruta -like 'docs/revisiones/registros/*') { continue }
    $completa = Join-Path $raiz ($ruta -replace '/', '\')
    $hash = if (Test-Path $completa -PathType Leaf) { (Get-FileHash $completa -Algorithm SHA256).Hash } else { '-' }
    $mapa[$ruta] = $hash
  }
  return $mapa
}
$antes = Get-Estado
$head = (& git -C $raiz rev-parse HEAD).Trim()

Write-Host "Revisión con Codex: tema=$Tema, HEAD=$head"
Write-Host "Informe esperado: $informeRel"
$t0 = Get-Date

# Prompt por stdin en UTF-8. En 5.1, $OutputEncoding decide cómo se codifica lo
# que se canaliza a un programa externo (por defecto ASCII: perdería tildes).
# Además, codex escribe su progreso por stderr. En 5.1, con 2>&1 y
# ErrorActionPreference=Stop, CADA línea de stderr de un programa externo se
# convierte en un error que corta el script (lo hizo en el primer uso). Durante
# la llamada se relaja, y el resultado se juzga por el código de salida.
# $OutputEncoding tiene que ser el GLOBAL (2026-10-29): asignado en el ámbito
# del script, 5.1 lo ignora al canalizar a un programa externo y seguía usando
# ASCII — todas las tildes del prompt le llegaban a Codex como '?'.
$codificacionAnterior = $global:OutputEncoding
$consolaAnterior = [Console]::OutputEncoding
$preferenciaAnterior = $ErrorActionPreference
try {
  $global:OutputEncoding = $utf8
  [Console]::OutputEncoding = $utf8
  $ErrorActionPreference = 'Continue'
  $salida = $prompt | & codex exec --sandbox workspace-write -C $raiz - 2>&1
  $codigo = $LASTEXITCODE
} finally {
  $ErrorActionPreference = $preferenciaAnterior
  $global:OutputEncoding = $codificacionAnterior
  [Console]::OutputEncoding = $consolaAnterior
}
[System.IO.File]::WriteAllText($log, (($salida | ForEach-Object { "$_" }) -join "`r`n"), $utf8)
$duracion = [int]((Get-Date) - $t0).TotalSeconds
Write-Host "codex exec terminó con código $codigo en $duracion s. Registro: $log"

# ¿Tocó algo más que el informe?
$despues = Get-Estado
$cambiados = @()
foreach ($ruta in (@($antes.Keys) + @($despues.Keys) | Sort-Object -Unique)) {
  if ($ruta -eq $informeRel) { continue }
  if ($antes[$ruta] -ne $despues[$ruta]) { $cambiados += $ruta }
}
if ($cambiados.Count) {
  Write-Warning ("Codex cambió archivos además del informe (la plantilla lo prohíbe): " + ($cambiados -join ', '))
}
if ($codigo -ne 0) { throw "codex exec falló (código $codigo). Ver $log" }
if (-not (Test-Path $informe)) { throw "Codex terminó sin escribir el informe $informeRel. Ver $log" }
if ($cambiados.Count) { throw 'La revisión modificó archivos fuera del informe: revísalo antes de seguir.' }

Write-Output $informe
