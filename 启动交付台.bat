@echo off
for /d %%D in ("%~dp001_*") do (
    cd /d "%%~fD"
    "%%~fD\.venv\Scripts\python.exe" "%%~fD\run_server.py" --open
    if errorlevel 1 pause
    goto :eof
)
echo Workbench folder not found.
pause
