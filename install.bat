@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
where.exe node.exe >nul 2>nul
if errorlevel 1 (
  echo Установите Node.js 22.18+ LTS или 24+ LTS с npm.
  goto error
)
node.exe scripts\launch.mjs install
if errorlevel 1 goto error
popd
exit /b 0
:error
popd
if not defined MONITOR_NO_BROWSER pause
exit /b 1
