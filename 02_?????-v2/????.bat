@echo off
chcp 65001 >nul 2>nul
rem ============================================================
rem  睿成智盈 · 生图工作台  —  重置管理员密码
rem
rem  用法：
rem    双击本文件              -> 把 admin 密码重置为随机强口令
rem    本文件 admin 新密码456  -> 指定账号与密码
rem ============================================================
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo.
echo   ============================================
echo    重置管理员密码
echo   ============================================
echo.

rem 先确认服务在跑（数据库被占用时改密码可能失败）
set "RUNNING=0"
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":5770" ^| findstr "LISTENING" 2^>nul') do set "RUNNING=1"

if "!RUNNING!"=="1" (
    echo   [!] 检测到服务正在运行，建议先停止再重置密码。
    echo       否则重置后需要重启服务才会生效。
    echo.
    choice /c YN /n /m "   是否继续？(Y/N) "
    if errorlevel 2 exit /b 0
)

echo.
if "%~2"=="" (
    echo   [..] 正在生成新的随机密码…
    node scripts\reset-admin.js "%~1"
) else (
    node scripts\reset-admin.js "%~1" "%~2"
)

echo.
echo   提示：重置后请重启服务，并用新密码登录。
echo.

choice /c YN /n /m "   现在重启服务？(Y/N) "
if errorlevel 2 goto :END

echo.
call "%~dp0停止.bat"
timeout /t 2 /nobreak >nul
call "%~dp0启动.bat" --noopen

:END
echo.
pause >nul
exit /b 0
