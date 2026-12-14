@echo off
setlocal
cd /d %~dp0
if exist .env (
  for /f "usebackq tokens=1,* delims==" %%a in (".env") do (
    if not "%%a"=="" if not "%%a"=="#" set %%a=%%b
  )
)
python server.py