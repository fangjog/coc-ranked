param([ValidateSet('Collect', 'Baseline')][string]$Mode = 'Collect')
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$electron = Join-Path $project 'node_modules\electron\dist\electron.exe'
$entry = Join-Path $PSScriptRoot 'legend-history.mjs'
if (-not (Test-Path -LiteralPath $electron -PathType Leaf)) { throw "Electron not found: $electron" }
if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw "Collector not found: $entry" }
$logRoot = Join-Path $env:APPDATA 'coc-ranked\legend-history\.work\logs'
[void][IO.Directory]::CreateDirectory($logRoot)
$stamp = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-dd')
$log = Join-Path $logRoot ("$stamp-$Mode.log")
# GitHub CLI may have been added to the user's PATH after Task Scheduler started.
$ghFolder = Join-Path $env:ProgramFiles 'GitHub CLI'
if (Test-Path -LiteralPath $ghFolder) { $env:Path += [IO.Path]::PathSeparator + $ghFolder }
$launchArgs = @($entry, '--publish')
if ($Mode -eq 'Baseline') { $launchArgs += '--baseline' }
else { $launchArgs += '--settled' }
Push-Location -LiteralPath $project
try {
  # Native warnings are diagnostic output; use the process exit code for retries.
  $ErrorActionPreference = 'Continue'
  & $electron @launchArgs 2>&1 | ForEach-Object { $_.ToString() } | Out-File -LiteralPath $log -Encoding utf8 -Append
  $exitCode = $LASTEXITCODE
  if ($exitCode -eq 0 -and $Mode -eq 'Baseline') {
    & $electron $entry '--rank-band' '--publish' 2>&1 | ForEach-Object { $_.ToString() } | Out-File -LiteralPath $log -Encoding utf8 -Append
    $exitCode = $LASTEXITCODE
  }
} finally {
  Pop-Location
}
exit $exitCode
