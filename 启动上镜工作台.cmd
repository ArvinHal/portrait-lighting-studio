@echo off
setlocal
cd /d "%~dp0"
if exist ".venv\Scripts\pythonw.exe" goto run
py -3 -m venv .venv
if errorlevel 1 goto fail
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto fail
:run
".venv\Scripts\python.exe" fetch_model.py
if errorlevel 1 goto fail
".venv\Scripts\python.exe" access.py ensure
if errorlevel 1 goto fail
start "" ".venv\Scripts\pythonw.exe" "studio.py" --open
exit /b
:fail
echo Setup failed. Check Python and network access, then run this launcher again.
pause
