@echo off
setlocal
cd /d "%~dp0"
py server.py
if errorlevel 1 pause
