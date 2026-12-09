@echo off
rem Starts CHRISTO CAFE and opens http://localhost:5800
setlocal
if exist "%~dp0app\dist\main.js" (
  rem Standalone package layout
  if exist "%ProgramData%\CHRISTO-CAFE\install.json" (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Start-ChristoCafe-Standalone.ps1"
  ) else (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Install-ChristoCafe-Standalone.ps1"
  )
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-ChristoCafe.ps1" %*
)
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" pause
exit /b %RESULT%
