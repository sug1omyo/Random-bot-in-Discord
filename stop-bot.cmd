@echo off
rem Stops the background bot until start-bot.cmd or the next Windows sign-in.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\stop-bot.ps1"
pause
