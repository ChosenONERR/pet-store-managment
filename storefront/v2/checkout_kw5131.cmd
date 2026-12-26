@echo off
setlocal
cd /d "%~dp0..\.." || exit /b 1
node storefront\v2\checkout_release_labels.mjs --issue "D:/CodexData/cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe" kw5131
pause
