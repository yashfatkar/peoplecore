@echo off
cd /d "%~dp0"
if not exist .env copy .env.example .env >nul
set "PORT=3007"
for /f "tokens=2 delims==" %%p in ('findstr /b "WEB_PORT=" .env') do set "PORT=%%p"
echo Starting PeopleCore. The first time takes a few minutes...
docker compose up --build -d --wait
if errorlevel 1 (
  echo.
  echo It did not start. Read the last error lines above:
  echo  - "port is already allocated": another program uses port %PORT%.
  echo    Open the .env file, change WEB_PORT to another number such as 3010, save, and try again.
  echo  - "cannot connect" or "daemon": open Docker Desktop, wait until it is running, and try again.
  pause
  exit /b 1
)
start http://localhost:%PORT%
echo PeopleCore is open at http://localhost:%PORT%
echo To stop it, run: docker compose down
pause
