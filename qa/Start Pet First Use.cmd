@echo off
rem QA-only first-use entry. Double-click to launch the DELIVERED portable build with a brand
rem new, empty profile every time. It does not touch the official package, the daily profile or
rem any production source.
rem
rem Target: dist/portable/windows-magpie-first-use-20261128/Pet.exe
rem   version 0.1.0-magpie.20261128.1 (win32-x64), the currently delivered build.
rem Complete first-use setup in the pet bubble, starting with both Agent deployment choices.
rem
rem ASCII only on purpose: UTF-8 batch prompts get truncated after Electron exits.
setlocal
title AI Pet - QA first use (empty profile)

set "PET_EXE=%~dp0..\dist\portable\windows-magpie-first-use-20261128\Pet.exe"
if not exist "%PET_EXE%" goto missing-build

rem Same environment handling as the delivered Start Pet.cmd.
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="

rem Atomically claim a fresh profile: mkdir fails when the name is taken, so retry with a new one.
set "PET_ATTEMPT=0"
:new-profile
set /a PET_ATTEMPT+=1
rem Locale-independent name: three RANDOM draws, no date (the Windows short date format varies by locale).
set "PET_PROFILE=%TEMP%\pet-first-use-%RANDOM%%RANDOM%%RANDOM%"
mkdir "%PET_PROFILE%" 2>nul
if errorlevel 1 if %PET_ATTEMPT% lss 5 goto new-profile
if errorlevel 1 goto no-profile

echo QA first use - delivered build 0.1.0-magpie.20261128.1
echo Empty profile: %PET_PROFILE%
echo Expect the pet bubble to ask local or remote first, with no local Agent started yet.
echo.
start "" /d "%~dp0..\dist\portable\windows-magpie-first-use-20261128" "%PET_EXE%" --user-data-dir="%PET_PROFILE%"
exit /b 0

:missing-build
echo Delivered build not found:
echo   %PET_EXE%
echo Nothing was started. Check the portable folder name, then run this entry again.
pause
exit /b 1

:no-profile
echo Could not create a fresh profile under %TEMP%.
echo Nothing was started. Check that you can write to the TEMP directory, then run this entry again.
pause
exit /b 1
