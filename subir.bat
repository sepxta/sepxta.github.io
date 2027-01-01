@echo off
rem Sube a GitHub los cambios de esta carpeta
cd /d "%~dp0"
git add .
git commit -m "Actualizacion %date% %time%"
git push
if errorlevel 1 (
  echo.
  echo *** NO SE PUDO SUBIR. Copia este mensaje y mandaselo a Claude. ***
) else (
  echo.
  echo *** LISTO. En un par de minutos estara publicado. ***
)
pause
