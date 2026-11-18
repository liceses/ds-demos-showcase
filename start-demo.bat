@echo off
rem demo-kit: double-click to build and start the local acceptance environment.
rem   start-demo.bat                 = up (rebuild db, build backend, start 3 processes)
rem   start-demo.bat status|stop|db  = same actions as env.ps1
rem   start-demo.bat -KeepData ...   = extra pwsh args are passed through (action defaults to up)
rem Set DEMO_KIT_NO_PAUSE=1 to skip the final pause (automated runs).
setlocal
chcp 65001 >nul
title demo-kit: build and start
cd /d "%~dp0"

set "ACTION=up"
for %%a in (up status stop db) do if /i "%~1"=="%%a" set "ACTION=%%a"
set "FIRST=%~1"
set "ARGS=%*"
if "%ARGS%"=="" set "ARGS=up"
if "%FIRST%"=="" goto :args_ready
if "%FIRST:~0,1%"=="-" set "ARGS=up %*"
:args_ready

where pwsh >nul 2>nul
if errorlevel 1 (
  echo [FAILED] PowerShell 7 ^(pwsh^) not found. Install: winget install --id Microsoft.PowerShell
  goto :fail
)

echo [demo-kit] action=%ACTION%
echo [demo-kit] repo=%CD%
echo.

pwsh -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\demo-kit\env.ps1" %ARGS%
if errorlevel 1 goto :fail

set "URL=http://127.0.0.1:5173"
if defined WEB_PORT set "URL=http://127.0.0.1:%WEB_PORT%"
if /i "%ACTION%"=="up" (
  echo.
  echo [demo-kit] ready: %URL%
  start "" "%URL%"
  echo [demo-kit] stop: double-click stop-demo.bat
)
echo.
if not defined DEMO_KIT_NO_PAUSE pause
exit /b 0

:fail
echo.
echo [FAILED] see logs: %TEMP%\demo-kit-run\*.log
if not defined DEMO_KIT_NO_PAUSE pause
exit /b 1
