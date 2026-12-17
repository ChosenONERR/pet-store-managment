param([switch]$Install)
$ErrorActionPreference = 'Stop'
$name = 'Petstar-CloudBase-Wishes'
$root = Split-Path $PSScriptRoot -Parent
$launcher = Join-Path $PSScriptRoot 'run_shelf_wishes.vbs'
$hostExe = Join-Path $env:SystemRoot 'System32\wscript.exe'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
foreach ($file in @($launcher,$hostExe,'D:\nodejs\node.exe','D:\nodejs\npm.cmd',
    (Join-Path $root 'storefront\v2\shelf_wish_queue.mjs'),
    (Join-Path $root 'outputs\xingban_shelf_cloud\functions\shelfTrial\trial.json'),
    'D:\pet_store\website\agent\wish_sheet.ps1')) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Missing wish queue dependency' }
}
if (Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq $name) {
    throw 'Wish queue task already exists; inspect before changing it'
}
$action = New-ScheduledTaskAction -Execute $hostExe -Argument ('//B //NoLogo "' + $launcher + '"') -WorkingDirectory $root
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$login = New-ScheduledTaskTrigger -AtLogOn -User $user
$login.Delay = 'PT45S'
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([timespan]::Zero) -RestartCount 6 -RestartInterval (New-TimeSpan -Minutes 5)
$task = New-ScheduledTask -Action $action -Principal $principal -Trigger $login -Settings $settings -Description 'Petstar: deliver private shopper wishes to the verified owner.'
if ($Install) {
    & 'D:\nodejs\node.exe' (Join-Path $root 'storefront\v2\shelf_wish_queue.mjs') --check
    if ($LASTEXITCODE -ne 0) { throw 'Cloud preflight failed' }
}
if (!$Install) { 'Wish queue preflight passed'; return }
Register-ScheduledTask -TaskName $name -TaskPath '\' -InputObject $task | Select-Object TaskName,State
