@echo off
rem Stops the CHRISTO CAFE servers. PostgreSQL and data are not touched.
setlocal
if exist "%~dp0app\dist\main.js" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Stop-ChristoCafe-Standalone.ps1"
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Stop-ChristoCafe.ps1" %*
)
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" pause
exit /b %RESULT%
