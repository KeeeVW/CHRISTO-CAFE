@echo off
setlocal
call "%~dp0stop.bat"
if errorlevel 1 exit /b %ERRORLEVEL%
timeout /t 2 /nobreak >nul
call "%~dp0start.bat" %*
exit /b %ERRORLEVEL%
