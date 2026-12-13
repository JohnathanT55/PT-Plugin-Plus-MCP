@echo off
setlocal
if not defined VSCMD_VER (
  call "%PTPP_VCVARS%" >nul
  if errorlevel 1 exit /b 1
)
cd /d "%~dp0"
set "OUT=..\..\dist\windows-x64"
set "OBJ=..\..\dist\native"
if not exist "%OBJ%" mkdir "%OBJ%"
set "FLAGS=/nologo /std:c++17 /utf-8 /DUNICODE /D_UNICODE /MT /O1 /EHsc /W4"
rc /nologo /fo "%OBJ%\Tray.res" Tray.rc || exit /b 1
cl %FLAGS% /Fo"%OBJ%\Protect.obj" /Fe"%OUT%\app\protect.exe" Protect.cpp crypt32.lib /link /subsystem:console || exit /b 1
cl %FLAGS% /Fo"%OBJ%\Tray.obj" /Fe"%OUT%\PTPP-MCP.exe" Tray.cpp "%OBJ%\Tray.res" user32.lib shell32.lib advapi32.lib ole32.lib /link /subsystem:windows /manifest:no || exit /b 1
