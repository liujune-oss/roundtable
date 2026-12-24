@echo off
setlocal
cd /d "%~dp0"
if exist "%LOCALAPPDATA%\agy\bin\agy.exe" set "PATH=%LOCALAPPDATA%\agy\bin;%PATH%"
for /f "delims=" %%D in ('powershell.exe -NoProfile -Command "Get-ChildItem -LiteralPath (Join-Path $env:LOCALAPPDATA 'OpenAI\Codex\bin') -Recurse -Filter codex.exe -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1 -ExpandProperty DirectoryName"') do set "PATH=%%D;%PATH%"
if not defined PORT set "PORT=4317"
if not defined ROUNDTABLE_DATA set "ROUNDTABLE_DATA=%LOCALAPPDATA%\Roundtable\meetings"
curl.exe -fsS --max-time 2 "http://127.0.0.1:%PORT%/api/import-info" 2>nul | findstr /c:"roundtable-brief-v1" >nul
if not errorlevel 1 (
  start "" "http://127.0.0.1:%PORT%/"
  exit /b 0
)
call npm.cmd run build || (pause & exit /b 1)
start "" /b powershell.exe -NoProfile -Command "$url='http://127.0.0.1:%PORT%/'; for($i=0;$i -lt 20;$i++){try{if((Invoke-RestMethod ($url+'api/import-info')).protocol -eq 'roundtable-brief-v1'){Start-Process $url; break}}catch{}; Start-Sleep -Milliseconds 300}"
node server/main.ts
if errorlevel 1 pause
