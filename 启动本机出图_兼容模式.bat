@echo off
setlocal
for /d %%D in ("%~dp001_*") do (
    cd /d "%%~fD"
    "%%~fD\.venv\Scripts\python.exe" "%%~fD\comfy_compat.py"
    if errorlevel 1 pause
    goto :eof
)
echo Workbench folder not found.
pause
