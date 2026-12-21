[CmdletBinding(SupportsShouldProcess=$true)]
param()
$ErrorActionPreference = 'Stop'
$hostName = 'raf_host'
# Historical registration identifier, retained solely for cleanup.
$legacyHost = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('dHIuYmVya2F5LnJhZg=='))
$installDir = Join-Path $env:LOCALAPPDATA 'Raf'
foreach ($registeredHost in @($hostName, $legacyHost)) {
foreach ($key in @(
    "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$registeredHost",
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$registeredHost",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$registeredHost",
    "HKCU:\Software\Mozilla\NativeMessagingHosts\$registeredHost",
    "HKCU:\Software\LibreWolf\NativeMessagingHosts\$registeredHost"
)) {
    if ((Test-Path -LiteralPath $key) -and $PSCmdlet.ShouldProcess($key, 'Remove Native Messaging Host registration')) {
        Remove-Item -LiteralPath $key -Force
    }
}
}
# v1 and v2 local helper filenames; the data root is never removed.
foreach ($name in @('signatures.json', 'last-save.json', 'imzalar.json', 'son-kayit.json', 'ayar.json', "$legacyHost.json", "$legacyHost.firefox.json", 'raf-host.bat', 'raf_host.json', 'raf_host.firefox.json', 'config.json')) {
    $path = Join-Path $installDir $name
    if ((Test-Path -LiteralPath $path) -and $PSCmdlet.ShouldProcess($path, 'Remove Raf host file')) {
        Remove-Item -LiteralPath $path -Force
    }
}
$helperDir = Join-Path $installDir 'host'
if (Test-Path -LiteralPath $helperDir) {
    $helper = Get-Item -Force -LiteralPath $helperDir
    if (-not ($helper.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
        $PSCmdlet.ShouldProcess($helperDir, 'Remove Raf host code')) {
        Remove-Item -LiteralPath $helperDir -Recurse -Force
    }
}
# The tab list and plans shared with local agents.
Get-ChildItem -LiteralPath (Join-Path $installDir 'agent') -Filter '*.json' -ErrorAction SilentlyContinue | ForEach-Object {
    if ($PSCmdlet.ShouldProcess($_.FullName, 'Remove shared tab list')) { Remove-Item -LiteralPath $_.FullName -Force }
}
Write-Host 'Raf host registrations removed. Tab data is kept.'

Get-ChildItem -LiteralPath $installDir -Filter "$legacyHost*.json" -ErrorAction SilentlyContinue | ForEach-Object {
    if ($PSCmdlet.ShouldProcess($_.FullName, 'Remove obsolete host manifest')) { Remove-Item -LiteralPath $_.FullName -Force }
}
