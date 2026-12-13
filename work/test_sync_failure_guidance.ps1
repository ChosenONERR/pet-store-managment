$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
foreach ($source in @(
    @{path='agent/run_sync_and_notify.ps1'; names=@('Get-LarkSyncFailureKind','Format-SyncFailureReason','Get-FailureGuidance','Limit-Text','Build-Card','Build-Message')},
    @{path='agent/lark_event_bridge.ps1'; names=@('Get-ConfirmationFailureAccountStatus')}
)) {
    $parseErrors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $root $source.path), [ref]$null, [ref]$parseErrors)
    if ($parseErrors) { throw "Parse errors in $($source.path)" }
    foreach ($name in $source.names) {
        $definition=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
        if (-not $definition) { throw "Missing function: $name" }
        Invoke-Expression $definition.Extent.Text
    }
}
$script:cases=0
function Check([bool]$Condition,[string]$Label) {
    if (-not $Condition) { throw $Label }
    $script:cases++
}
$Mode='midday'
$meta=@{workbook_url='https://example.invalid/sheets/fixture'}
$raw='每日经营简账刷新失败：{"type":"authentication","subtype":"token_missing","hint":"run lark-cli auth login","user_open_id":"ou_fixture"}；自动回滚尚未完成，事务已阻止后续写入'
$read='飞书用户凭据暂时不可用：user_status=missing；token_status=；read_probe=飞书最小只读探针失败'
$transient='飞书用户凭据暂时不可用：user_status=ready；read_probe=飞书最小只读探针失败'
Check ((Get-LarkSyncFailureKind $raw) -eq 'user-authorization') 'Nested CLI error not recognized'
Check ((Get-LarkSyncFailureKind $read) -eq 'user-authorization') 'Missing user from preflight not recognized'
Check ((Get-LarkSyncFailureKind $transient) -eq 'read-unavailable') 'Transient read falsely claims authorization missing'
Check ((Get-FailureGuidance $raw) -match '请重新完成飞书用户授权' -and (Get-FailureGuidance $raw) -notmatch '请在 Chrome') 'CLI login hint routed to Meituan'
Check ((Get-FailureGuidance $transient) -match '重试只读' -and (Get-FailureGuidance $transient) -notmatch '已经失效') 'Transient read tells user to reauthorize'
Check ((Get-FailureGuidance 'MEITUAN_AUTH_REQUIRED login_gw') -match '请在 Chrome') 'Meituan guidance regressed'
Check ((Get-FailureGuidance 'MEITUAN_CDP_AUTH_REQUIRED') -match '点击 Allow') 'CDP guidance regressed'
$card=Build-Card $null $false $raw | ConvertTo-Json -Depth 20 -Compress
$message=Build-Message $null $false $raw
foreach ($output in @($card,$message)) {
    Check ($output -match '尚未恢复' -and $output -match '已暂停新的账务写入') 'Pending rollback hidden in notification'
    Check ($output -notmatch 'ou_fixture|token_missing|lark-cli auth login') 'Raw CLI details shown to store owner'
}
Check ((Get-ConfirmationFailureAccountStatus '存在未恢复的经营事务，回滚写入失败') -match '请勿重复提交') 'Queue falsely assures safe rollback'
Check ((Get-ConfirmationFailureAccountStatus '失败；本条消息产生的改动已全部回滚') -match '已全部回滚') 'Successful rollback not communicated'
Check ((Get-ConfirmationFailureAccountStatus '未找到必要字段') -match '未确认写入成功') 'Unknown outcome reported as rollback'
[ordered]@{ok=$true;cases=$script:cases;external_writes=0}|ConvertTo-Json -Compress
