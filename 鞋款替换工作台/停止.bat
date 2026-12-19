@echo off
chcp 65001 >nul 2>nul
rem ============================================================
rem  睿成智盈 · 生图工作台  —  停止服务
rem ============================================================
setlocal EnableDelayedExpansion
cd /d "%~dp0"

set "PS1=%~dp0scripts\launch.ps1"
if not exist "%PS1%" (
    echo   [X] 找不到 scripts\launch.ps1
    pause
    exit /b 1
)

where pwsh >nul 2>nul
if not errorlevel 1 (
    pwsh -NoProfile -ExecutionPolicy Bypass -File "%PS1%" -Stop
) else (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%" -Stop
)

echo.
pause >nul
exit /b 0
