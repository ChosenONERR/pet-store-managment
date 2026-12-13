@echo off
setlocal
set "PETSTAR_MINI_NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if not exist "%PETSTAR_MINI_NODE%" set "PETSTAR_MINI_NODE=node.exe"
"%PETSTAR_MINI_NODE%" "%~dp0mini_local.mjs"
if errorlevel 1 pause
endlocal
