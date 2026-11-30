# RNF-06: programa el respaldo DIARIO de la base con el Programador de tareas
# de Windows. Usa deploy\respaldar.ps1 (pg_dump verificado + SHA-256).
#   .\deploy\programar-respaldo.ps1 -Destino "$env:USERPROFILE\TiptiRespaldos" [-Hora 02:00]
# Para quitarlo: Unregister-ScheduledTask -TaskName 'Tipti respaldo diario'
#
# LÍMITE (revisión 2026-11-30, R-11): el respaldo usa Docker Desktop, que solo
# corre dentro de una sesión de Windows iniciada. Por eso la tarea es
# interactiva: la PC debe quedar con la sesión INICIADA (bloqueada sirve). Si a
# la hora programada no había sesión, StartWhenAvailable la corre al volver a
# iniciarla, y si falla se reintenta 3 veces cada 15 minutos. Comprobar el
# último resultado (0 = correcto):
#   (Get-ScheduledTaskInfo -TaskName 'Tipti respaldo diario').LastTaskResult
param(
    [Parameter(Mandatory)][string]$Destino,
    [string]$Hora = '02:00'
)
$script = Join-Path $PSScriptRoot 'respaldar.ps1'
$accion = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$script`" -Destino `"$Destino`"" `
  -WorkingDirectory (Split-Path $PSScriptRoot -Parent)
$disparo = New-ScheduledTaskTrigger -Daily -At $Hora
$ajustes = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -ExecutionTimeLimit (New-TimeSpan -Hours 1) `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 15)
Register-ScheduledTask -TaskName 'Tipti respaldo diario' -Action $accion -Trigger $disparo -Settings $ajustes `
  -Description 'Respaldo diario de la base del sistema de evaluación (RNF-06)' -Force | Out-Null
Write-Host "Programado: respaldo diario a las $Hora en $Destino. Probar ahora: Start-ScheduledTask -TaskName 'Tipti respaldo diario'"
Write-Host "Requiere la sesión de Windows iniciada (Docker Desktop). Resultado: (Get-ScheduledTaskInfo -TaskName 'Tipti respaldo diario').LastTaskResult"
