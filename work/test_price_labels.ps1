$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'agent/price_labels.ps1')
$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $root 'agent/lark_event_bridge.ps1'),[ref]$null,[ref]$errors)
if ($errors.Count) { throw $errors[0] }
foreach($name in 'Get-MessageHash','Process-Event','New-AcknowledgementIdempotencyKey','Invoke-StorefrontCommand'){
    $fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
    Invoke-Expression $fn.Extent.Text
}
function Check($Value,$Expected) { if ($Value -cne $Expected) { throw "expected $Expected got $Value" } }
Check (ConvertTo-LabelItems '帮我生成 KW1028、KW2038、KW4320 的彩色价签，其中 KW1028 打印三张。') '1028x3,2038x1,4320x1'
Check (ConvertTo-LabelItems '补打价签 1028 1046 各两张') '1028x2,1046x2'
Check (ConvertTo-LabelItems '请帮我打印一下kw5001的价签') '5001x1'
Check (ConvertTo-LabelItems '给我两张 KW1003 的价签') '1003x2'
Check (ConvertTo-LabelItems '把 KW1028 的价签发给我') '1028x1'
if (ConvertTo-LabelItems '两张 KW1028、KW1046 的价签') { throw 'ambiguous count' }
Check (ConvertTo-LabelItems '价格标签：ＫＷ１０２８×３') '1028x3'
foreach($text in '不要打印价签KW1028','价签 KW1028 0张','价签 KW1028、KW1028','补打价签 KW1028 33张','价签 KW1028 改为 25 元','补打价签 KW1028 并记收入','价签 KW1028，./test','能打印KW1028的价签吗','价签 1028，其中 KW5001 打印3张'){
    if (ConvertTo-LabelItems $text) { throw "accepted $text" }
}
$script:made=0
$script:sent=0
$script:fail=$false
function New-LabelPdf($Items,$Epoch,$Hash) {
    Check $Items '1028x2,1046x1'
    $script:made++
    return @{ok=$true;day=[DateTimeOffset]::FromUnixTimeMilliseconds($Epoch).ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-dd')
        source='test';count=3;name=('101010_KW1028_KW1046_'+$Hash.Substring(0,20)+'.pdf');digest='test'}
}
function Send-Acknowledgement($Owner,$Text) { $script:reply=$Text }
function Get-FileHash { @{Hash='test'} }
function Push-Location { }
function Pop-Location { }
$larkCli='MockSend'
function MockSend {
    if ($args[1] -ne '+messages-send' -or $args[3] -ne 'bot' -or $args[5] -ne 'owner' -or $args[6] -ne '--file' -or
        $args[7] -notmatch '^101010_KW1028_KW1046_[a-f0-9]{20}\.pdf$' -or $args[9].Length -gt 50){throw 'unsafe request'}
    $script:sent++
    $global:LASTEXITCODE=0
    if($script:fail){return '{"ok":false}'}
    Write-Error 'file upload progress' -ErrorAction Continue
    return '{"ok":true}'
}
$evt=@{sender_id='owner';sender_type='user';chat_type='p2p';message_type='text';message_id='om_1'
    content='补打价签 KW1028 两张、KW1046 一张';create_time=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
foreach($pair in @(@('sender_id','other'),@('sender_type','app'),@('chat_type','group'),@('message_type','image'),@('message_id','broken'))){
    $bad=$evt.Clone()
    $bad[$pair[0]]=$pair[1]
    Check (Invoke-PriceLabelCommand $bad 'owner') $false
}
$old=$evt.Clone()
$old.create_time-=610000
Check (Invoke-PriceLabelCommand $old 'owner') $true
Check $script:made 0
Check (Process-Event ($evt|ConvertTo-Json -Compress) 'owner') $true
Check $script:sent 1
Check ($script:reply -match '已发送彩色价签 3 张') $true
$script:fail=$true
$evt.message_id='om_2'
Check (Invoke-PriceLabelCommand $evt 'owner') $true
Check $script:sent 2
Check ($script:reply -match '未确认飞书附件送达.*价签打印.*pdf') $true
'PASS: label parser, authorization, stale message, routing, bot file and local fallback'
