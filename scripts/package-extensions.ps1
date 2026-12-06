param(
    [string]$ChromeDeviceId = "Chrome-PC1",
    [string]$BraveDeviceId = "Brave-PC2"
)

$ErrorActionPreference = "Stop"
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$source = Join-Path $projectRoot "extension"
$dist = Join-Path $projectRoot "dist"
$staging = Join-Path $dist ".staging"

if (Test-Path $dist) {
    Remove-Item $dist -Recurse -Force
}
New-Item -ItemType Directory -Path $staging -Force | Out-Null

function New-ExtensionPackage {
    param(
        [string]$Browser,
        [string]$DeviceId
    )

    $packageFolder = Join-Path $staging $Browser
    Copy-Item $source $packageFolder -Recurse

    $configPath = Join-Path $packageFolder "config.js"
    $config = Get-Content $configPath -Raw
    $config = $config -replace 'deviceId: "[^"]+"', "deviceId: `"$DeviceId`""
    Set-Content -Path $configPath -Value $config -Encoding utf8NoBOM

    $archive = Join-Path $dist "BrowserSync-$Browser.zip"
    Compress-Archive -Path (Join-Path $packageFolder "*") -DestinationPath $archive
    Write-Host "Criado: $archive"
}

New-ExtensionPackage -Browser "Chrome" -DeviceId $ChromeDeviceId
New-ExtensionPackage -Browser "Brave" -DeviceId $BraveDeviceId
Remove-Item $staging -Recurse -Force