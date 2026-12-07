@echo off
cd /d "%~dp0"
set "HOST=0.0.0.0"
set "PORT=3107"
set "DATA_DIR=%~dp0data"
node server.js
pause
