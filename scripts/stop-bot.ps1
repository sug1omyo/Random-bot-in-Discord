$ErrorActionPreference = 'Stop'

# Stopping the scheduled task only ends its PowerShell window, so end the supervisor and bot too.
$taskName = 'OiCaiDiscordBot'
$runner = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'supervise.js')).Path

if (Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $taskName -TaskPath '\'
}

$nodes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'")
$supervisors = @($nodes | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($runner) })
$bots = @($nodes | Where-Object { $supervisors.ProcessId -contains $_.ParentProcessId })

# Supervisor first, otherwise it would start the bot again.
foreach ($process in $supervisors + $bots) {
    Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
}

if ($supervisors.Count) { 'Bot stopped.' } else { 'Bot was not running.' }
