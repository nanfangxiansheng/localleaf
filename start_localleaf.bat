@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
set "PAPER_DIR=%~1"
set "PORT=%~2"
if "%PORT%"=="" set "PORT=8765"

echo Starting LocalLeaf on http://127.0.0.1:%PORT%/ ...
start "" "http://127.0.0.1:%PORT%/"

where python >nul 2>&1
if %ERRORLEVEL%==0 (
    if "%PAPER_DIR%"=="" (
        python "%SCRIPT_DIR%server.py" --port %PORT%
    ) else (
        python "%SCRIPT_DIR%server.py" --dir "%PAPER_DIR%" --port %PORT%
    )
) else (
    if "%PAPER_DIR%"=="" (
        py -3 "%SCRIPT_DIR%server.py" --port %PORT%
    ) else (
        py -3 "%SCRIPT_DIR%server.py" --dir "%PAPER_DIR%" --port %PORT%
    )
)
