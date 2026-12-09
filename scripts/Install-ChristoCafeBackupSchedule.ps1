$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$taskName = 'CHRISTO CAFE Daily Backup'
$backupScript = Join-Path $PSScriptRoot 'Backup-ChristoCafe.ps1'
$outputDirectory = 'C:\CHRISTO-CAFE-Backups'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$backupScript`" -OutputDirectory `"$outputDirectory`" -Reason DAILY"

if (-not (Test-Path -LiteralPath $backupScript -PathType Leaf)) {
  throw "Backup script was not found: $backupScript"
}
if (-not (Test-Path -LiteralPath $powershell -PathType Leaf)) {
  throw "Windows PowerShell was not found: $powershell"
}

$existingTask = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existingTask) {
  $existingAction = $existingTask.Actions | Select-Object -First 1
  if (-not $existingAction -or
    $existingAction.Execute -ne $powershell -or
    $existingAction.Arguments -notlike "*$backupScript*") {
    throw "A scheduled task named '$taskName' already exists but is not this CHRISTO CAFE backup task. It was not changed."
  }
}

$taskUser = "$env:USERDOMAIN\$env:USERNAME"
$xmlSafe = {
  param([string]$Value)
  [System.Security.SecurityElement]::Escape($Value)
}
$startBoundary = (Get-Date -Hour 0 -Minute 0 -Second 0).ToString('yyyy-MM-ddTHH:mm:ss')
$xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Creates a CHRISTO CAFE PostgreSQL, CSV, and Excel backup once per Africa/Cairo business date after 08:00.</Description>
    <URI>\$taskName</URI>
  </RegistrationInfo>
  <Triggers>
    <CalendarTrigger>
      <StartBoundary>$startBoundary</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>
      <Repetition><Interval>PT15M</Interval><Duration>P1D</Duration><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>
    </CalendarTrigger>
    <LogonTrigger><Enabled>true</Enabled><UserId>$(& $xmlSafe $taskUser)</UserId></LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>$(& $xmlSafe $taskUser)</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <AllowHardTerminate>true</AllowHardTerminate>
    <ExecutionTimeLimit>PT2H</ExecutionTimeLimit>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>$(& $xmlSafe $powershell)</Command>
      <Arguments>$(& $xmlSafe $arguments)</Arguments>
      <WorkingDirectory>$(& $xmlSafe $root)</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@

Register-ScheduledTask `
  -TaskName $taskName `
  -Xml $xml `
  -Force | Out-Null

Write-Output "Installed '$taskName'. The task checks every 15 minutes after 08:00 Africa/Cairo and retries at user logon."
Write-Output "Backup destination: $outputDirectory"
Write-Output 'The scheduled task runs only while this Windows user is logged in and the local PostgreSQL service is available.'
