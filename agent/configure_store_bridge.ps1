param([switch]$Install)
$ErrorActionPreference = 'Stop'
$name = 'Petstar-Storefront-Bridge'
$root = Split-Path $PSScriptRoot -Parent
$launcher = Join-Path $PSScriptRoot 'run_store_bridge.vbs'
$hostExe = Join-Path $env:SystemRoot 'System32\wscript.exe'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
foreach ($file in @($launcher,$hostExe,'D:\nodejs\node.exe',
    (Join-Path $root 'storefront\v2\store_bridge.mjs'),
    (Join-Path $env:USERPROFILE '.ssh\ds160-assistant-prod'),
    (Join-Path $env:APPDATA 'npm\node_modules\@larksuite\cli\scripts\run.js'),
    (Join-Path $PSScriptRoot 'state\lark_user_identity.json'))) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Missing bridge dependency' }
}
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { throw 'Bridge task exists; inspect before changing it' }
$action = New-ScheduledTaskAction -Execute $hostExe -Argument ('//B //NoLogo "' + $launcher + '"') -WorkingDirectory $root
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$login = New-ScheduledTaskTrigger -AtLogOn -User $user
$login.Delay = 'PT45S'
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([timespan]::Zero) -RestartCount 6 -RestartInterval (New-TimeSpan -Minutes 5)
$task = New-ScheduledTask -Action $action -Principal $principal -Trigger $login -Settings $settings -Description 'Petstar catalog only: check verified snapshots and alert owner; no customer wish delivery.'
if (!$Install) { 'Bridge task preflight passed'; return }
Register-ScheduledTask -TaskName $name -InputObject $task | Select-Object TaskName,State
Start-ScheduledTask -TaskName $name
