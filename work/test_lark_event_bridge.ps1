$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$sourcePath = Join-Path $projectRoot 'agent\lark_event_bridge.ps1'
$source = Get-Content -LiteralPath $sourcePath -Raw -Encoding UTF8
if ($source -notmatch "lark_cli_noexit\.ps1" -or $source -notmatch "不会.*结束父进程") {
    throw '飞书 CLI 长驻监听保护未启用'
}
if ($source -notmatch '经营事件执行失败：\$detail') {
    throw '经营事件底层错误透传未启用'
}
$codexReplyStart = $source.IndexOf('function Invoke-CodexAndReply')
$codexReplyEnd = $source.IndexOf('function Convert-PetstarArgumentsToMap',$codexReplyStart)
if ($codexReplyStart -lt 0 -or $codexReplyEnd -le $codexReplyStart) { throw '无法定位 Codex 回执函数' }
$codexReplyBlock = $source.Substring($codexReplyStart,$codexReplyEnd-$codexReplyStart)
if ($codexReplyBlock -match '(?m)^\s*Send-Acknowledgement\s') {
    throw 'Codex 回执结果未被抑制，可能污染布尔处理状态并把失败消息误记为完成'
}
$financeSourcePath = Join-Path $projectRoot 'agent\record_finance_event.ps1'
$financeSource = Get-Content -LiteralPath $financeSourcePath -Raw -Encoding UTF8
$resolverStart = $financeSource.IndexOf('function Resolve-UniqueSkuReference')
$resolverEnd = $financeSource.IndexOf('function Resolve-OrderForGift',$resolverStart)
if ($resolverStart -lt 0 -or $resolverEnd -le $resolverStart) { throw '无法定位 SKU 安全引用解析器' }
function Get-CellValue($Row, [int]$Index) { if ($null -eq $Row -or $Index -ge $Row.Count) { return $null }; return $Row[$Index] }
$skuSchema = [pscustomobject]@{ProductId=[pscustomobject]@{Index=2}}
Invoke-Expression $financeSource.Substring($resolverStart,$resolverEnd-$resolverStart)
$resolverRows = @(@('kw1113','csx-old','pid-shared'),@('kw1113','csx-new','pid-shared'))
$safeReference = Resolve-UniqueSkuReference $resolverRows 'sku_ref:3:pid-shared'
if ($safeReference.row_number -ne 3 -or $safeReference.cells[1] -ne 'csx-new') { throw 'SKU安全引用没有精确定位指定主表行' }
$staleReferenceRejected = $false
try { $null = Resolve-UniqueSkuReference $resolverRows 'sku_ref:3:wrong-id' } catch { $staleReferenceRejected = [string]$_.Exception.Message -match '安全定位已失效' }
if (-not $staleReferenceRejected) { throw 'SKU安全引用没有在商品ID变化时安全停止' }
if ($financeSource -notmatch 'sku_ref:\\d\+:\[a-z0-9_-\]\+') { throw '线下单解析器未接受 SKU 安全引用' }
$querySource = Get-Content -LiteralPath (Join-Path $projectRoot 'agent\query_business_data.ps1') -Raw -Encoding UTF8
if ($querySource -notmatch 'sku_ref:\$\{rowNumber\}:\$productId') { throw 'SKU查询没有返回安全 action_code' }
$codexSource = Get-Content -LiteralPath (Join-Path $projectRoot 'agent\codex_chat_bridge.py') -Raw -Encoding UTF8
if ($codexSource -notmatch '必须逐字使用它' -or $codexSource -notmatch '禁止自行改写成裸商品ID') { throw 'Codex 未被约束使用 SKU 查询返回的安全 action_code' }
$start = $source.IndexOf('$ErrorActionPreference')
$marker = "`n`$script:handledMessageHashes = Get-HandledMessageHashes"
$cut = $source.LastIndexOf($marker)
if ($start -lt 0 -or $cut -le $start) { throw '无法定位监听器函数区' }
$escapedRoot = $projectRoot.Replace("'", "''")
Invoke-Expression ("`$ProjectRoot='$escapedRoot';" + $source.Substring($start, $cut - $start))
# Keep the exact transaction implementation, but isolate its mutex from live
# scheduled writes so an offline test neither blocks them nor spuriously queues.
$testFinanceBody=(Get-Command New-FinanceTransaction).Definition.Replace("'Local\PetstarFinanceMutationV2'",("'Local\PetstarFinanceMutationTest_"+$PID+"'"))
Set-Item -Path function:New-FinanceTransaction -Value ([scriptblock]::Create($testFinanceBody))
function Get-FinanceWorkbookTokens { return @{source='fixture-source';ledger='fixture-ledger'} }

$prettySuccess = @(
    'diagnostic line'
    '{'
    '  "ok": true,'
    '  "result": {'
    '    "order_no": "3402300350051537057"'
    '  }'
    '}'
)
$parsedPrettySuccess = Convert-CommandOutputToJson $prettySuccess
if (-not $parsedPrettySuccess.ok -or $parsedPrettySuccess.result.order_no -ne '3402300350051537057') {
    throw '多行成功 JSON 解析失败'
}

$prettyFailure = @(
    '{'
    '  "ok": false,'
    '  "error": {'
    '    "message": "库存恢复动作失败"'
    '  }'
    '}'
)
$parsedPrettyFailure = Convert-CommandOutputToJson $prettyFailure
$prettyFailureDetail = Get-CommandFailureDetail $parsedPrettyFailure $prettyFailure
if ($prettyFailureDetail -ne '库存恢复动作失败') { throw "多行失败 JSON 原因提取失败：$prettyFailureDetail" }

$argparseFailure = @(
    'usage: petstar_cli.py event [-h] --action ACTION'
    'petstar_cli.py event: error: argument --platform: invalid choice: 京东外卖'
)
$argparseFailureDetail = Get-CommandFailureDetail $null $argparseFailure
if ($argparseFailureDetail -notmatch 'argument --platform: invalid choice') { throw "CLI 参数错误没有提取具体原因：$argparseFailureDetail" }

$longPurposeKey = New-AcknowledgementIdempotencyKey 'confirmation-error' 'om_abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz'
if ($longPurposeKey.Length -gt 50 -or -not $longPurposeKey.StartsWith('petstar-confirmation-error-')) {
    throw "飞书回执幂等键长度不合规：$($longPurposeKey.Length)"
}

$testStateRoot = Join-Path $env:TEMP ("petstar-confirmation-test-" + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $testStateRoot
$stateRoot = $testStateRoot
$pendingConfirmationsPath = Join-Path $testStateRoot 'pending.json'
$pendingAcknowledgementsPath = Join-Path $testStateRoot 'pending_ack.json'
$handledMessagesLog = Join-Path $testStateRoot 'handled.ndjson'
$runtimeLog = Join-Path $testStateRoot 'bridge.log'
$interactivePriorityPath = Join-Path $testStateRoot 'interactive_priority.json'
$script:testAckNowShouldFail = $true
$script:testAckNowCalls = 0
function Send-AcknowledgementNow([string]$OpenId, [string]$Text, [string]$IdempotencyKey) {
    $script:testAckNowCalls++
    if ($script:testAckNowShouldFail) { throw '模拟飞书临时不可用' }
}
$queuedAck = Send-Acknowledgement 'user-1' '测试持久回执' 'outbox-message-1' 'ack'
if (-not $queuedAck.queued -or @(Read-PendingAcknowledgementsUnsafe).Count -ne 1) { throw '飞书发送失败后没有进入持久回执队列' }
$script:testAckNowShouldFail = $false
$flushedAck = Flush-PendingAcknowledgements
if ($flushedAck.sent -ne 1 -or $flushedAck.failed -ne 0 -or @(Read-PendingAcknowledgementsUnsafe).Count -ne 0) { throw '持久回执队列恢复发送失败' }
$script:testAcks = [Collections.Generic.List[string]]::new()
$script:testCalls = [Collections.Generic.List[object]]::new()
$script:testCodexCalls = [Collections.Generic.List[object]]::new()
$script:testBatchCalls = [Collections.Generic.List[object]]::new()
$script:failNextAction = ''
$script:testCostRebuildCalls = 0
$script:previewMode = $false
$script:confirmedExecution = $false
$script:handledMessageHashes = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)

function Send-Acknowledgement([string]$OpenId, [string]$Text, [string]$MessageId, [string]$Purpose = 'ack') {
    if ($script:previewMode) { $script:previewAcknowledgement = $Text; return }
    $script:testAcks.Add($Text)
}
function Write-BridgeLog([string]$Message) {}
function Add-ProcessingReaction([string]$MessageId) { return $null }
function Remove-ProcessingReaction([string]$MessageId, [string]$ReactionId) {}
function Invoke-DailyLedgerSync([datetime]$ThroughDate) {
    return [pscustomobject]@{
        ok=$true
        formula_verification='success'
        months=@([pscustomobject]@{month='2026-08';expense_rows=60},[pscustomobject]@{month='2026-09';expense_rows=68})
        requested_date_summary=[pscustomobject]@{date=$ThroughDate.ToString('yyyy-MM-dd');order_count=6;income=295.4;product_cost=138.2;delivery_fee=43.08;profit=114.12;pending_cost_count=0;pending_orders=@()}
    }
}
function Invoke-CostSnapshotRebuild {
    $script:testCostRebuildCalls++
    return [pscustomobject]@{ok=$true;item_rows=12;natural_costed=8;natural_pending_cost=0}
}
function New-TestActionArguments([hashtable]$Values) {
    $arguments = [ordered]@{
        date=$null;order_no=$null;daily_order_no=$null;person=$null;items=$null;goods_code=$null;transition_code=$null;new_goods_code=$null
        retire_existing_new_code=$null;expiry_date=$null;no_expiry=$null;expiry_pending=$null;clear_expiry=$null;production_date=$null;shelf_life_value=$null
        shelf_life_unit=$null;quantity=$null;purchase_amount=$null;payment_amount=$null;payment_date=$null;amount=$null
        delivery_fee=$null;receipt_status=$null;platform=$null;note=$null;mode=$null
    }
    foreach ($key in $Values.Keys) { $arguments[$key] = $Values[$key] }
    return [pscustomobject]$arguments
}
function New-TestCodexAction([string]$Action,[hashtable]$Values) {
    return [pscustomobject]@{action=$Action;arguments=(New-TestActionArguments $Values)}
}
function Invoke-PetstarCodex([string]$Text, [string]$MessageId, [string]$Mode = 'normal') {
    $script:testCodexCalls.Add([pscustomobject]@{text=$Text;mode=$Mode})
    $actions = @()
    $reply = '本机 Codex 正常回答。'
    $needsInformation = $false
    if ($Text -match '模拟预览限流') {
        return [pscustomobject]@{ok=$false;cached=$false;retryable=$true;retry_after_seconds=120;error='Codex 当前请求较多，经营数据汇总已延后；系统会自动重试，无需重发。';reply='';actions=@()}
    } elseif ($Text -match '组合线下成本测试') {
        $actions = @(
            (New-TestCodexAction 'SetSkuCost' @{goods_code='kw1109';amount=0;note='组合预演成本'}),
            (New-TestCodexAction 'OfflineSale' @{date='2026-09-13';items='kw1109×4';amount=8;delivery_fee=0;receipt_status='已到账';platform='线下';note='组合预演线下单'})
        )
        $reply = '📝 待确认：先把成本改为0，再登记线下销售。'
    } elseif ($Text -match '成本改成0元，但先核对') {
        $reply = '成本证据仍需核对；原待确认修改已保留。'
        $needsInformation = $true
    } elseif ($Text -match '同步一下八九月支出') {
        $actions = @(New-TestCodexAction 'RefreshLedger' @{date='2026-09-13'})
        $reply = '刷新八九月支出。'
    } elseif ($Text -match '重新更新一遍9月收入表中今天的订单情况') {
        $actions = @(New-TestCodexAction 'RefreshLedger' @{date='2026-09-13'})
        $reply = '按修改后的 SKU 成本刷新今天的订单核算。'
    } elseif ($Text -match '3402294620217435837') {
        $actions = @(
            (New-TestCodexAction 'AddIntervention' @{date='2026-09-12';order_no='3402294620217435837';person='爸爸'}),
            (New-TestCodexAction 'ConfirmSelfDelivery' @{order_no='3402294620217435837'}),
            (New-TestCodexAction 'RestoreInventory' @{order_no='3402294620217435837'})
        )
        $reply = '📝 待确认：登记干预单、确认自配送并恢复库存。'
    } elseif ($Text -match '9900000000000000001') {
        $actions = @(
            (New-TestCodexAction 'AddIntervention' @{date='2026-12-08';order_no='9900000000000000001';person='姐姐';note='店主已恢复库存，不重复恢复库存。'}),
            (New-TestCodexAction 'SetOrderDeliveryFee' @{order_no='9900000000000000001';amount=0})
        )
        if ($Text -notmatch '模拟漏掉库存动作') {
            $actions += New-TestCodexAction 'RestoreInventory' @{order_no='9900000000000000001'}
        }
        $reply = '📝 待确认：登记干预单及其配送费和库存处理状态。'
    } elseif ($Text -match '3302310843791845601' -and $Text -match '3202310773147918261') {
        $actions = @(
            (New-TestCodexAction 'RemoveIntervention' @{order_no='3302310843791845601';note='纠正误登记的干预单'}),
            (New-TestCodexAction 'AddIntervention' @{date='2026-09-13';order_no='3202310773147918261';person='wikar';note='纠正后的真实干预单'}),
            (New-TestCodexAction 'ConfirmSelfDelivery' @{order_no='3202310773147918261'}),
            (New-TestCodexAction 'RestoreInventory' @{order_no='3202310773147918261'})
        )
        $reply = '📝 待确认：撤销错误干预，并把正确订单登记为干预。'
    } elseif ($Text -match '没有动作的修改测试') {
        $reply = '📝 待确认：执行层暂不支持这个修改。'
    } elseif ($Text -match '3402294850565247821') {
        $fee = if ($Text -match '改成8') { 8 } else { 6.5 }
        $actions = @(New-TestCodexAction 'SetOrderDeliveryFee' @{date='2026-09-12';order_no='3402294850565247821';amount=$fee})
        $reply = "📝 待确认：配送费改为 $fee 元。"
    } elseif ($Text -match '效期追问批量测试') {
        $actions = @(
            (New-TestCodexAction 'Replenishment' @{date='2026-09-12';goods_code='kw1104';quantity=6;purchase_amount=330;payment_amount=330;payment_date='2026-09-12';expiry_date='2028-02-28';note='昨日补货'}),
            (New-TestCodexAction 'Replenishment' @{date='2026-09-12';goods_code='kw1113';quantity=3;purchase_amount=0;no_expiry=$true;note='试吃装'})
        )
        $reply = '📝 待确认：效期追问测试（模拟未在本条消息提供的效期值）。'
    } elseif ($Text -match '效期追问单笔测试') {
        $actions = @(New-TestCodexAction 'Replenishment' @{date='2026-09-12';goods_code='kw1104';quantity=6;purchase_amount=330;payment_amount=330;payment_date='2026-09-12'})
        $reply = '📝 待确认：效期追问单笔测试。'
    } elseif ($Text -match '批量SKU维护测试') {
        $actions = @(
            (New-TestCodexAction 'SetCostBookQuantity' @{date='2026-09-13';goods_code='kw1104';quantity=1;note='店主确认补货前实际还有1袋'}),
            (New-TestCodexAction 'Replenishment' @{date='2026-09-13';goods_code='kw1104';quantity=2;purchase_amount=20;no_expiry=$true;note='批量测试补货'}),
            (New-TestCodexAction 'SetSkuCost' @{date='2026-09-13';goods_code='kw1109';amount=1.25;note='批量测试成本'}),
            (New-TestCodexAction 'Replenishment' @{date='2026-09-13';goods_code='kw1113';quantity=3;purchase_amount=0;no_expiry=$true;note='批量测试零成本补货'})
        )
        $reply = '📝 待确认：先纠正补货前成本账数量，再批量登记两笔补货和一笔普通成本修改。'
    } elseif ($Text -match 'kw1113') {
        $actions = @(New-TestCodexAction 'Replenishment' @{date='2026-09-13';goods_code='kw1113';quantity=12;purchase_amount=0;production_date='2026-08-26';shelf_life_value=18;shelf_life_unit='月';note='试吃装，成本为0'})
        $reply = '📝 待确认：登记 kw1113 零成本试吃装补货。'
    } elseif ($Text -match '模糊补货') {
        $actions = @(New-TestCodexAction 'Replenishment' @{date='2026-09-12';goods_code='kw1104';quantity=6;purchase_amount=330;payment_amount=330;payment_date='2026-09-12';production_date='2026-08-28';shelf_life_value=18;shelf_life_unit='个月';note='补货测试'})
        $reply = '📝 待确认：登记昨天 kw1104 补货 6 包，采购并付款 330 元。'
    } elseif ($Text -match 'kw1048.*生产日期') {
        $actions = @(New-TestCodexAction 'SetSkuBatchDate' @{goods_code='kw1048';production_date='2026-08-13';shelf_life_value=12;shelf_life_unit='月'})
        $reply = '📝 待确认：更新 kw1048 批次日期。'
    } elseif ($Text -match '线下历史订单成本修正') {
        $actions = @(New-TestCodexAction 'SetSkuCost' @{goods_code='sku_ref:199:51185331395';amount=0.17;order_no='OFF-20261026-F7A77684';note='主表成本保持0.17，只联动指定线下订单'})
        $reply = '📝 待确认：主表成本保持0.17，只联动指定线下订单。'
    } elseif ($Text -match '历史订单成本修正') {
        $actions = @(New-TestCodexAction 'SetSkuCost' @{goods_code='kw1109';amount=0;order_no='888888888888888888';note='明确修正指定历史订单成本'})
        $reply = '📝 待确认：修改 kw1109 成本，并只联动指定历史订单。'
    } elseif ($Text -match 'kw1109.*成本') {
        $actions = @(New-TestCodexAction 'SetSkuCost' @{goods_code='kw1109';amount=0;note='试吃装成本为0'})
        $reply = '📝 待确认：把 kw1109 每个销售单位成本改为0元。'
    } elseif ($Text -match '999999999999999999') {
        $actions = @(New-TestCodexAction 'AddOrderGift' @{date='2026-09-13';order_no='999999999999999999';items='kw4189×1'})
        $reply = '📝 待确认：提前登记订单赠品。'
    }
    return [pscustomobject]@{ok=$true;cached=$false;needs_information=$needsInformation;reply=$reply;actions=$actions}
}
function Invoke-PetstarEvent([string[]]$Arguments) {
    $map = Convert-PetstarArgumentsToMap $Arguments
    $action = [string]$map.action
    if (-not $script:previewMode -and $script:failNextAction -eq $action) {
        $script:failNextAction = ''
        throw "模拟执行失败：$action"
    }
    $amount = if ($map.amount) { [double]$map.amount } else { 0.0 }
    $result = switch ($action) {
        'AddIntervention' { [pscustomobject]@{order_no=$map.order_no;person=$map.person} }
        'RemoveIntervention' { [pscustomobject]@{row=86;order_no=$map.order_no;person='wikar';delivery_type='自配送';delivery_fee=0;inventory_state='已恢复';new_order_type='自然'} }
        'ConfirmSelfDelivery' { [pscustomobject]@{order_no=$map.order_no;order_type='自然单';delivery_type='自配送';delivery_fee=0;total_cost=0} }
        'SetExternalDeliveryFee' { [pscustomobject]@{order_no=$map.order_no;delivery_type='骑手配送';delivery_fee=$amount;total_cost=$amount} }
        'RestoreInventory' { [pscustomobject]@{order_no=$map.order_no;state='已恢复'} }
        'OfflineSale' { [pscustomobject]@{daily_order_no='线下1号单';sold_goods='kw4189×1';income=5;product_cost=2.1;delivery_fee=0} }
        'AddOrderGift' {
            $isPendingGift = [string]$map.order_no -eq '999999999999999999'
            [pscustomobject]@{status=$(if($isPendingGift){'pending_order'}else{'matched'});order_no=$map.order_no;daily_order_no=$(if($isPendingGift){'待同步'}else{'美团1号单'});gift_items='kw4189×1';gift_cost=2.1;pending_cost_codes=@();accounting=$(if($isPendingGift){'待匹配'}else{'并入货物成本'})}
        }
        'Replenishment' { [pscustomobject]@{goods_code=$map.goods_code;package_quantity=[double]$map.quantity;purchase_amount=[double]$map.purchase_amount;payment_amount=$(if($null-ne$map.payment_amount){[double]$map.payment_amount}else{$null});after_average_cost=$(if([double]$map.purchase_amount -eq 0){0}else{55});production_date=$map.production_date;expiry_date=$(if($map.expiry_date){$map.expiry_date}elseif($map.production_date -and $map.goods_code -eq 'kw1113'){'2028-02-26'}elseif($map.production_date){'2028-02-28'});sku_status=$(if($map.goods_code -eq 'kw1113'){$(if($script:previewMode){'will_create_pending_profile'}else{'created_pending_profile'})}else{'matched'})} }
        'ChangeSkuCode' { [pscustomobject]@{status='ready';old_code=$map.goods_code;new_code=$map.new_goods_code} }
        'SetOrderDeliveryFee' { [pscustomobject]@{order_no=$map.order_no;order_type='自然单';date='2026-09-12';daily_order_no=$(if($map.order_no -eq '9900000000000000001'){'美团5号单'}else{'美团2号单'});old_delivery_fee=0;delivery_fee=$amount} }
        'SetSkuBatchDate' { [pscustomobject]@{goods_code=$map.goods_code;production_date=$map.production_date;shelf_life="$($map.shelf_life_value)$($map.shelf_life_unit)";expiry_date='2027-08-13'} }
        'SetSkuCost' {
            if ([string]$map.order_no -like 'OFF-*') {
                [pscustomobject]@{sheet='SKU成本主表';row=199;range='F199:G199,K199,M199:O199';goods_code='kw2099';title='随机口味一支';old_baseline_cost=0.17;old_moving_average_cost=0.17;new_unit_cost=[double]$map.amount;new_moving_average_cost=[double]$map.amount;old_status='当前KW冲突待核对';new_status='当前KW冲突待核对';master_cost_changed=$false;historical_order_no=$map.order_no;historical_order_type='offline';historical_order_items=@();historical_offline_order=[pscustomobject]@{date='2026-10-26';daily_order_no='线下1号单';sold_goods='kw2099×10';old_product_cost=$null;new_product_cost=1.7;old_profit=$null;new_profit=6.3};affected_tables=@('线下订单','10月收入','驾驶舱')}
            } else {
                [pscustomobject]@{sheet='SKU成本主表';row=19;range='F19:G19,K19,M19:O19';goods_code=$map.goods_code;title='测试试吃装';old_baseline_cost=3.5;old_moving_average_cost=3.5;new_unit_cost=[double]$map.amount;new_moving_average_cost=[double]$map.amount;old_status='待人工核对';new_status='用户确认';historical_order_no=$map.order_no;historical_order_type=$(if($map.order_no){'platform'}else{$null});affected_tables=$(if($map.order_no){@('SKU成本主表','指定订单的订单商品','订单汇总','9月收入','驾驶舱')}else{@('SKU成本主表')})}
            }
        }
        default { [pscustomobject]@{} }
    }
    if ($script:previewMode) {
        $script:previewOperations.Add([pscustomobject]@{action=$action;arguments=$map;result=$result})
    } else {
        $script:testCalls.Add([pscustomobject]@{action=$action;arguments=$map})
    }
    return [pscustomobject]@{ok=$true;duplicate=$false;result=$result}
}

function Invoke-PetstarBatchSkuMaintenance($StoredOperations, $Event, [int]$StartIndex, [switch]$Preview) {
    $items = @($StoredOperations)
    $script:testBatchCalls.Add([pscustomobject]@{count=$items.Count;start_index=$StartIndex;actions=@($items.action);preview=[bool]$Preview})
    $executed = [Collections.Generic.List[object]]::new()
    foreach ($stored in $items) {
        $args = $stored.arguments
        $details = if ([string]$stored.action -eq 'Replenishment') {
            [pscustomobject]@{row=80+$executed.Count;goods_code=$args.goods_code;package_quantity=[double]$args.quantity;purchase_amount=[double]$args.purchase_amount;expiry_date=$args.expiry_date;after_average_cost=$(if([double]$args.purchase_amount-eq 0){0}else{10});sku_status=$(if($Preview -and $args.goods_code -eq 'kw1113'){'will_create_pending_profile'}else{'matched'})}
        } elseif ([string]$stored.action -eq 'SetCostBookQuantity') {
            [pscustomobject]@{sheet='SKU成本主表';row=18;goods_code=$args.goods_code;old_quantity=0;new_quantity=[double]$args.quantity;moving_average_cost=10;historical_orders_changed=$false;ledger_changed=$false}
        } else {
            [pscustomobject]@{sheet='SKU成本主表';row=19;goods_code=$args.goods_code;old_baseline_cost=3.5;new_unit_cost=[double]$args.amount;new_moving_average_cost=[double]$args.amount;historical_order_no=$null}
        }
        $executed.Add([pscustomobject]@{action=[string]$stored.action;arguments=$args;result=$details;formula_verification='success';duplicate=$false})
    }
    return $executed.ToArray()
}

$script:previewMode = $true
$script:previewOperations = [Collections.Generic.List[object]]::new()
$aliasAction = New-TestCodexAction 'OfflineSale' @{
    date='2026-09-24';items='KW5011×1、KW2089×1';amount=34.92;delivery_fee=0
    receipt_status='当天到账';platform='京东外卖';note='平台枚举归一化测试'
}
$aliasOperation = Invoke-CodexAction $aliasAction ([pscustomobject]@{message_id='alias-normalization';content='';create_time=''}) 0 'preview'
if ([string]$aliasOperation.arguments.receipt_status -ne '已到账' -or [string]$aliasOperation.arguments.platform -ne '京东到家') {
    throw "自然语言枚举没有在进入 CLI 前归一化：$($aliasOperation.arguments | ConvertTo-Json -Compress)"
}
$script:previewMode = $false
$script:previewOperations = [Collections.Generic.List[object]]::new()

$testCreateTime = [DateTimeOffset]::new(2026,9,13,12,0,0,[timespan]::FromHours(8)).ToUnixTimeMilliseconds().ToString()
$baseEvent = @{chat_id='chat-1';chat_type='p2p';message_type='text';sender_type='user';sender_id='user-1';create_time=$testCreateTime}
function Invoke-TestMessage([string]$Id,[string]$Text) {
    $event=$baseEvent.Clone();$event.message_id=$Id;$event.content=$Text
    $script:testAcks.Clear()
    $ok=Process-Event ($event|ConvertTo-Json -Compress) 'user-1'
    return [pscustomobject]@{ok=$ok;ack=($script:testAcks -join "`n")}
}

try {
    $manual = Invoke-TestMessage 'manual-sync' '麻烦同步一下八九月支出'
    if (-not $manual.ok -or $manual.ack -notmatch '已重新计算 2026-09-13' -or $manual.ack -notmatch '当天赚/亏 ¥114.12' -or $manual.ack -notmatch '没有修改人工录入字段') { throw '只读同步应返回指定日期的实际重算结果' }
    if ($script:testCostRebuildCalls -ne 1) { throw '只读同步未先重建成本快照' }

    $script:testCalls.Clear()
    $draft = Invoke-TestMessage 'draft-intervention' '昨天3402294620217435837是干预单，补单人爸爸，我自己送，没有配送费，库存已恢复'
    if ($draft.ack -notmatch '待确认' -or $draft.ack -notmatch '2026-09-12' -or $script:testCalls.Count -ne 0) { throw "干预单预览失败或预览阶段发生写入：ack=$($draft.ack) calls=$($script:testCalls.Count)" }
    $pendingBeforeRefresh = Read-PendingConfirmation
    $costCallsBeforeRefresh = $script:testCostRebuildCalls
    $refreshWhilePending = Invoke-TestMessage 'refresh-while-pending' '你重新更新一遍9月收入表中今天的订单情况，我刚刚发现，有一些 SKU 的成本填错了，所以改了一下成本。想让你重新更新一下今天的订单情况。'
    $pendingAfterRefresh = Read-PendingConfirmation
    if ($refreshWhilePending.ack -notmatch '已重新计算 2026-09-13' -or $script:testCostRebuildCalls -ne ($costCallsBeforeRefresh + 1)) { throw "存在待确认项时，独立刷新请求没有直接完成：$($refreshWhilePending.ack)" }
    if (-not $pendingAfterRefresh -or $pendingAfterRefresh.change_id -ne $pendingBeforeRefresh.change_id -or @($pendingAfterRefresh.operations).Count -ne @($pendingBeforeRefresh.operations).Count) { throw '独立刷新请求错误修改或替换了原待确认项' }
    $codexCallsBeforeConfirm = $script:testCodexCalls.Count
    $confirm = Invoke-TestMessage 'confirm-intervention' '确认'
    $actions = @($script:testCalls | ForEach-Object {$_.action})
    if ($confirm.ack -notmatch '已按确认内容完成修改' -or $confirm.ack -notmatch '干预订单第' -or $actions.Count -ne 3 -or $actions -notcontains 'AddIntervention' -or $actions -notcontains 'ConfirmSelfDelivery' -or $actions -notcontains 'RestoreInventory') { throw "干预单确认执行失败：ack=$($confirm.ack) actions=$($actions -join ',')" }
    if ($script:testCodexCalls.Count -ne $codexCallsBeforeConfirm) { throw '确认阶段不应再次调用 Codex 重解释原消息' }
    if ((Read-PendingConfirmation)) { throw '确认后未清空待确认状态' }

    $script:testCalls.Clear()
    $correctionDraft = Invoke-TestMessage 'draft-intervention-correction' '3302310843791845601不是干预单，真正的wikar干预单是3202310773147918261，还是自配送且库存已恢复'
    if ($correctionDraft.ack -notmatch '撤销错误干预' -or $correctionDraft.ack -notmatch '3302310843791845601' -or $correctionDraft.ack -notmatch '3202310773147918261' -or $script:testCalls.Count -ne 0) { throw "干预单纠错预览不完整：$($correctionDraft.ack)" }
    $correctionConfirm = Invoke-TestMessage 'confirm-intervention-correction' '确认'
    $correctionActions = @($script:testCalls | ForEach-Object action)
    if ($correctionConfirm.ack -notmatch '已撤销错误干预' -or $correctionActions.Count -ne 4 -or $correctionActions[0] -ne 'RemoveIntervention' -or $correctionActions[1] -ne 'AddIntervention' -or $correctionActions -notcontains 'ConfirmSelfDelivery' -or $correctionActions -notcontains 'RestoreInventory') { throw "干预单纠错没有按同一确认完整执行：ack=$($correctionConfirm.ack) actions=$($correctionActions -join ',')" }

    $noActionReply = Invoke-TestMessage 'no-action-fake-preview' '请做一个没有动作的修改测试'
    if ($noActionReply.ack -match '待确认' -or $noActionReply.ack -notmatch '没有生成可执行修改' -or (Read-PendingConfirmation)) { throw "无执行动作时仍发送了误导性的待确认：$($noActionReply.ack)" }

    $combinedOfflineDraft = Invoke-TestMessage 'combined-offline-cost-preview' '组合线下成本测试'
    $combinedPending = Read-PendingConfirmation
    if ($combinedOfflineDraft.ack -notmatch '成本 ¥0' -or @($combinedPending.operations).Count -ne 2 -or [double]@($combinedPending.operations)[1].result.product_cost -ne 0) { throw "组合操作预演没有按前序成本修改计算线下单：$($combinedOfflineDraft.ack)" }
    $null = Clear-PendingConfirmation

    $script:testCalls.Clear()
    $feeDraft = Invoke-TestMessage 'draft-fee' '昨天订单3402294850565247821配送费是6.5元'
    if ($feeDraft.ack -notmatch '¥0 → ¥6.5') { throw '自然单配送费预览失败' }
    $feePendingBeforeClarification = Read-PendingConfirmation
    $feeClarification = Invoke-TestMessage 'clarify-fee-without-action' '成本改成0元，但先核对'
    $feePendingAfterClarification = Read-PendingConfirmation
    if ($feeClarification.ack -notmatch '原待确认修改已保留' -or -not $feePendingAfterClarification -or $feePendingAfterClarification.change_id -ne $feePendingBeforeClarification.change_id -or $feePendingAfterClarification.operation_signature -ne $feePendingBeforeClarification.operation_signature -or @($feePendingAfterClarification.operations).Count -ne 1) {
        throw "无动作补充说明覆盖了原待确认项：ack=$($feeClarification.ack)"
    }
    $feeAmend = Invoke-TestMessage 'amend-fee' '配送费改成8元'
    if ($feeAmend.ack -notmatch '¥0 → ¥8') { throw "待确认内容修改失败：$($feeAmend.ack)" }
    $feeConfirm = Invoke-TestMessage 'confirm-fee' '确认'
    $feeCall = @($script:testCalls | Where-Object action -eq 'SetOrderDeliveryFee')[-1]
    if (-not $feeCall -or [double]$feeCall.arguments.amount -ne 8 -or $feeConfirm.ack -notmatch '¥8') { throw '自然单配送费确认执行失败' }

    $batchDraft = Invoke-TestMessage 'draft-batch' 'kw1048的生产日期是2026年8月13日，保质期12个月'
    if ($batchDraft.ack -notmatch '生产 2026-08-13' -or $batchDraft.ack -notmatch '到期 2027-08-13') { throw '生产日期与到期日期预览失败' }
    $cancel = Invoke-TestMessage 'cancel-batch' '取消'
    if ($cancel.ack -notmatch '没有修改表格' -or (Read-PendingConfirmation)) { throw '取消待确认失败' }

    $script:testCalls.Clear()
    $codexDraft = Invoke-TestMessage 'draft-codex-replenishment' '把昨天那批模糊补货也记一下，生产日期2026年8月28日，保质期18个月'
    if ($codexDraft.ack -notmatch '待确认' -or $codexDraft.ack -notmatch 'kw1104' -or $codexDraft.ack -notmatch '2026-09-12' -or $script:testCalls.Count -ne 0) { throw "Codex 结构化补货预览失败：$($codexDraft.ack)" }
    $codexConfirm = Invoke-TestMessage 'confirm-codex-replenishment' '确认'
    $replenishmentCall = @($script:testCalls | Where-Object action -eq 'Replenishment')[-1]
    if (-not $replenishmentCall -or [double]$replenishmentCall.arguments.quantity -ne 6 -or [double]$replenishmentCall.arguments.purchase_amount -ne 330 -or [string]$replenishmentCall.arguments.shelf_life_unit -ne '月' -or $codexConfirm.ack -notmatch '补货记录第.*kw1104') { throw "Codex 结构化补货确认执行失败或保质期单位未归一化：$($codexConfirm.ack)" }

    $script:testCalls.Clear()
    $zeroCostDraft = Invoke-TestMessage 'draft-zero-cost-replenishment' '今天补货 KW1113，都是试吃装，成本为0，生产日期为2026年8月26日，保质期为18个月，数量为12个'
    if ($zeroCostDraft.ack -notmatch '补货：kw1113' -or $zeroCostDraft.ack -notmatch '采购 ¥0' -or $zeroCostDraft.ack -notmatch '2028-02-26' -or $zeroCostDraft.ack -notmatch '待平台同步档案' -or $script:testCalls.Count -ne 0) { throw "零成本新SKU补货预览失败：$($zeroCostDraft.ack)" }
    $zeroCostConfirm = Invoke-TestMessage 'confirm-zero-cost-replenishment' '确认'
    $zeroCostCall = @($script:testCalls | Where-Object action -eq 'Replenishment')[-1]
    if (-not $zeroCostCall -or [double]$zeroCostCall.arguments.purchase_amount -ne 0 -or [double]$zeroCostCall.arguments.quantity -ne 12 -or $zeroCostConfirm.ack -notmatch '待平台同步') { throw "零成本新SKU补货确认执行失败：ack=$($zeroCostConfirm.ack) call=$($zeroCostCall|ConvertTo-Json -Compress -Depth 6)" }

    $script:testCalls.Clear()
    $script:testBatchCalls.Clear()
    $batchSkuDraft = Invoke-TestMessage 'draft-batch-sku-maintenance' '批量SKU维护测试，两项补货都无效期'
    if ($batchSkuDraft.ack -notmatch '待确认' -or $batchSkuDraft.ack -notmatch '不会重算历史订单' -or $batchSkuDraft.ack -notmatch '成本账数量 0 → 1' -or $script:testBatchCalls.Count -ne 1 -or -not [bool]$script:testBatchCalls[0].preview -or [int]$script:testBatchCalls[0].count -ne 4 -or $script:testCalls.Count -ne 0) {
        throw "批量 SKU 维护预览没有一次处理全部兼容动作：ack=$($batchSkuDraft.ack) batch=$($script:testBatchCalls|ConvertTo-Json -Compress -Depth 8) single=$($script:testCalls.Count)"
    }
    $batchSkuConfirm = Invoke-TestMessage 'confirm-batch-sku-maintenance' '确认'
    $executionBatchCalls = @($script:testBatchCalls | Where-Object { -not [bool]$_.preview })
    if ($script:testBatchCalls.Count -ne 2 -or $executionBatchCalls.Count -ne 1 -or [int]$executionBatchCalls[0].count -ne 4 -or $script:testCalls.Count -ne 0 -or $batchSkuConfirm.ack -notmatch '补货记录第' -or $batchSkuConfirm.ack -notmatch '成本账数量 0 → 1' -or $batchSkuConfirm.ack -notmatch '未修改历史订单或经营简账') {
        throw "批量 SKU 维护没有一次执行全部兼容动作：ack=$($batchSkuConfirm.ack) batch=$($script:testBatchCalls|ConvertTo-Json -Compress -Depth 8) single=$($script:testCalls.Count)"
    }

    $script:testCalls.Clear()
    $script:testBatchCalls.Clear()
    $dateEvent = [pscustomobject]@{create_time=[string]([datetimeoffset]'2026-09-13T12:30:00+08:00').ToUnixTimeMilliseconds()}
    $dateOp = New-TestCodexAction 'Replenishment' @{goods_code='kw1104';quantity=2;purchase_amount=20;expiry_date='2027-03-18'}
    Set-ReplenishmentExpirySourceFacts @($dateOp) '昨天补货 KW1104 2包20元，到期日2027-03-18' $dateEvent
    if ((Get-ReplenishmentExpiryQuestion @($dateOp)) -or $dateOp.arguments.date -ne (Resolve-MessageDate '昨天' $dateEvent.create_time).ToString('yyyy-MM-dd')) { throw '已提供的完整效期仍被追问，或者错把效期当成采购日期' }
    $partial = New-TestCodexAction 'Replenishment' @{goods_code='kw1104';quantity=2;purchase_amount=20;production_date='2026-08-28'}
    Set-ReplenishmentExpirySourceFacts @($partial) '昨天补货 KW1104 2包20元，生产日期2026-08-28' $dateEvent
    $partialQ = Get-ReplenishmentExpiryQuestion @($partial)
    $partialAnswer = Resolve-ReplenishmentExpiryAnswer '保质期18个月' $partialQ
    if ($partialAnswer.production_date -ne '2026-08-28' -or $partialAnswer.shelf_life_value -ne 18) { throw '补答保质期不应丢失已经提供的生产日期' }
    $pretendNone = New-TestCodexAction 'Replenishment' @{goods_code='kw1104';quantity=2;purchase_amount=20;no_expiry=$true}
    Set-ReplenishmentExpirySourceFacts @($pretendNone) '昨天补货 KW1104 2包20元，暂时没有到期日期' $dateEvent
    if (-not (Get-ReplenishmentExpiryQuestion @($pretendNone))) { throw '缺少日期证据时不得擅自认定无效期' }
    $textOnly = New-TestCodexAction 'Replenishment' @{goods_code='kw1104';quantity=2;purchase_amount=20;note='没有过期日期'}
    Set-ReplenishmentExpirySourceFacts @($textOnly) '昨天补货 KW1104 2包20元，没有过期日期' $dateEvent
    if (-not $textOnly.arguments.no_expiry -or (Get-ReplenishmentExpiryQuestion @($textOnly))) { throw '用户明确无效期不应只写在备注' }
    Set-ReplenishmentExpirySourceFacts @($textOnly) '昨天补货 KW1104 2包20元，到期日暂时不知道，先留空' $dateEvent
    if (-not $textOnly.arguments.expiry_pending -or $textOnly.arguments.no_expiry -or (Get-ReplenishmentExpiryQuestion @($textOnly))) { throw '原消息效期先留空未进入待补状态' }
    $otherLot = New-TestCodexAction 'Replenishment' @{goods_code='kw1113';quantity=2;purchase_amount=20;no_expiry=$true}
    Set-ReplenishmentExpirySourceFacts @($textOnly,$otherLot) '昨天补货 KW1104 2包20元，没有过期日期；KW1113 2包20元' $dateEvent
    if (-not $textOnly.arguments.no_expiry -or $otherLot.arguments.no_expiry -or $otherLot.arguments.expiry_pending) { throw '不同 SKU 的效期状态被混用' }
    $expiryDraft = Invoke-TestMessage 'draft-missing-expiry' '昨天补货效期追问批量测试'
    $expiryPending = Read-PendingConfirmation
    if ($expiryDraft.ack -notmatch 'kw1104.*数量 6.*¥330' -or $expiryDraft.ack -notmatch '有到期日吗' -or -not $expiryPending.awaiting_replenishment_expiry -or -not $expiryPending.needs_information -or $script:testBatchCalls.Count -or $script:testCalls.Count) { throw '多项补货缺效期时未挡住整批预览与写入' }
    $tooEarly = Invoke-TestMessage 'expiry-confirm-too-early' '确认'
    if ($tooEarly.ack -notmatch '有到期日吗' -or $script:testBatchCalls.Count -or $script:testCalls.Count) { throw '未补效期却提前执行' }
    $invalidExpiry = Invoke-TestMessage 'expiry-invalid' '2027-02-30'
    if ($invalidExpiry.ack -notmatch '有到期日吗' -or $script:testBatchCalls.Count) { throw '无效日期错误放行' }
    $otherSku = Invoke-TestMessage 'expiry-wrong-sku' 'kw9999 2027-03-18'
    if ((Read-PendingConfirmation).operation_signature -ne $expiryPending.operation_signature) { throw '其他货号日期串入原补货' }
    $firstExpiry = Invoke-TestMessage 'expiry-first' 'kw1104 到期日是2027年3月18日'
    $secondPending = Read-PendingConfirmation
    if ($firstExpiry.ack -notmatch 'kw1113.*数量 3.*¥0' -or $secondPending.operations[0].arguments.expiry_date -ne '2027-03-18' -or $secondPending.operations[1].arguments.no_expiry -eq $true -or $script:testBatchCalls.Count) { throw '补答后未保存对应日期、追问下一商品，或错误继承了无效期' }
    $allExpiry = Invoke-TestMessage 'expiry-second' '无效期'
    $readyExpiry = Read-PendingConfirmation
    if ($allExpiry.ack -notmatch '待确认' -or $allExpiry.ack -notmatch '本批到期日：2027-03-18' -or $allExpiry.ack -notmatch '无效期，日期留空' -or $readyExpiry.needs_information -or $script:testBatchCalls.Count -ne 1 -or -not $script:testBatchCalls[0].preview -or $readyExpiry.operations[0].arguments.date -ne '2026-09-12' -or [double]$readyExpiry.operations[0].arguments.payment_amount -ne 330 -or $readyExpiry.change_id -ne $expiryPending.change_id) { throw '补答丢失原日期、付款、确认编号或绕开确认' }
    $expiryConfirm = Invoke-TestMessage 'confirm-complete-expiry' '确认'
    if ($expiryConfirm.ack -notmatch '补货记录第' -or $script:testBatchCalls.Count -ne 2 -or (Read-PendingConfirmation)) { throw '已补齐效期的整批补货未正常执行' }

    $script:testCalls.Clear()
    $singleExpiry = Invoke-TestMessage 'draft-single-expiry' '昨天补货效期追问单笔测试'
    $singleAck = Invoke-TestMessage 'single-expiry-unavailable' '有，暂时没查到日期'
    if ($singleAck.ack -notmatch '有到期日吗' -or $script:testCalls.Count) { throw '有日期但尚未知时应保留待补充' }
    $singleNone = Invoke-TestMessage 'single-expiry-none' '没有'
    if ($singleNone.ack -notmatch '无效期，日期留空' -or $script:testCalls.Count) { throw '确认无效期应重新预览，不应立即写入' }
    $singleConfirm = Invoke-TestMessage 'confirm-single-expiry' '确认'
    $final = $script:testCalls[-1]
    if ($final.action -ne 'Replenishment' -or $final.arguments.no_expiry -ne $true -or [double]$final.arguments.quantity -ne 6 -or $singleConfirm.ack -notmatch '无效期，日期留空') { throw '单笔无效期确认未保留原补货或日期留空口径' }

    $script:testCalls.Clear()
    $null = Invoke-TestMessage 'draft-combined-expiry' '昨天补货效期追问单笔测试'
    $current = Read-PendingConfirmation
    $why = Invoke-TestMessage 'ask-active-missing-expiry' '缺少什么关键信息'
    $quotedWhy = Invoke-TestMessage 'quote-active-missing-expiry' '你刚刚发我“这项还缺关键信息，暂时不能执行。”'
    if ($why.ack -notmatch $current.change_id -or $why.ack -notmatch 'kw1104.*数量 6.*¥330' -or
        $quotedWhy.ack -notmatch 'kw1104' -or $script:testCalls.Count) { throw '追问不应串到别的货号或触发写入' }
    $wrong = Invoke-TestMessage 'combined-wrong-id' '确认 87654321，没有过期日期'
    if ($wrong.ack -notmatch '避免执行错账' -or $script:testCalls.Count) { throw '带错误编号的混合确认不得执行' }
    $wrongSku = Invoke-TestMessage 'combined-wrong-sku' '确认，KW9999没有过期日期'
    if ($wrongSku.ack -notmatch 'kw1104' -or $script:testCalls.Count) { throw '其他 SKU 的无效期串入了当前待确认项' }
    $combined = Invoke-TestMessage 'confirm-and-none-expiry' '确认，没有过期日期'
    if ($script:testCalls.Count -ne 1 -or -not $script:testCalls[0].arguments.no_expiry -or
        [double]$script:testCalls[0].arguments.payment_amount -ne 330 -or $combined.ack -notmatch '无效期，日期留空' -or (Read-PendingConfirmation)) { throw '同一句补充无效期并确认未正确执行一次' }

    $script:testCalls.Clear()
    $null = Invoke-TestMessage 'draft-suffix-expiry' '昨天补货效期追问单笔测试'
    $suffixPending = Read-PendingConfirmation
    $fallbackDraft = $suffixPending | ConvertTo-Json -Depth 20 | ConvertFrom-Json
    $fallbackDraft.change_id = 'ABCDEF10'
    $fallbackDraft.original_message = '这批是不带日期的，确定'
    $fallbackDraft.operations[0].arguments.no_expiry = $true
    $fallbackDraft.operation_signature = Get-OperationSignature $fallbackDraft.operations
    if (-not (Add-PendingConfirmation $fallbackDraft).duplicate -or @((Read-PendingConfirmationState).queue).Count -ne 0) {
        throw '语义解析兜底产生的效期补答不得另建同一笔采购'
    }
    $independentLot = $suffixPending | ConvertTo-Json -Depth 20 | ConvertFrom-Json
    $independentLot.change_id = 'ABCDEF11'
    $independentLot.original_message = '同一天又补货一批 kw1104 6袋，330元'
    if ((Add-PendingConfirmation $independentLot).duplicate -or @((Read-PendingConfirmationState).queue).Count -ne 1) {
        throw '明确另补一批时不能仅凭相同货号、数量和金额合并'
    }
    Save-PendingConfirmationState ([pscustomobject]@{active=$suffixPending;queue=@()})
    $queuedIntervention = Invoke-TestMessage 'draft-intervention-behind-expiry' '昨天3402294620217435837是干预单，补单人爸爸，我自己送，库存已恢复'
    $saved = Read-PendingConfirmationState
    $intervention = @($saved.queue)[0]
    if ($queuedIntervention.ack -match '回复“确认”执行' -or $queuedIntervention.ack -notmatch $suffixPending.change_id -or
        $queuedIntervention.ack -notmatch '只处理当前这笔') { throw '排队回执不应引导用户确认到错误的队首' }
    $beforeModel = $script:testCodexCalls.Count
    $nextStatus = Invoke-TestMessage 'peek-next-queue' '确认下一个批次'
    $orderStatus = Invoke-TestMessage 'refer-to-queued-intervention' '说的是那个干预订单登记'
    if ($nextStatus.ack -notmatch $intervention.change_id -or $orderStatus.ack -notmatch $intervention.change_id -or
        $script:testCodexCalls.Count -ne $beforeModel -or $script:testCalls.Count -or @((Read-PendingConfirmationState).queue).Count -ne 1) {
        throw '引用排队事项不应调用模型另建草稿或提前执行'
    }
    $paraphrase = $intervention | ConvertTo-Json -Depth 20 | ConvertFrom-Json
    $paraphrase.change_id = 'ABCDEF01'
    $paraphrase.operations[0].arguments.note = '同一笔订单的另一种说法'
    $paraphrase.operation_signature = Get-OperationSignature $paraphrase.operations
    $samePlan = Add-PendingConfirmation $paraphrase
    if (-not $samePlan.duplicate -or $samePlan.existing.change_id -ne $intervention.change_id) { throw '同订单同操作仅改备注措辞没有去重' }
    $changedPlan = $paraphrase | ConvertTo-Json -Depth 20 | ConvertFrom-Json
    $changedPlan.change_id = 'ABCDEF02'
    $changedPlan.operations[0].arguments.person = '姐姐'
    $changedPlan.operation_signature = Get-OperationSignature $changedPlan.operations
    if (Get-PendingInterventionSignature $changedPlan.operations | Where-Object { $_ -eq (Get-PendingInterventionSignature $intervention.operations) }) {
        throw '不同补单人不能被视为同一修改'
    }
    $suffix = Invoke-TestMessage 'none-expiry-then-confirm' '没有到期日，确认'
    if ($script:testCalls.Count -ne 1 -or -not $script:testCalls[0].arguments.no_expiry -or
        $script:testCalls[0].arguments.event_id -notmatch $suffixPending.change_id -or
        $suffix.ack -notmatch '无效期，日期留空' -or (Read-PendingConfirmation).change_id -ne $intervention.change_id) {
        throw '确认词后置未绑定原编号执行一次并推进队列'
    }
    $repeated = Invoke-TestMessage 'repeated-expiry-after-commit' '没有到期日，确认'
    if ($repeated.ack -notmatch '没有新建补货' -or $script:testCodexCalls.Count -ne $beforeModel -or
        $script:testCalls.Count -ne 1 -or (Read-PendingConfirmation).change_id -ne $intervention.change_id) {
        throw '重复效期回复串到下一笔或新建了草稿'
    }
    $null = Invoke-TestMessage 'cancel-queued-intervention-fixture' '取消'
    $noPending = Invoke-TestMessage 'repeated-expiry-with-empty-queue' '没有到期日，确认'
    if ($noPending.ack -notmatch '当前没有对应的待确认补货' -or $script:testCalls.Count -ne 1 -or (Read-PendingConfirmation)) {
        throw '队列已空时的旧确认不应新建补货'
    }

    $script:testCalls.Clear()
    $null = Invoke-TestMessage 'draft-deferred-expiry' '昨天补货效期追问单笔测试'
    $negative = Invoke-TestMessage 'deferred-expiry-do-not-book' '确认，先留空，不要记账'
    if ($negative.ack -notmatch '有到期日吗' -or $script:testCalls.Count) { throw '先留空但明确不记账时不得执行' }
    $deferred = Invoke-TestMessage 'defer-expiry-before-confirm' '暂时不知道到期日期，先留空'
    if ($deferred.ack -notmatch '效期待补' -or $script:testCalls.Count -or (Read-PendingConfirmation).needs_information) { throw '效期待补没有进入可确认状态' }
    $deferredConfirm = Invoke-TestMessage 'confirm-deferred-expiry' '确认，效期先留空'
    if ($script:testCalls.Count -ne 1 -or -not $script:testCalls[0].arguments.expiry_pending -or
        $script:testCalls[0].arguments.no_expiry -or $deferredConfirm.ack -notmatch '效期待补') { throw '效期待补没有作为独立状态执行' }

    $script:testCalls.Clear()
    $null = Invoke-TestMessage 'draft-legacy-expiry' '昨天补货效期追问单笔测试'
    $old = Read-PendingConfirmation
    $oldId = $old.change_id
    $old.needs_information = $false
    $old.awaiting_replenishment_expiry = $false
    $old.effective_message = "确认，没有过期日期；原待确认请求：$($old.original_message)"
    $old.operations[0] | Add-Member NoteProperty result ([pscustomobject]@{goods_code='kw1104'}) -Force
    Write-PendingConfirmation $old
    $legacy = Invoke-TestMessage 'legacy-explicit-confirmation' "确认 $oldId"
    if ($script:testCalls.Count -ne 1 -or -not $script:testCalls[0].arguments.no_expiry -or $legacy.ack -notmatch '无效期' -or
        [double]$script:testCalls[0].arguments.quantity -ne 6 -or (Read-PendingConfirmation)) { throw '旧编号确认没有根据原补答恢复无效期' }

    $codexQuestion = Invoke-TestMessage 'codex-question' '你现在用什么方式理解我的话？'
    if (-not $codexQuestion.ok -or $codexQuestion.ack -notmatch '本机 Codex 正常回答') { throw 'Codex 普通对话回退失败' }

    $script:testCalls.Clear()
    $pendingGiftDraft = Invoke-TestMessage 'draft-pending-gift' '999999999999999999这单送了kw4189×1作为赠品'
    if ($pendingGiftDraft.ack -notmatch '订单尚未同步' -or $script:testCalls.Count -ne 0) { throw "未同步订单赠品预览失败：$($pendingGiftDraft.ack)" }
    $pendingGiftConfirm = Invoke-TestMessage 'confirm-pending-gift' '确认'
    $giftCall = @($script:testCalls | Where-Object action -eq 'AddOrderGift')[-1]
    if (-not $giftCall -or $pendingGiftConfirm.ack -notmatch '赠品记录' -or $pendingGiftConfirm.ack -notmatch '等待订单同步') { throw "未同步订单赠品确认失败：$($pendingGiftConfirm.ack)" }

    $script:testCalls.Clear()
    $costDraft = Invoke-TestMessage 'draft-sku-cost' '把kw1109的销售单位成本改成0元，这是试吃装'
    if ($costDraft.ack -notmatch 'SKU成本主表第19行' -or $costDraft.ack -notmatch '¥3.5 → ¥0' -or $costDraft.ack -match '订单商品' -or $costDraft.ack -notmatch '不会自动重算历史订单' -or $script:testCalls.Count -ne 0) { throw "普通SKU成本修改错误联动历史订单：$($costDraft.ack)" }
    $costConfirm = Invoke-TestMessage 'confirm-sku-cost' '确认'
    $costCall = @($script:testCalls | Where-Object action -eq 'SetSkuCost')[-1]
    if (-not $costCall -or [double]$costCall.arguments.amount -ne 0 -or $costCall.arguments.order_no -or $costConfirm.ack -notmatch 'SKU成本主表第19行' -or $costConfirm.ack -notmatch '未修改历史订单') { throw "普通SKU成本确认错误联动历史订单：$($costConfirm.ack)" }

    $script:testCalls.Clear()
    $targetedCostDraft = Invoke-TestMessage 'draft-targeted-order-cost' '历史订单成本修正：订单888888888888888888的kw1109成本改成0元'
    if ($targetedCostDraft.ack -notmatch '明确联动历史订单：888888888888888888' -or $targetedCostDraft.ack -notmatch '指定订单的订单商品' -or $script:testCalls.Count -ne 0) { throw "指定历史订单成本预览失败：$($targetedCostDraft.ack)" }
    $targetedCostConfirm = Invoke-TestMessage 'confirm-targeted-order-cost' '确认'
    $targetedCostCall = @($script:testCalls | Where-Object action -eq 'SetSkuCost')[-1]
    if (-not $targetedCostCall -or $targetedCostCall.arguments.order_no -ne '888888888888888888' -or $targetedCostConfirm.ack -notmatch '已按明确要求更新订单 888888888888888888') { throw "指定历史订单成本确认失败：$($targetedCostConfirm.ack)" }

    $script:testCalls.Clear()
    $offlineCostDraft = Invoke-TestMessage 'draft-targeted-offline-cost' '线下历史订单成本修正：OFF-20261026-F7A77684 的第199行商品成本保持0.17元'
    if ($offlineCostDraft.ack -notmatch '主表成本保持 ¥0.17' -or $offlineCostDraft.ack -notmatch '2026-10-26 线下1号单' -or $offlineCostDraft.ack -notmatch '货物成本：未填写 → ¥1.7' -or $offlineCostDraft.ack -notmatch '利润：未填写 → ¥6.3' -or $offlineCostDraft.ack -match '将更新：SKU成本主表' -or $script:testCalls.Count -ne 0) { throw "指定线下历史订单成本预览失败：$($offlineCostDraft.ack)" }
    $offlineCostConfirm = Invoke-TestMessage 'confirm-targeted-offline-cost' '确认'
    $offlineCostCall = @($script:testCalls | Where-Object action -eq 'SetSkuCost')[-1]
    if (-not $offlineCostCall -or $offlineCostCall.arguments.order_no -ne 'OFF-20261026-F7A77684' -or [double]$offlineCostCall.arguments.amount -ne 0.17 -or $offlineCostConfirm.ack -notmatch '成本保持 ¥0.17，未修改主表' -or $offlineCostConfirm.ack -notmatch '线下1号单（OFF-20261026-F7A77684）') { throw "指定线下历史订单成本确认失败：$($offlineCostConfirm.ack)" }

    $script:testCalls.Clear()
    $failureDraft = Invoke-TestMessage 'draft-confirmation-failure' '昨天3402294620217435837是干预单，补单人爸爸，我自己送，没有配送费，库存已恢复'
    $failureChangeId = (Read-PendingConfirmation).change_id
    $script:failNextAction = 'ConfirmSelfDelivery'
    $failureConfirm = Invoke-TestMessage 'confirm-with-explicit-failure' '确认'
    if ($failureConfirm.ack -notmatch [regex]::Escape($failureChangeId) -or $failureConfirm.ack -notmatch '3402294620217435837' -or $failureConfirm.ack -notmatch '失败阶段：执行已确认修改' -or $failureConfirm.ack -notmatch '仍保留在待确认队列' -or -not (Read-PendingConfirmation)) {
        throw "确认失败提示不明确或错误清空了待确认项：$($failureConfirm.ack)"
    }
    $pendingAfterFailure = Read-PendingConfirmation
    if (@($pendingAfterFailure.completed_operations | Where-Object { $null -ne $_ }).Count -ne 0 -or $failureConfirm.ack -notmatch '全部回滚') { throw "确认失败后不应保留半成品进度：$($pendingAfterFailure | ConvertTo-Json -Compress -Depth 20)" }
    $failureRetry = Invoke-TestMessage 'retry-confirmation-failure' '确认'
    if ($failureRetry.ack -notmatch '已按确认内容完成修改' -or (Read-PendingConfirmation)) { throw '失败后的确认重试没有成功完成' }
    $failureActionNames = @($script:testCalls | ForEach-Object { $_.action })
    if (@($failureActionNames | Where-Object { $_ -eq 'AddIntervention' }).Count -ne 2 -or @($failureActionNames | Where-Object { $_ -eq 'ConfirmSelfDelivery' }).Count -ne 1 -or @($failureActionNames | Where-Object { $_ -eq 'RestoreInventory' }).Count -ne 1) { throw "原子回滚后的整条重试范围不正确：$($failureActionNames -join ',')" }

    $script:testCalls.Clear()
    $firstQueued = Invoke-TestMessage 'queue-first' '昨天3402294620217435837是干预单，补单人爸爸，我自己送，没有配送费，库存已恢复'
    $secondQueued = Invoke-TestMessage 'queue-second' '把kw1109的销售单位成本改成0元，这是试吃装'
    $queueState = Read-PendingConfirmationState
    if ($secondQueued.ack -notmatch '第 2 项待确认' -or @($queueState.queue).Count -ne 1 -or $script:testCalls.Count -ne 0) { throw "待确认队列没有保存第二项：$($secondQueued.ack)" }
    $firstConfirm = Invoke-TestMessage 'queue-confirm-first' '确认'
    $afterFirstQueueState = Read-PendingConfirmationState
    if ($firstConfirm.ack -notmatch '下一项待确认' -or $afterFirstQueueState.active.change_id -ne @($queueState.queue)[0].change_id -or @($afterFirstQueueState.queue).Count -ne 0) { throw '第一项完成后没有正确展示下一项，或残留了空队列项' }
    $secondConfirm = Invoke-TestMessage 'queue-confirm-second' '确认'
    if ((Read-PendingConfirmation) -or @($script:testCalls | Where-Object action -eq 'SetSkuCost').Count -ne 1) { throw '第二项待确认没有按队列执行' }

    $stalePending = [pscustomobject]@{change_id='DEADBEEF';conversation_hash=(Get-ConversationHash ([pscustomobject]$baseEvent));original_message='旧说明';effective_message='旧说明';original_create_time=$testCreateTime;created_at=[datetimeoffset]::Now.ToString('o');expires_at=[datetimeoffset]::Now.AddHours(1).ToString('o');preview='只是一段说明';needs_information=$true;mutation_count=0;operations=@();operation_signature='[]'}
    Write-PendingConfirmation $stalePending
    $staleRecovery = Invoke-TestMessage 'recover-empty-pending' '把kw1109的销售单位成本改成0元，这是试吃装'
    $recoveredPending = Read-PendingConfirmation
    if ($staleRecovery.ack -notmatch 'SKU成本主表第19行' -or -not $recoveredPending -or $recoveredPending.change_id -eq 'DEADBEEF' -or @($recoveredPending.operations).Count -ne 1) { throw "零操作旧待确认项没有被安全恢复：$($staleRecovery.ack)" }
    $null = Clear-PendingConfirmation

    $rateLimitEvent = $baseEvent.Clone(); $rateLimitEvent.message_id='preview-rate-limit'; $rateLimitEvent.content='模拟预览限流并修改成本'
    $script:testAcks.Clear()
    $rateLimitResult = Process-EventWithLedger ($rateLimitEvent | ConvertTo-Json -Compress) 'user-1' 'test'
    $rateLimitAck = $script:testAcks -join "`n"
    if ($rateLimitResult -ne 'failed_retryable' -or $rateLimitAck -notmatch '约 2 分钟后尝试重试' -or $rateLimitAck -match '无法生成待确认预览') { throw "预览阶段限流没有转入安全重试：result=$rateLimitResult ack=$rateLimitAck" }
    $script:testAcks.Clear()
    $replayedLimit = Process-EventWithLedger ($rateLimitEvent | ConvertTo-Json -Compress) 'user-1' 'replay'
    if ($replayedLimit -ne 'failed_retryable' -or $script:testAcks.Count -ne 0) { throw '同一限流消息重放时重复发送了飞书提醒，或停止了重试' }

    $missingInventoryEvent = $baseEvent.Clone(); $missingInventoryEvent.message_id='missing-inventory'
    $missingInventoryEvent.content='9900000000000000001是干预订单，补单人是姐姐，无骑手配送费，库存已恢复（模拟漏掉库存动作）'
    $script:testAcks.Clear()
    $missingInventoryResult = Process-EventWithLedger ($missingInventoryEvent | ConvertTo-Json -Compress) 'user-1' 'test'
    if ($missingInventoryResult -ne 'needs_clarification' -or (Read-PendingConfirmation) -or ($script:testAcks -join '') -notmatch '未生成可执行预览') { throw '遗漏库存处理状态的新草稿没有被拦截' }

    $script:testCalls.Clear()
    $dec8Draft = Invoke-TestMessage 'compound-dec8-intervention' '9900000000000000001是一笔干预订单，补单人是姐姐，没有骑手配送费，我已经恢复了库存'
    $dec8Pending = Read-PendingConfirmation
    if ($dec8Draft.ack -notmatch '配送费：美团5号单｜¥0 → ¥0｜干预单' -or $dec8Draft.ack -match '自然单' -or $dec8Draft.ack -notmatch '飞书标记为已恢复，不修改美团库存' -or $script:testCalls.Count -ne 0) { throw "组合预览与订单登记后分类不符：$($dec8Draft.ack)" }
    $feeOperation = @($dec8Pending.operations)[1]
    $standaloneFee = Format-ConfirmationPreview 'NATURAL' @($feeOperation) ''
    if ($standaloneFee -notmatch '自然单') { throw '未登记为干预的独立配送费预览错误改变分类' }
    $otherFee = $feeOperation | ConvertTo-Json -Depth 15 | ConvertFrom-Json
    $otherFee.arguments.order_no = '9900000000000000002'
    $otherFee.result.daily_order_no = '美团6号单'
    $mixedPreview = Format-ConfirmationPreview 'MIXED' (@($dec8Pending.operations) + $otherFee) ''
    if ($mixedPreview -notmatch '美团6号单｜¥0 → ¥0｜自然单') { throw '一笔干预订单污染另一笔订单的配送费预览' }

    $dec8Pending.operations = @($dec8Pending.operations | Where-Object action -ne 'RestoreInventory')
    $dec8Pending.mutation_count = 2
    $dec8Pending.preview = '旧预览：自然单'
    $dec8Pending.operation_signature = Get-OperationSignature $dec8Pending.operations
    Write-PendingConfirmation $dec8Pending
    $blockedOld = Invoke-TestMessage 'confirm-incomplete-dec8-intervention' "确认 $($dec8Pending.change_id)"
    if ($blockedOld.ack -notmatch '不能直接执行' -or $script:testCalls.Count -ne 0 -or (Read-PendingConfirmation).change_id -ne $dec8Pending.change_id) { throw '旧草稿未安全保留，或已开始执行不完整账务' }
    $amendedDec8 = Invoke-TestMessage 'repair-dec8-intervention' '补充：库存已经由我恢复，只更新飞书处理状态'
    $repairedDec8 = Read-PendingConfirmation
    if ($amendedDec8.ack -notmatch '飞书标记为已恢复' -or $repairedDec8.change_id -ne $dec8Pending.change_id -or $repairedDec8.mutation_count -ne 3 -or $script:testCalls.Count -ne 0) { throw "补齐库存状态没有重建原草稿：$($amendedDec8.ack)" }
    $null = Clear-PendingConfirmation

    if (@($script:testCodexCalls | Where-Object {$_.text -match '3402294620217435837'}).Count -eq 0) { throw '干预单自然语言没有经过 Codex' }

    # Task routing is tested with an in-memory adapter; never touch Feishu.
    $script:todoTestCalls=0
    function Invoke-PetstarTodoActions($Event,$Actions){
        if($script:todoTestBusy){throw '另一个经营数据事务仍在执行，本次未写入'}
        $script:todoTestCalls++
        return [pscustomobject]@{ok=$true;needs_information=$false;reply='已新增待办：明天补货KW1106'}
    }
    function Invoke-PetstarCodex($Text,$MessageId,$Mode){
        if($Mode -ne 'normal'){throw '待办不应进入财务预览'}
        $actions=@((New-TestCodexAction 'AddTodo' @{todo_text='明天补货KW1106';todo_date='tomorrow'}))
        if($Text -match '混合'){$actions+=New-TestCodexAction 'SetSkuCost' @{goods_code='kw1106';amount=21}}
        return [pscustomobject]@{ok=$true;actions=$actions;needs_information=$false;reply='尚未执行'}
    }
    $script:todoTestBusy=$false
    $script:testCalls.Clear()
    $todoAck=Invoke-TestMessage 'todo-add' '新增待办事项：明天补货KW1106'
    if(-not $todoAck.ok -or $todoAck.ack -notmatch '已新增待办' -or $script:todoTestCalls -ne 1 -or $script:testCalls.Count -ne 0 -or (Read-PendingConfirmation)){throw '纯待办没有直接登记或误触发记账'}
    $mixedAck=Invoke-TestMessage 'todo-mixed' '混合待办与成本修改'
    if($mixedAck.ack -notmatch '分开发送' -or $script:todoTestCalls -ne 1 -or $script:testCalls.Count -ne 0){throw '混合消息不应执行任何部分'}
    if(Test-PendingAmendment '待办：明天改KW1106成本' ([pscustomobject]@{})){throw '待办误当成财务待确认项补充'}
    $script:todoTestBusy=$true
    $todoBusyEvent=$baseEvent.Clone();$todoBusyEvent.message_id='todo-lock-busy';$todoBusyEvent.content='待办事项是核对进货单'
    $todoBusy=Process-EventWithLedger ($todoBusyEvent|ConvertTo-Json -Compress) 'user-1' 'test'
    if($todoBusy -ne 'failed_retryable' -or $script:todoTestCalls -ne 1){throw '待办锁忙未持久保留为可重试'}
    [ordered]@{ok=$true;command_json='multiline-supported';ack_idempotency='max-50';ack_outbox='queue-and-retry';routing='codex-first';manual_sync='codex-dispatched';intervention='preview-confirm';intervention_correction='remove-add-atomic';non_executable_reply='not-pending';confirmation_execution='stored-plan-no-reparse';confirmation_failure='atomic-rollback-and-full-retry';delivery_fee='preview-amend-confirm';pending_amendment='zero-action-retains-original';stale_pending='auto-recovered';preview_rate_limit='deferred-retry';batch_date='calculated-preview-cancel';zero_cost_new_sku='preview-confirm';codex_question='direct-reply';pending_gift='preview-confirm-auto-match';sku_cost='explicit-preview-confirm';batch_sku_maintenance='preview-and-execute-single-call';pending_queue='fifo-preserved'} | ConvertTo-Json -Depth 5
} finally {
    if (Test-Path -LiteralPath $testStateRoot) { Remove-Item -LiteralPath $testStateRoot -Recurse -Force }
}
