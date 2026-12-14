@echo off
setlocal
for /d %%D in ("%~dp001_*") do (
    cd /d "%%~fD"
    goto setup
)
echo Workbench folder not found.
goto failed
:setup
if not exist requirements.txt goto failed
if exist .venv\Scripts\python.exe (
    .venv\Scripts\python.exe -c "import fastapi,uvicorn,python_multipart,PIL" && goto ready
    echo An existing environment was found. Rename .venv to .venv-old before retrying.
    goto failed
)
where py >nul 2>nul
if errorlevel 1 (
    python -m venv .venv
) else (
    py -3 -m venv .venv
)
if errorlevel 1 goto failed
.venv\Scripts\python.exe -m pip install -r requirements.txt
if errorlevel 1 goto failed
:ready
echo Workbench ready. Open the workbench and check local devices in Settings.
pause
exit /b 0
:failed
echo Setup incomplete. Check Python and the internet connection.
pause
exit /b 1
