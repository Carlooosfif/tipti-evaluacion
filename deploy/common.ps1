Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script:Repo = Split-Path $PSScriptRoot -Parent

function Initialize-Tipti([string]$EnvFile, [string]$Project) {
    if ($Project -notmatch '^tipti-prod(?:-[a-z0-9-]+)?$') {
        throw 'Proyecto inválido: usar tipti-prod o tipti-prod-<prueba>, nunca el de desarrollo.'
    }
    $script:TiptiProject = $Project
    $script:TiptiEnv = (Resolve-Path -LiteralPath $EnvFile).Path
    $script:ComposeArgs = @('compose', '--project-name', $Project, '--env-file', $script:TiptiEnv,
        '-f', (Join-Path $script:Repo 'docker-compose.prod.yml'))
}

function Invoke-DockerChecked {
    & docker @args
    if ($LASTEXITCODE -ne 0) { throw "Docker falló (código $LASTEXITCODE). No continuar con el siguiente paso." }
}

function Invoke-TiptiCompose {
    Invoke-DockerChecked @script:ComposeArgs @args
}

function Get-TiptiDbId {
    $id = Invoke-TiptiCompose ps -q db
    if (-not $id) { throw 'La base del proyecto debe estar levantada.' }
    return ([string]$id).Trim()
}

function Resolve-TiptiPath([string]$Path) {
    # [IO.Path]::GetFullPath resuelve contra el directorio del PROCESO, que en
    # PowerShell no sigue a cd/Set-Location: una ruta relativa acababa en otro sitio.
    return $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
}

function Assert-OutsideRepo([string]$Path) {
    $full = [IO.Path]::GetFullPath((Resolve-TiptiPath $Path))
    $root = [IO.Path]::GetFullPath($script:Repo).TrimEnd('\', '/')
    if ($full.Equals($root, [StringComparison]::OrdinalIgnoreCase) -or
        $full.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'El respaldo debe estar fuera del repositorio.'
    }
    return $full
}

function Stop-TiptiApp {
    Invoke-TiptiCompose --profile tunnel stop cloudflared frontend backend analytics
    # Impide que restart:unless-stopped reactive escritores antiguos tras un fallo.
    Invoke-TiptiCompose --profile tunnel rm -f cloudflared frontend backend analytics
}
