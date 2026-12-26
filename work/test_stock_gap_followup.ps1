$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'agent/replenishment_watch.ps1')
$errors=$null
$ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $root 'agent/lark_event_bridge.ps1'),[ref]$null,[ref]$errors)
if ($errors) { throw $errors[0] }
foreach ($n in $ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in @('Resolve-OpeningAmendment','Get-ConfirmationWithExpiry','Test-ConfirmationText','Test-CancellationText','Invoke-ConfirmationFlow','Get-RequestedConfirmationId','Get-ReplenishmentExpiryQuestion','Get-CodexActionValue')},$true)) {
    Invoke-Expression $n.Extent.Text
}
$script:cases=0
function Check($value,$why) { if (-not $value) { throw $why }; $script:cases++ }
$buy=[pscustomobject]@{action='Replenishment';arguments=[pscustomobject]@{goods_code='kw1028';date='2026-12-20';quantity=4;purchase_amount=212;expiry_pending=$true}}
$script:draftMock=[pscustomobject]@{change_id='03E6912A';operations=@($buy);needs_information=$false;mutation_count=1;preview='51.0416';original_message='补货';original_create_time='1234'}
function Get-ActivePendingConfirmation { $script:draftMock }
function Write-PendingConfirmation($Pending) { $script:draftMock=$Pending }
function Send-Acknowledgement { }
function New-ConfirmationDraftFromCodexResult($event,$msg,$plan,$id) {
    $plan.actions[1] | Add-Member -NotePropertyName result -NotePropertyValue @{after_average_cost=53}
    [pscustomobject]@{operations=$plan.actions;needs_information=$false;preview='53';change_id=$id;created_at='';expires_at='';mutation_count=2}
}
$e=[pscustomobject]@{content='';create_time='1234';message_id='test'}
$null=Invoke-ConfirmationFlow $e 'test' '入库后，平均移动成本应该是53元'
Check ($script:draftMock.needs_information -and $script:draftMock.opening_expected_cost -eq 53) 'old preview not frozen'
$null=Invoke-ConfirmationFlow $e 'test' '确认:本次补货前实际剩余数量是 0 袋'
Check ($script:draftMock.preview -eq '53' -and $script:draftMock.operations[0].action -eq 'SetCostBookQuantity' -and $script:draftMock.operations[0].arguments.quantity -eq 0) 'incorrect zero correction'
Check ($script:draftMock.operations[1].arguments.expiry_pending) 'lost expiry'
Check (-not (Resolve-OpeningAmendment $script:draftMock 'kw2038 补货前0袋')) 'wrong SKU'
Check (-not (Resolve-OpeningAmendment $script:draftMock '补货前是0袋吗？')) 'question applied'
function Item($id,$n,$held=0) { [pscustomobject]@{id="$id";code="KW$id";qty=[double]$n;held=$held} }
$prev=@{day='2026-12-26';stock=@((Item 1 2),(Item 2 4),(Item 3 0 2));batches=@('old')}
$observed=@((Item 1 6),(Item 2 1),(Item 3 2),(Item 4 2),(Item 5 0))
$buyRow=@{id='1';key='new';day='2026-12-27';units=4}
$gaps=@(Get-ReplenishmentGaps $prev $observed @($buyRow))
Check ($gaps.Count -eq 1 -and $gaps[0].id -eq '4') 'receipt, sale, restored stock, new SKU'
$buyRow.units=1
$gaps=@(Get-ReplenishmentGaps $prev $observed @($buyRow))
Check ($gaps.Count -eq 2 -and $gaps[0].units -eq 3) 'partial receipt'
$buyRow.key='old'
Check (@(Get-ReplenishmentGaps $prev $observed @($buyRow))[0].units -eq 4) 'duplicate batch'
$todo=@{text='疑似漏记补货｜KW4320｜测试';status='未完成';note='[补货核对:12:2026-12-26]'}
Check ((Get-ReplenishmentReminder @($todo)) -match 'KW4320') 'reminder'
$todo.status='已完成'
Check (-not (Get-ReplenishmentReminder @($todo))) 'closed reminder'
# Exercise the production replay loop without invoking its sheet adapters.
. (Join-Path $root 'agent/shared_purchase_units.ps1')
$source=Get-Content -Raw -Encoding UTF8 (Join-Path $root 'agent/rebuild_cost_snapshots.ps1')
$start=$source.IndexOf('$poolKeys =')
$end=$source.IndexOf('# 补齐未进入移动平均事件流',$start)
$loop=[scriptblock]::Create($source.Substring($start,$end-$start))
$states=@{}
foreach($id in $script:bagIds){$states["sku:$id"]=@{qty=39;avg=0.71}}
$eligibleOrderSet=[Collections.Generic.HashSet[string]]::new()
$events=@([pscustomobject]@{date=$script:bagStart;kind='purchase';canonical="sku:$($script:bagIds[0])";payload=@{confirmed_empty_before=$true;note='KW2038 三规格共用小袋成本';units=144;amount=108}})
for ($i=0;$i -lt 3;$i++){
    $events += [pscustomobject]@{date=$script:bagStart.AddDays(1);kind='sale';canonical="sku:$($script:bagIds[$i])";payload=@{effective_quantity=@(5,1,24)[$i];previous_unit_cost=0.71;quantity=5;sales_amount=11}}
}
. $loop
Check ($states['sku:51194362168'].qty -eq 114 -and $states['sku:51194362167'].qty -eq 0 -and $states['sku:51194362169'].qty -eq 0) 'sales did not consume one stock pool'
Check ($events[2].payload.unit_cost -eq 0.71 -and $states['sku:51194362167'].avg -eq 0.75) 'history changed or shared cost lost'
[ordered]@{ok=$true;cases=$script:cases;external_writes=0}|ConvertTo-Json -Compress
