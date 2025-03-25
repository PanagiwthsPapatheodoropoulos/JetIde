@echo off
title JetIDE - Universal JetBrains Desktop IDE
cd /d "%~dp0"
call npm run tauri:dev
