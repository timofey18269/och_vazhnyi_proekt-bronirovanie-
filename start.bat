@echo off
setlocal

where dotnet >nul 2>nul
if errorlevel 1 (
    echo Install the .NET 11 SDK and reopen this terminal.
    exit /b 1
)

where npm.cmd >nul 2>nul
if errorlevel 1 (
    echo Install Node.js with npm and reopen this terminal.
    exit /b 1
)

call npm.cmd --prefix "%~dp0server\Booking.Api\ClientApp" ci --no-audit --no-fund
if errorlevel 1 exit /b 1

dotnet run --project "%~dp0server\Booking.Api\Booking.Api.csproj" --launch-profile http -- %*
exit /b %errorlevel%
