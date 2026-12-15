<#
.SYNOPSIS
  Copies ONLY the menu of THIS computer (categories, products, prices, product
  options) into the standalone package's "transfer" folder. The installer on the
  cafe computer adds them to the new system.

.DESCRIPTION
  Reads the database without changing anything. Sales, shifts, users, expenses,
  inventory and other records are NOT copied. Leftover test products named
  "TEST ... <timestamp>" are skipped.

.PARAMETER PackagePath
  The standalone package folder. Default: release\CHRISTO-CAFE-Standalone.
#>
param(
  [string]$PackagePath = (Join-Path (Split-Path -Parent $PSScriptRoot) 'release\CHRISTO-CAFE-Standalone')
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$environmentPath = Join-Path $projectRoot '.env'
$apiRoot = Join-Path $projectRoot 'apps\api'
$previousEnvironmentFile = $env:CHRISTO_CAFE_ENV_FILE

try {
  if (-not (Test-Path -LiteralPath (Join-Path $PackagePath 'Install-ChristoCafe.bat') -PathType Leaf)) {
    throw "The standalone package was not found at $PackagePath. Build it first with scripts\New-ChristoCafePackage.ps1."
  }
  if (-not (Test-Path -LiteralPath $environmentPath -PathType Leaf)) {
    throw "This computer's configuration file was not found: $environmentPath"
  }
  $node = (Get-Command node.exe -ErrorAction Stop).Source

  $transfer = Join-Path $PackagePath 'transfer'
  New-Item -ItemType Directory -Path $transfer -Force | Out-Null
  $catalogFile = Join-Path $transfer 'products.json'

  Write-Host 'Reading the products and prices (nothing is changed)...' -ForegroundColor Cyan
  $env:CHRISTO_CAFE_ENV_FILE = $environmentPath
  Push-Location $apiRoot
  try {
    $output = & $node (Join-Path $apiRoot 'scripts\catalog-transfer.cjs') export $catalogFile 2>&1
    if ($LASTEXITCODE -ne 0) { throw "Could not read the products: $($output -join ' ')" }
  } finally {
    Pop-Location
  }
  $counts = ($output | Where-Object { "$_" -match '^\{' } | Select-Object -Last 1) | ConvertFrom-Json

  Write-Host ''
  Write-Host "Products ready for the cafe computer: $catalogFile" -ForegroundColor Green
  Write-Host "  Categories: $($counts.categories)"
  Write-Host "  Products:   $($counts.products) ($($counts.priced) with a price)"
  Write-Host ''
  Write-Host 'Only the menu is copied: no sales, shifts, users, expenses or stock.'
} catch {
  Write-Host "Export failed: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  if ($null -eq $previousEnvironmentFile) {
    Remove-Item Env:\CHRISTO_CAFE_ENV_FILE -ErrorAction SilentlyContinue
  } else {
    $env:CHRISTO_CAFE_ENV_FILE = $previousEnvironmentFile
  }
}
