param(
  [string]$ApiUrl = 'https://navlight.rogainizer.com/api'
)

$ErrorActionPreference = 'Stop'
$frontendDir = Join-Path $PSScriptRoot 'Navlight-Booking'

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  throw 'npm is required but was not found in PATH.'
}

if (-not (Test-Path -LiteralPath (Join-Path $frontendDir 'node_modules'))) {
  throw "Frontend dependencies are missing. Run npm install in $frontendDir first."
}

$previousApiUrl = $env:VITE_API_URL
Push-Location $frontendDir
try {
  $env:VITE_API_URL = $ApiUrl
  Write-Warning "The frontend will use $ApiUrl. Changes will affect production data."
  Write-Host 'Starting frontend only. Press Ctrl+C to stop.'
  npm run dev
  if ($LASTEXITCODE -ne 0) {
    throw "Frontend exited with code $LASTEXITCODE."
  }
}
finally {
  Pop-Location
  $env:VITE_API_URL = $previousApiUrl
}
