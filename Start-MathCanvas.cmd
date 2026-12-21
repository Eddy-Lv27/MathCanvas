@echo off
setlocal DisableDelayedExpansion
title MathCanvas

set "mathcanvas_python=%~dp0.venv-phase2\Scripts\python.exe"
pushd "%~dp0" || exit /b 1
if exist "%mathcanvas_python%" goto launch
python.exe -c "import sys; sys.exit(sys.version_info < (3,11))" >nul 2>&1
if not errorlevel 1 (
    set "mathcanvas_python=python.exe"
    goto launch
)
py.exe -3 -X utf8 -u -m scripts.start_mathcanvas %*
if errorlevel 9009 echo Please install Python 3.11 x64 and Node.js 24, then restart.
goto done
:launch
"%mathcanvas_python%" -X utf8 -u -m scripts.start_mathcanvas %*
:done
set "mathcanvas_result=%errorlevel%"
popd
if not "%mathcanvas_result%"=="0" if "%~1"=="" pause
exit /b %mathcanvas_result%
