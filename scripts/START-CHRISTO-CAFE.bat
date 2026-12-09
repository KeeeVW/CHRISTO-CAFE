@echo off
setlocal
set "STATE=%ProgramData%\CHRISTO-CAFE\install.json"
if exist "%STATE%" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "C:\CHRISTO-CAFE\scripts\Start-ChristoCafe-Standalone.ps1"
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Install-ChristoCafe-Standalone.ps1"
)
if errorlevel 1 pause
