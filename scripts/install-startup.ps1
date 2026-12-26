$ErrorActionPreference = 'Stop'

$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$node = (Get-Command node.exe -CommandType Application -TotalCount 1).Source
$taskName = 'OiCaiDiscordBot'
$account = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$runner = Join-Path $PSScriptRoot 'supervise.js'
$escapedNode = $node.Replace("'", "''")
$escapedRunner = $runner.Replace("'", "''")
$argument = "-NoLogo -NoProfile -WindowStyle Hidden -Command `"`$ErrorActionPreference = 'Stop'; & '$escapedNode' '$escapedRunner'; exit `$LASTEXITCODE`""

if (-not (Test-Path -LiteralPath (Join-Path $project '.env') -PathType Leaf)) {
    throw 'Missing project .env file.'
}

$existing = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
if ($existing -and ($existing.Actions.Count -ne 1 -or $existing.Actions.WorkingDirectory -ne $project `
        -or -not ([string]$existing.Actions.Arguments).Contains("'$escapedRunner'"))) {
    throw "Scheduled task '$taskName' already exists for a different command."
}

if (-not $existing -or $existing.Actions.Arguments -ne $argument) {
    $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
        -Argument $argument -WorkingDirectory $project
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
    $principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
        -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal `
        -Settings $settings -Force -Description 'Start and supervise OiCai Discord Bot when its Windows user signs in.' | Out-Null
}

Start-ScheduledTask -TaskName $taskName -TaskPath '\'
Get-ScheduledTask -TaskName $taskName -TaskPath '\' | Select-Object TaskName, State
