@echo off
setlocal
cd /d "%~dp0..\.." || exit /b 1
node storefront\v2\checkout_trial_codes.mjs --trial
pause
