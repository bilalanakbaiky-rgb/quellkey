# Runs the keeper and restarts it whenever it exits. Stop with Ctrl+C.
#   powershell -ExecutionPolicy Bypass -File scripts\run-keeper.ps1 -Network mainnet
# Settings (POLL_MS, BATCH, TG_BOT_TOKEN, TG_CHAT_ID, MIN_BALANCE, DRY_RUN) come from .env or the environment.
param([ValidateSet("testnet", "mainnet", "local")][string]$Network = "mainnet")

Set-Location (Join-Path $PSScriptRoot "..")
$env:ONCE = "0"
while ($true) {
    Write-Host "$(Get-Date -Format o) starting keeper on $Network"
    npx hardhat run scripts/keeper.js --network $Network
    Write-Host "$(Get-Date -Format o) keeper exited (code $LASTEXITCODE); restarting in 15 s"
    Start-Sleep -Seconds 15
}
