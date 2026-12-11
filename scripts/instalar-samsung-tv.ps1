<#
.SYNOPSIS
  Instala o actualiza TeleLibre en un Samsung Smart TV (Tizen) por Wi-Fi.

.DESCRIPTION
  1. Usa Apps2Samsung CLI (descarga la versión oficial Win x64 si no está presente).
  2. Descarga TeleLibre-Samsung.wgt desde GitHub Pages (o usa -Wgt con una ruta local).
  3. Si no indicas -TvIp, busca automáticamente el Samsung TV listo en tu red Wi-Fi.
  4. Instala y abre TeleLibre conservando Mi lista, perfiles y Continuar viendo.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\instalar-samsung-tv.ps1 -TvIp 192.168.11.239
#>
param(
  [string]$TvIp = '',
  [string]$Wgt = ''
)

$ErrorActionPreference = 'Stop'
$WgtUrl = 'https://edwin042331-hue.github.io/telelibre/TeleLibre-Samsung.wgt'
$CliZipUrl = 'https://github.com/Apps2Samsung/Apps2Samsung/releases/download/v3.3.1/Apps2Samsung.Cli-v3.3.1-win-x64.zip'
$AppId = 'TLbre2026x.TeleLibre'

# 1. Buscar o descargar Apps2Samsung CLI
$cli = Join-Path $env:USERPROFILE 'tools\apps2samsung-cli\apps2samsung-cli.exe'
if (-not (Test-Path $cli)) {
  $work = Join-Path $env:LOCALAPPDATA 'telelibre\apps2samsung-cli'
  $cli = Join-Path $work 'apps2samsung-cli.exe'
  if (-not (Test-Path $cli)) {
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    Write-Host 'Descargando Apps2Samsung CLI...'
    $zip = Join-Path $work 'Apps2Samsung.Cli.zip'
    curl.exe -fsSL -L -o $zip $CliZipUrl
    Expand-Archive $zip -DestinationPath $work -Force
    Remove-Item $zip -Force
  }
}

# 2. Detectar Samsung TV si no se pasó -TvIp
if (-not $TvIp) {
  Write-Host 'Buscando Samsung TV en la red Wi-Fi...'
  $scanOut = & $cli scan --plain 2>&1
  foreach ($line in $scanOut) {
    if ($line -match '^\s*(\d+\.\d+\.\d+\.\d+)\s+ready\b') {
      $TvIp = $Matches[1]
      break
    }
  }
  if (-not $TvIp) {
    throw 'No se encontró ningún Samsung TV listo. Activa Developer Mode (Apps -> 12345) o pasa -TvIp.'
  }
  Write-Host "TV encontrado: $TvIp"
}

# 3. Paquete .wgt
$wgtPath = $Wgt
$downloaded = $false
if (-not $wgtPath) {
  $cacheDir = Join-Path $env:LOCALAPPDATA 'telelibre'
  New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
  $wgtPath = Join-Path $cacheDir 'TeleLibre-Samsung.wgt'
  Write-Host 'Descargando última versión de TeleLibre-Samsung.wgt...'
  curl.exe -fsSL -L -o $wgtPath $WgtUrl
  $downloaded = $true
}
if (-not (Test-Path $wgtPath)) { throw "No existe el paquete: $wgtPath" }

# 4. Verificar si ya existe certificado Tizen o Samsung en esta PC
$certCheck = & $cli cert --tv $TvIp --plain 2>&1 | Out-String
$installArgs = @('install', $wgtPath, '--tv', $TvIp, '--launch', '--yes')
if ($certCheck -match 'Tizen - Public' -or $certCheck -match 'is not covered yet') {
  $installArgs += @('--tizen-cert', 'public')
}

Write-Host "Instalando TeleLibre en $TvIp..."
& $cli @installArgs
if ($LASTEXITCODE -ne 0) { throw "Error instalando en Samsung TV (código $LASTEXITCODE)" }

Write-Host 'Verificando en el TV...'
& $cli installed --tv $TvIp --plain | Select-String -Pattern $AppId
Write-Host 'TeleLibre instalada y abierta en Samsung TV.'

if ($downloaded -and (Test-Path $wgtPath)) { Remove-Item $wgtPath -Force }
