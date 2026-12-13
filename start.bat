@echo off
setlocal
title Pairs Server - BigONE vs Binance
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto nonode

powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"
if not errorlevel 1 goto running

echo Starting Pairs server...
echo Open http://localhost:8080/ in your browser.
echo Keep this window open. Press Ctrl+C to stop the server.
echo.

start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://localhost:8080/'"

node server.js

echo.
echo Server stopped.
pause
exit /b 0

:running
echo Server is already running.
echo Opening http://localhost:8080/ ...
start "" http://localhost:8080/
exit /b 0

:nonode
echo.
echo [ERROR] Node.js was not found on this computer.
echo Install Node.js from https://nodejs.org and run this file again.
echo.
pause
exit /b 1
