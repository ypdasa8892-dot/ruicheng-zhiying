@echo off
chcp 65001 >nul 2>nul
rem ============================================================
rem  睿成智盈 · 生图工作台  —  本地一键启动
rem
rem  双击即可。核心逻辑在 scripts\launch.ps1
rem  传参：  启动.bat --stop     停止服务
rem          启动.bat --status   查看状态
rem ============================================================
setlocal EnableDelayedExpansion
cd /d "%~dp0"

set "PS1=%~dp0scripts\launch.ps1"
if not exist "%PS1%" (
    echo.
    echo   [X] 找不到 scripts\launch.ps1
    echo       请确认目录结构完整，或重新解压部署包。
    echo.
    pause
    exit /b 1
)

set "ARGS="
if /i "%~1"=="--stop"   set "ARGS=-Stop"
if /i "%~1"=="--status" set "ARGS=-Status"
if /i "%~1"=="--noopen" set "ARGS=-NoOpen"

rem 优先用 PowerShell 7（pwsh），没有则用系统自带的 Windows PowerShell
where pwsh >nul 2>nul
if not errorlevel 1 (
    pwsh -NoProfile -ExecutionPolicy Bypass -File "%PS1%" !ARGS!
) else (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%" !ARGS!
)

set "RC=%ERRORLEVEL%"

rem 只有正常启动（未停服务、未查状态）时才需要停顿看结果
if /i not "%~1"=="--stop" if /i not "%~1"=="--status" (
    echo.
    echo   按任意键关闭此窗口（服务继续在后台运行）
    pause >nul
)
exit /b %RC%
