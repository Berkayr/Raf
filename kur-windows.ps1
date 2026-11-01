[CmdletBinding(SupportsShouldProcess=$true)]
param(
    [string]$VeriKoku = (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Raf'),
    [string]$Python
)
$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$hostName = 'tr.berkay.raf'
$extensionId = 'cmaeobgbijmgkiplaoleppfheiggdkmn'
$installDir = Join-Path $env:LOCALAPPDATA 'Raf'
$launcher = Join-Path $installDir 'raf-host.bat'
$manifestPath = Join-Path $installDir 'tr.berkay.raf.json'
$configPath = Join-Path $installDir 'ayar.json'
$registryPath = "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$hostName"
# Brave (Windows) bu kurulumda host'u Chrome anahtarından okuyor ("host not found", 30.09); ikisine de yaz.
$chromeRegistryPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
$manifest = @{name=$hostName; description='Raf Markdown native host'; path=$launcher; type='stdio'; allowed_origins=@("chrome-extension://$extensionId/")} | ConvertTo-Json -Depth 4
$config = @{veri_koku=$VeriKoku; eklenti_kimligi=$extensionId; manifest_yolu=$manifestPath} | ConvertTo-Json -Depth 3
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
    [IO.File]::WriteAllText($configPath, $config, [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText($launcher, $batch, [Text.ASCIIEncoding]::new())
    [IO.File]::WriteAllText($manifestPath, $manifest, [Text.UTF8Encoding]::new($false))
}
foreach ($key in @($registryPath, $chromeRegistryPath)) {
    if ($PSCmdlet.ShouldProcess($key, 'Native Messaging Host kayıt anahtarını yaz')) {
        New-Item -Path $key -Force | Out-Null
        Set-Item -Path $key -Value $manifestPath
    }
}
Write-Host "Host: $hostName"
Write-Host "Eklenti kimliği: $extensionId"
Write-Host "Python: $Python$pythonArg"
Write-Host "Veri kökü: $VeriKoku"
Write-Host "Manifest: $manifestPath"
