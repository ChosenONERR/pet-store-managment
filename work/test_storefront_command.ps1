$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $root 'agent\lark_event_bridge.ps1'),[ref]$null,[ref]$errors)
if ($errors.Count) { throw $errors[0] }
foreach ($name in 'Get-MessageHash','Invoke-StorefrontCommand','Get-StorefrontStatus','Process-Event','Invoke-StorefrontJob','Invoke-PetstarSyncAction') {
    $fn = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
    Invoke-Expression $fn.Extent.Text
}
$stateRoot = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('petstar-command-' + [guid]::NewGuid()))).FullName
$ProjectRoot = $root
$powershellExe = 'mock.exe'
$script:count = 0
function Start-Process {
    param($FilePath,$WindowStyle,$WorkingDirectory,$ArgumentList)
    if ($FilePath -ne 'mock.exe' -or $WindowStyle -ne 'Hidden' -or $ArgumentList[-1] -cnotmatch '^[a-f0-9]{64}$' -or
        $ArgumentList -notcontains 'StorefrontJob') { throw 'Unexpected child' }
    $script:count++
}
function Send-Acknowledgement($Owner,$Text) { $script:reply=$Text; return @{sent=$true} }
$evt = @{sender_id='test-owner'; sender_type='user'; chat_type='p2p'; message_type='text'; content='同步商城'
    message_id='om_fixture'; create_time=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
foreach ($pair in @(@('sender_id','other'),@('sender_id','TEST-OWNER'),@('sender_type','app'),@('message_type','post'),
    @('chat_type','group'),@('content','不要同步商城'),@('content','同步商城了吗？'),@('content','「同步商城」'),
    @('content','确认'),@('content','同步商城并重发日结'),@('message_id','confirmed-123'))) {
    $bad = $evt.Clone()
    $bad[$pair[0]] = $pair[1]
    if (Invoke-StorefrontCommand $bad 'test-owner') { throw 'Unexpected authorization' }
}
$stale=$evt.Clone()
$stale.create_time-=700000
if (!(Invoke-StorefrontCommand $stale 'test-owner') -or $script:count) { throw 'Stale message accepted' }
foreach ($text in '同步商城','同步商城','商城同步状态') {
    $evt.content=$text
    if (!(Process-Event ($evt | ConvertTo-Json -Compress) 'test-owner')) { throw 'Command not handled' }
}
if ($script:count -ne 1 -or $script:reply -notmatch '尚未取得') { throw "Dispatch failure: $script:count / $script:reply" }
$evt.message_id='om_fixture2'
$evt.content='请帮我同步一下商城商品'
$null=Invoke-StorefrontCommand $evt 'test-owner'
if ($script:count -ne 2) { throw 'Distinct message was not dispatched' }
$script:exports=0
function node {
    $script:exports++
    $global:LASTEXITCODE=0
    'export-finished'
    '{"status":"checked","cards":3,"specs":4}'
}
$key=Get-MessageHash $evt.message_id
$rejected=$false
try { Invoke-StorefrontJob 'other' $key } catch { $rejected=$true }
if (!$rejected -or $script:exports) { throw 'Owner mismatch' }
Invoke-StorefrontJob 'test-owner' $key
Invoke-StorefrontJob 'test-owner' $key
if ($script:exports -ne 1 -or $script:reply -notmatch '3 个商品卡片' -or (Get-StorefrontStatus) -notmatch '未发布') { throw "Mock job failed: $script:reply" }
function Get-CodexActionValue($Values,$Name) { return $Values[$Name] }
function MockSummary {
    $script:sentArgs = $args -join ' '
    return '{"ok":true}'
}
$pythonExe='MockSummary'
$petstarCli='mock-cli'
foreach ($date in @([datetime]::Today.ToString('yyyy-MM-dd'),'2026-10-25')) {
    $null=Invoke-PetstarSyncAction 'SendDailySummary' @{date=$date} $evt
    if ($script:sentArgs -ne "mock-cli sync --date $date --mode night --skip-sync --force-resend") { throw 'Wrong resend mode or date' }
}
[pscustomobject]@{ok=$true; mock_jobs=$script:count; external_writes=0} | ConvertTo-Json -Compress
