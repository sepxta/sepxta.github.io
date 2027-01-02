@echo off
rem Abre el Punto de Venta e imprime directo, sin mostrar la ventana de impresion.
rem Usa la impresora predeterminada de Windows y un perfil de Chrome propio.
start "" chrome.exe --user-data-dir="%LOCALAPPDATA%\PuntoDeVenta" --no-first-run --no-default-browser-check --kiosk-printing --start-maximized --app=https://sepxta.github.io/
