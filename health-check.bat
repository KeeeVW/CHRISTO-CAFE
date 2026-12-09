@echo off
rem Read-only check of PostgreSQL, the API, the web page and the ports.
setlocal
if exist "%~dp0app\dist\main.js" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Test-ChristoCafeHealth.ps1" %*
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Check-ChristoCafe.ps1" %*
)
set "RESULT=%ERRORLEVEL%"
pause
exit /b %RESULT%
