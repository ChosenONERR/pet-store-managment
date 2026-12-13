@echo off
setlocal
set "STOREFRONT_RUNTIME=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies"
set "STOREFRONT_NODE=node.exe"
if exist "%STOREFRONT_RUNTIME%\node\bin\node.exe" set "STOREFRONT_NODE=%STOREFRONT_RUNTIME%\node\bin\node.exe"
if defined PETSTAR_STOREFRONT_PYTHON goto launch
if exist "%STOREFRONT_RUNTIME%\python\python.exe" set "PETSTAR_STOREFRONT_PYTHON=%STOREFRONT_RUNTIME%\python\python.exe"
:launch
"%STOREFRONT_NODE%" "%~dp0run.mjs" --open-local
if errorlevel 1 pause
endlocal
