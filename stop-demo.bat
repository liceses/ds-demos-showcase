@echo off
rem demo-kit: double-click to stop the processes this kit started (nothing else).
setlocal
chcp 65001 >nul
title demo-kit: stop
cd /d "%~dp0"

where pwsh >nul 2>nul
if errorlevel 1 (
  echo [FAILED] PowerShell 7 ^(pwsh^) not found. Install: winget install --id Microsoft.PowerShell
  goto :done
)

pwsh -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\demo-kit\env.ps1" stop %*
:done
echo.
if not defined DEMO_KIT_NO_PAUSE pause
