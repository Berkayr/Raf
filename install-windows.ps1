[CmdletBinding(SupportsShouldProcess=$true)]
param(
    [string]$DataRoot = (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Raf'),
    [string]$Python,
    [ValidateSet('chromium', 'firefox', 'librewolf', 'all')]
    [string]$Browser = 'chromium'
)
$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$hostName = 'raf_host'
# Historical registration identifier, retained solely for cleanup.
$legacyHost = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('dHIuYmVya2F5LnJhZg=='))
$extensionId = 'cmaeobgbijmgkiplaoleppfheiggdkmn'
# Chrome Web Store install.
$storeId = 'ebaomeoikfoobbmoehibkippljgjieni'
# Microsoft Edge Add-ons install.
$edgeStoreId = 'hhbnalmljdcanahnhdmacgkjngkebkpa'
$firefoxId = 'raf@raf.local'
$installDir = Join-Path $env:LOCALAPPDATA 'Raf'
$launcher = Join-Path $installDir 'raf-host.bat'
$manifestPath = Join-Path $installDir 'raf_host.json'
$firefoxManifestPath = Join-Path $installDir 'raf_host.firefox.json'
$configPath = Join-Path $installDir 'config.json'
$chromium = $Browser -in @('chromium', 'all')
$gecko = $Browser -in @('firefox', 'librewolf', 'all')
$registry = @()
if ($chromium) {
    $registry += @{Key = "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$hostName"; Manifest = $manifestPath}
    $registry += @{Key = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"; Manifest = $manifestPath}
    $registry += @{Key = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostName"; Manifest = $manifestPath}
}
if ($gecko) {
    $registry += @{Key = "HKCU:\Software\Mozilla\NativeMessagingHosts\$hostName"; Manifest = $firefoxManifestPath}
}
if ($Browser -in @('librewolf', 'all')) {
    $registry += @{Key = "HKCU:\Software\LibreWolf\NativeMessagingHosts\$hostName"; Manifest = $firefoxManifestPath}
}
$manifest = @{name=$hostName; description='Raf Markdown native host'; path=$launcher; type='stdio'; allowed_origins=@("chrome-extension://$extensionId/", "chrome-extension://$storeId/", "chrome-extension://$edgeStoreId/")} | ConvertTo-Json -Depth 4
$firefoxManifest = @{name=$hostName; description='Raf Markdown native host'; path=$launcher; type='stdio'; allowed_extensions=@($firefoxId)} | ConvertTo-Json -Depth 4
$config = [ordered]@{}
# v1 configuration filename and key-mapping table.
$legacyConfig = Join-Path $installDir 'ayar.json'
$readConfig = if (Test-Path -LiteralPath $configPath) { $configPath } else { $legacyConfig }
$legacyKeys = @{veri_koku='data_root'; eklenti_kimligi='extension_id'; firefox_kimligi='firefox_id'; manifest_yolu='manifest_path'; firefox_manifest_yolu='firefox_manifest_path'; dil='language'}
if (Test-Path -LiteralPath $readConfig) {
    (Get-Content -Raw -Encoding UTF8 -LiteralPath $readConfig | ConvertFrom-Json).PSObject.Properties | ForEach-Object {
        $name = if ($legacyKeys.ContainsKey($_.Name)) { $legacyKeys[$_.Name] } else { $_.Name }
        $config[$name] = $_.Value
    }
}
if ($PSBoundParameters.ContainsKey('DataRoot') -or -not $config.Contains('data_root')) { $config['data_root'] = $DataRoot }
$config['extension_id'] = $extensionId
$config['firefox_id'] = $firefoxId
if ($chromium) { $config['manifest_path'] = $manifestPath }
if ($gecko) { $config['firefox_manifest_path'] = $firefoxManifestPath }
$configJson = $config | ConvertTo-Json -Depth 4
if (-not $Python) {
    $found = Get-Command python -ErrorAction SilentlyContinue
    if ($found -and $found.Source -and (Test-Path -LiteralPath $found.Source)) { $Python = $found.Source }
    if (-not $Python) {
        $found = Get-Command py -ErrorAction SilentlyContinue
        if ($found -and $found.Source) { $Python = $found.Source; $usePyLauncher = $true }
    }
    if (-not $Python -and -not $WhatIfPreference) {
        $candidates = @(Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python3*\python.exe') -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
        if ($candidates.Count) { $Python = $candidates[-1] }
    }
}
if ($WhatIfPreference -and -not $Python) { $Python = '<full path to python.exe>' }
if (-not $WhatIfPreference -and (-not $Python -or -not (Test-Path -LiteralPath $Python))) { throw 'Python 3 not found. Supply the full python.exe path with -Python.' }
$pythonArg = if ($usePyLauncher) { ' -3' } else { '' }
$batch = "@echo off`r`n`"$Python`"$pythonArg `"$project\host\raf.py`" --config `"$configPath`" %*`r`n"
if ($PSCmdlet.ShouldProcess($installDir, 'Write Raf configuration and host files')) {
    New-Item -ItemType Directory -Path $installDir -Force | Out-Null
    [IO.File]::WriteAllText($configPath, $configJson, [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText($launcher, $batch, [Text.ASCIIEncoding]::new())
    if ($chromium) { [IO.File]::WriteAllText($manifestPath, $manifest, [Text.UTF8Encoding]::new($false)) }
    if ($gecko) { [IO.File]::WriteAllText($firefoxManifestPath, $firefoxManifest, [Text.UTF8Encoding]::new($false)) }
}
foreach ($entry in $registry) {
    if ($PSCmdlet.ShouldProcess($entry.Key, 'Write Native Messaging Host registry key')) {
        New-Item -Path $entry.Key -Force | Out-Null
        Set-Item -Path $entry.Key -Value $entry.Manifest
    }
}
Write-Host "Host: $hostName"
Write-Host "Browser: $Browser"
Write-Host "Python: $Python$pythonArg"
Write-Host "Data root: $($config['data_root'])"
if ($chromium) { Write-Host "Extension ID: $extensionId"; Write-Host "Manifest: $manifestPath" }
if ($gecko) { Write-Host "Firefox extension ID: $firefoxId"; Write-Host "Firefox manifest: $firefoxManifestPath" }
foreach ($entry in $registry) { Write-Host "Registry key: $($entry.Key)" }

foreach ($base in @('BraveSoftware\Brave-Browser', 'Google\Chrome', 'Microsoft\Edge', 'Mozilla', 'LibreWolf')) {
    $oldKey = "HKCU:\Software\$base\NativeMessagingHosts\$legacyHost"
    if ((Test-Path -LiteralPath $oldKey) -and $PSCmdlet.ShouldProcess($oldKey, 'Remove obsolete host registration')) {
        Remove-Item -LiteralPath $oldKey -Force
    }
}
Get-ChildItem -LiteralPath $installDir -Filter "$legacyHost*.json" -ErrorAction SilentlyContinue | ForEach-Object {
    if ($PSCmdlet.ShouldProcess($_.FullName, 'Remove obsolete host manifest')) { Remove-Item -LiteralPath $_.FullName -Force }
}
