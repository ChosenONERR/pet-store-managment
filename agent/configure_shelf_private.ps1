param([switch]$Install)
$ErrorActionPreference = 'Stop'
$name = 'Petstar-CloudBase-Shelf'
$root = Split-Path $PSScriptRoot -Parent
$launcher = Join-Path $PSScriptRoot 'run_shelf_private.vbs'
$hostExe = Join-Path $env:SystemRoot 'System32\wscript.exe'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
foreach ($file in @($launcher,$hostExe,'D:\nodejs\node.exe','D:\nodejs\npm.cmd',
    (Join-Path $root 'storefront\v2\shelf_private.mjs'),
    (Join-Path $root 'outputs\xingban_shelf_cloud\functions\shelfTrial\trial.json'),
    (Join-Path $root 'outputs\xingban_shelf_private\project.config.json'),
    'D:\pet_store\website\outputs\customer_storefront_preview\owner_checked.json')) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Missing private shelf dependency' }
}
$batches = Join-Path $root 'outputs\xingban_shelf_private\batches'
if (!(Get-ChildItem -LiteralPath $batches -Directory | Where-Object {
    $_.Name -match '^\d{13}-[a-f0-9]{32}$' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'receipt.json') -PathType Leaf)
})) { throw 'First private deployment must be verified manually' }
if (Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq $name) {
    throw 'Private shelf task already exists; inspect before changing it'
}
$action = New-ScheduledTaskAction -Execute $hostExe -Argument ('//B //NoLogo "' + $launcher + '"') -WorkingDirectory $root
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$login = New-ScheduledTaskTrigger -AtLogOn -User $user
$login.Delay = 'PT45S'
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([timespan]::Zero) -RestartCount 6 -RestartInterval (New-TimeSpan -Minutes 5)
$task = New-ScheduledTask -Action $action -Principal $principal -Trigger $login -Settings $settings -Description 'Petstar: watch verified catalog batches for the private CloudBase shelf only.'
if (!$Install) { 'Private shelf preflight passed'; return }
Register-ScheduledTask -TaskName $name -TaskPath '\' -InputObject $task | Select-Object TaskName,State
