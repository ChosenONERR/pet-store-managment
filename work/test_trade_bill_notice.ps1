# Parse functions only. Never invoke the financial job or the actual CLI.
$ErrorActionPreference='Stop'
$path=(Resolve-Path (Join-Path $PSScriptRoot '../agent/run_sync_and_notify.ps1')).Path
$errors=$null
$tree=[Management.Automation.Language.Parser]::ParseFile($path,[ref]$null,[ref]$errors)
if ($errors) { throw "sync syntax: $($errors[0].Extent.StartLineNumber)" }
foreach ($fn in $tree.FindAll({param($x) $x -is [Management.Automation.Language.FunctionDefinitionAst] -and
    $x.Name -in 'Get-TradeBillNotice','Build-Message'},$false)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
$enabled=$false
function Test-Path {return $enabled}
function Push-Location {}
function Pop-Location {}
function node {
    if (!$enabled) {throw 'unexpected call'}
    $global:LASTEXITCODE=0
    return $report
}
if (Get-TradeBillNotice) {throw 'not gated'}
$enabled=$true
Set-StrictMode -Version 2
$report='{"checked":1,"issues":[],"pending":0}'
if (Get-TradeBillNotice) {throw 'unexpected notice'}
$report='{"checked":1,"issues":[{"date":"2026-12-25","stage":"compare"}],"pending":1}'
$text=Get-TradeBillNotice
if ($text -notmatch '2026-12-25 交易明细有差异.*另有 1 天待核') {throw 'missing warning'}
$Mode='reminder'
$projectRoot=$null
$null=Build-Message ([pscustomobject]@{pending_delivery=@();pending_cost=@()}) $true
$message=Build-Message @{trade_bill_notice=$text;stock_todo_notice='inventory';pending_delivery=@();pending_cost=@()} $true
if ($message -notmatch 'inventory' -or !$message.Contains($text)) {throw 'reminder'}
'PASS: opt-in gate, no noise on success, exception and stock reminder coexist'
