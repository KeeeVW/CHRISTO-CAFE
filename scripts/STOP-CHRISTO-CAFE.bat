@echo off
setlocal
if exist "%ProgramData%\CHRISTO-CAFE\install.json" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\CHRISTO-CAFE\scripts\Stop-ChristoCafe-Standalone.ps1"
) else (
  echo CHRISTO CAFE is not installed. No database or process was changed.
  pause
)
