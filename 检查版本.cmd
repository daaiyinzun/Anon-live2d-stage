@echo off
setlocal
chcp 65001 >nul
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\check-version.ps1"
set "exitCode=%ERRORLEVEL%"
echo.
pause
exit /b %exitCode%
