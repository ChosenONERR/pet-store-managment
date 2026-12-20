@echo off
cd /d "%~dp0..\.."
node storefront/v2/checkout_p3_live.mjs desk --open
if errorlevel 1 pause
