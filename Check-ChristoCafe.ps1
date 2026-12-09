<#
.SYNOPSIS
  Checks every part of CHRISTO CAFE on this computer and reports PASS/FAIL.

.DESCRIPTION
  Read-only: it starts, stops and changes nothing. Checks the PostgreSQL service,
  the database (authenticated query), the API, the web page and its files, the
  browser-to-API connection, the sign-in endpoint, port ownership and duplicate
  processes. Exit code 0 means everything passed.
#>
param([switch]$Quiet)

$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'scripts\lib\ChristoCafe.Runtime.psm1') -Force
$results = [Collections.Generic.List[object]]::new()

function Add-Result([string]$Check, [bool]$Passed, [string]$Detail) {
  $results.Add([pscustomobject]@{ Check = $Check; Result = if ($Passed) { 'PASS' } else { 'FAIL' }; Detail = $Detail })
}

try {
  $config = Get-ChristoCafeConfig
  Add-Result 'Configuration (.env)' $true "Database $($config.DatabaseName) on $($config.DatabaseHost):$($config.DatabasePort); app $($config.AppUrl)"
} catch {
  Add-Result 'Configuration (.env)' $false $_.Exception.Message
  $results | Format-Table -AutoSize -Wrap
  exit 1
}

$service = Get-Service -Name $config.PostgresService -ErrorAction SilentlyContinue
if ($service) {
  $startType = (Get-CimInstance Win32_Service -Filter "Name = '$($config.PostgresService)'").StartMode
  Add-Result 'PostgreSQL service' ($service.Status -eq 'Running') "$($config.PostgresService): $($service.Status), start mode $startType"
  if ($startType -ne 'Auto') {
    Add-Result 'PostgreSQL starts with Windows' $false "Start mode is $startType; set it to Automatic so the database is ready after a restart."
  }
} else {
  Add-Result 'PostgreSQL service' $false "Service '$($config.PostgresService)' is not installed."
}

try {
  $node = Get-NodeExecutable
  $database = Test-DatabaseReady -Config $config -Node $node
  Add-Result 'Database query' $database.Ready $database.Detail
} catch {
  Add-Result 'Database query' $false $_.Exception.Message
}

$apiUrl = "http://$($config.ApiHost):$($config.ApiPort)"
$apiHealth = Invoke-LocalHttp "$apiUrl/api/health"
Add-Result 'API (port 3100)' (Test-ApiHealthy $apiUrl) "GET $apiUrl/api/health -> $(if ($apiHealth.Status) { "$($apiHealth.Status) $($apiHealth.Body)" } else { 'no answer' })"

Add-Result 'Web page and files (port 5800)' (Test-WebHealthy $config.AppUrl) "GET $($config.AppUrl) plus its script/style files and /api through the web server"

$me = Invoke-LocalHttp "$($config.AppUrl)api/auth/me"
$authOk = $me.Status -eq 401 -and $me.Body -match 'Sign in is required'
Add-Result 'Sign-in endpoint' $authOk "GET /api/auth/me without a session -> $(if ($me.Status) { $me.Status } else { 'no answer' }) (expected 401)"

foreach ($port in $config.ApiPort, $config.WebPort) {
  $owner = Get-PortOwner $port
  $loopbackOnly = $owner -and -not ($owner.Addresses | Where-Object { $_ -notin @('127.0.0.1', '::1') })
  $detail = if ($owner) { "$(Format-PortOwner $owner); listening on $($owner.Addresses -join ', ')" } else { 'nothing is listening' }
  Add-Result "Port $port owner" ([bool]($owner -and $owner.Role -and $loopbackOnly)) $detail
}

$processes = @(Get-ChristoCafeProcesses -Role any | Where-Object { $_.Name -eq 'node.exe' })
foreach ($role in 'api', 'web') {
  $count = @($processes | Where-Object ChristoCafeRole -eq $role).Count
  Add-Result "Single $role process" ($count -eq 1) "$count CHRISTO CAFE $role process(es) running"
}

if (-not $Quiet) { $results | Format-Table -AutoSize -Wrap }
$failed = @($results | Where-Object Result -eq 'FAIL')
if ($failed) {
  if (-not $Quiet) { Write-Host "$($failed.Count) check(s) failed." -ForegroundColor Red }
  exit 1
}
if (-not $Quiet) { Write-Host "All checks passed. Open $($config.AppUrl)" -ForegroundColor Green }
exit 0
