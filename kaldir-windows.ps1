# Raf yerel yardımcı kayıtlarını (Brave, Chrome, Firefox, LibreWolf) ve kurulum dosyalarını siler.
# Sekme verileri (veri kökü) korunur. Önizleme: ./kaldir-windows.ps1 -WhatIf
[CmdletBinding(SupportsShouldProcess=$true)]
param()
$ErrorActionPreference = 'Stop'
$hostName = 'tr.berkay.raf'
$installDir = Join-Path $env:LOCALAPPDATA 'Raf'
foreach ($key in @(
    "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$hostName",
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName",
    "HKCU:\Software\Mozilla\NativeMessagingHosts\$hostName",
    "HKCU:\Software\LibreWolf\NativeMessagingHosts\$hostName"
)) {
    if ((Test-Path -LiteralPath $key) -and $PSCmdlet.ShouldProcess($key, 'Native Messaging Host kaydını sil')) {
        Remove-Item -LiteralPath $key -Force
    }
}
foreach ($name in @('raf-host.bat', 'tr.berkay.raf.json', 'tr.berkay.raf.firefox.json', 'ayar.json')) {
    $path = Join-Path $installDir $name
    if ((Test-Path -LiteralPath $path) -and $PSCmdlet.ShouldProcess($path, 'Raf host dosyasını sil')) {
        Remove-Item -LiteralPath $path -Force
    }
}
Write-Host 'Raf host kayıtları kaldırıldı. Sekme verileri korunur.'
