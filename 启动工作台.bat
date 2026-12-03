@echo off
chcp 65001 >nul
title 本地短剧工作台
cd /d "%~dp0"
if not defined PORT set "PORT=8787"

where node >nul 2>nul
if errorlevel 1 (
  echo 未找到 Node.js。请先安装 Node.js 18 或更高版本，并重新打开这个窗口。
  pause
  exit /b 1
)

if not exist "ui\server.js" (
  echo 找不到 ui\server.js。请确认工作台文件完整。
  pause
  exit /b 1
)

netstat -ano | findstr ":%PORT% " | findstr "LISTENING" >nul
if not errorlevel 1 (
  echo 工作台已在运行，直接打开浏览器。
  start "" http://127.0.0.1:%PORT%
  exit /b
)

start "" /b powershell -NoProfile -Command "Start-Sleep 2; Start-Process 'http://127.0.0.1:%PORT%'"
echo 正在启动本地短剧工作台 http://127.0.0.1:%PORT%
echo 关闭本窗口即停止服务。
node ui\server.js
echo.
echo 服务已退出。若端口被占用，说明工作台已在运行：http://127.0.0.1:%PORT%
pause
