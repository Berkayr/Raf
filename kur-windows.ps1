# Raf yerel yardımcı programını (native messaging host) kurar.
#   ./kur-windows.ps1 [-VeriKoku <dizin>] [-Python <python.exe>] [-Tarayici chromium|firefox|librewolf|hepsi] [-WhatIf]
# chromium: Brave ve Google Chrome kayıt anahtarları; firefox: Mozilla anahtarı;
# librewolf: Mozilla ve LibreWolf anahtarları; hepsi: tümü. ayar.json birleştirilir ve
# var olan veri kökü, -VeriKoku verilmedikçe korunur.
[CmdletBinding(SupportsShouldProcess=$true)]
param(
    [string]$VeriKoku = (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Raf'),
    [string]$Python,
    [ValidateSet('chromium', 'firefox', 'librewolf', 'hepsi')]
    [string]$Tarayici = 'chromium'
)
$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$hostName = 'tr.berkay.raf'
$extensionId = 'cmaeobgbijmgkiplaoleppfheiggdkmn'
$firefoxId = 'raf@raf.local'
$installDir = Join-Path $env:LOCALAPPDATA 'Raf'
$launcher = Join-Path $installDir 'raf-host.bat'
$manifestPath = Join-Path $installDir 'tr.berkay.raf.json'
$firefoxManifestPath = Join-Path $installDir 'tr.berkay.raf.firefox.json'
$configPath = Join-Path $installDir 'ayar.json'
$chromium = $Tarayici -in @('chromium', 'hepsi')
$gecko = $Tarayici -in @('firefox', 'librewolf', 'hepsi')
$registry = @()
if ($chromium) {
    $registry += @{Key = "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$hostName"; Manifest = $manifestPath}
    # Brave (Windows) bazı kurulumlarda host'u Chrome anahtarından okur ("host not found"); ikisine de yaz.
    $registry += @{Key = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"; Manifest = $manifestPath}
}
if ($gecko) {
    $registry += @{Key = "HKCU:\Software\Mozilla\NativeMessagingHosts\$hostName"; Manifest = $firefoxManifestPath}
}
if ($Tarayici -in @('librewolf', 'hepsi')) {
    # LibreWolf çoğu sürümde Mozilla anahtarını okur; kendi anahtarı da zararsızdır.
    $registry += @{Key = "HKCU:\Software\LibreWolf\NativeMessagingHosts\$hostName"; Manifest = $firefoxManifestPath}
}
$manifest = @{name=$hostName; description='Raf Markdown native host'; path=$launcher; type='stdio'; allowed_origins=@("chrome-extension://$extensionId/")} | ConvertTo-Json -Depth 4
$firefoxManifest = @{name=$hostName; description='Raf Markdown native host'; path=$launcher; type='stdio'; allowed_extensions=@($firefoxId)} | ConvertTo-Json -Depth 4
$config = [ordered]@{}
if (Test-Path -LiteralPath $configPath) {
    (Get-Content -Raw -Encoding UTF8 -LiteralPath $configPath | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $config[$_.Name] = $_.Value }
}
if ($PSBoundParameters.ContainsKey('VeriKoku') -or -not $config.Contains('veri_koku')) { $config['veri_koku'] = $VeriKoku }
$config['eklenti_kimligi'] = $extensionId
$config['firefox_kimligi'] = $firefoxId
if ($chromium) { $config['manifest_yolu'] = $manifestPath }
if ($gecko) { $config['firefox_manifest_yolu'] = $firefoxManifestPath }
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
if ($WhatIfPreference -and -not $Python) { $Python = '<python.exe tam yolu>' }
if (-not $WhatIfPreference -and (-not $Python -or -not (Test-Path -LiteralPath $Python))) { throw 'Python 3 bulunamadı. -Python ile python.exe tam yolunu verin.' }
$pythonArg = if ($usePyLauncher) { ' -3' } else { '' }
$batch = "@echo off`r`n`"$Python`"$pythonArg `"$project\host\raf.py`" --config `"$configPath`" %*`r`n"
if ($PSCmdlet.ShouldProcess($installDir, 'Raf ayar ve host dosyalarını yaz')) {
    New-Item -ItemType Directory -Path $installDir -Force | Out-Null
    [IO.File]::WriteAllText($configPath, $configJson, [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText($launcher, $batch, [Text.ASCIIEncoding]::new())
    if ($chromium) { [IO.File]::WriteAllText($manifestPath, $manifest, [Text.UTF8Encoding]::new($false)) }
    if ($gecko) { [IO.File]::WriteAllText($firefoxManifestPath, $firefoxManifest, [Text.UTF8Encoding]::new($false)) }
}
foreach ($entry in $registry) {
    if ($PSCmdlet.ShouldProcess($entry.Key, 'Native Messaging Host kayıt anahtarını yaz')) {
        New-Item -Path $entry.Key -Force | Out-Null
        Set-Item -Path $entry.Key -Value $entry.Manifest
    }
}
Write-Host "Host: $hostName"
Write-Host "Tarayıcı: $Tarayici"
Write-Host "Python: $Python$pythonArg"
Write-Host "Veri kökü: $($config['veri_koku'])"
if ($chromium) { Write-Host "Eklenti kimliği: $extensionId"; Write-Host "Manifest: $manifestPath" }
if ($gecko) { Write-Host "Firefox eklenti kimliği: $firefoxId"; Write-Host "Firefox manifest: $firefoxManifestPath" }
foreach ($entry in $registry) { Write-Host "Kayıt anahtarı: $($entry.Key)" }
