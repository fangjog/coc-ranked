$ErrorActionPreference = 'Stop'
$runner = Join-Path $PSScriptRoot 'run-legend-history.ps1'
$engine = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 6) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 10)
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$nowCN = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8))
foreach ($slot in @(@('Collect','13:00:00'), @('Baseline','13:30:00'))) {
  $name = 'COC Ranked Legend History - ' + $slot[0]
  $start = [DateTimeOffset]::ParseExact(($nowCN.ToString('yyyy-MM-dd') + 'T' + $slot[1] + '+08:00'), 'yyyy-MM-ddTHH:mm:sszzz', [Globalization.CultureInfo]::InvariantCulture)
  # Register only future triggers. An after-hours installation can run Collect
  # on demand to archive the last closed league day without replaying Baseline.
  if ($start -le $nowCN) { $start = $start.AddDays(1) }
  $trigger = New-ScheduledTaskTrigger -Daily -At $start.LocalDateTime
  $trigger.StartBoundary = $start.ToString('yyyy-MM-ddTHH:mm:sszzz')
  $action = New-ScheduledTaskAction -Execute $engine -Argument ('-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + $runner + '" -Mode ' + $slot[0])
  Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
  Get-ScheduledTaskInfo -TaskName $name | Select-Object TaskName,NextRunTime
}
