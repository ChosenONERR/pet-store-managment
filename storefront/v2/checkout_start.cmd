@echo off
cd /d "%~dp0"
node checkout_desk.mjs --open
if errorlevel 1 pause
