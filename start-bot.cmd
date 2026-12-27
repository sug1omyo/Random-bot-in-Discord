@echo off
rem Runs the bot in the background and at every Windows sign-in.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-startup.ps1"
pause
