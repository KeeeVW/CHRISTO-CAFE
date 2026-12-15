@echo off
rem Copies ONLY the products and prices of this computer into
rem release\CHRISTO-CAFE-Standalone\transfer for the cafe computer. Nothing here is changed.
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Export-ChristoCafeTransferData.ps1" %*
pause
