$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'agent/shared_purchase_units.ps1')
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $root 'agent/record_finance_event.ps1'),[ref]$null,[ref]$parseErrors)
if (@($parseErrors).Count) { throw 'Finance source failed to parse' }
# Load only real pure helpers; never execute the live entry point or a CLI.
$names = @('Get-CellValue','Convert-ToNumber','Convert-ToNullableNumber','Assert-Positive','Assert-NonNegative','New-ValueCell','New-UnitCostCell','Copy-CellRow','Set-OneRow','Set-WorkingRow','Convert-BatchDate','Get-BatchArgument','Get-SkuCodeCandidates','Resolve-UniqueSkuReference','Get-FirstEmptyRow','Get-StableEventKey','Convert-ToExcelSerial','Convert-ToDateValue','Add-ShelfLife','Resolve-ReplenishmentExpiry','Add-ReplenishmentExpiryNote','Get-ReplenishmentCostStatusTransition','New-ReplenishmentCostStatusWrite','Test-NullableNumberEqual','Invoke-BatchSkuMaintenance')
foreach ($name in $names) {
    $node = @($ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true))
    if ($node.Count -ne 1) { throw "Missing helper: $name" }
    Invoke-Expression $node[0].Extent.Text
}
$indices = [ordered]@{CurrentKw=0;TransitionCode=1;PlatformTitle=2;CustomTitle=3;InitialInventory=4;BaselineUnitCost=5;MovingAverageCost=6;CostBookQuantity=7;UnitsPerPack=8;PurchaseUnit=9;CostStatus=10;InitializationDate=11;LastCostUpdate=12;ConversionBasis=13;Note=14;EarliestExpiry=15;ProductId=16;PlatformStatus=17;CurrentSpec=18}
$skuSchema = [pscustomobject]@{}
foreach ($item in $indices.GetEnumerator()) { $skuSchema | Add-Member NoteProperty $item.Key ([pscustomobject]@{Index=$item.Value;Column=[string][char](65+$item.Value)}) }
function New-MockRow([string]$Code,[string]$Id,$Cost,[double]$Quantity) {
    $row = Copy-CellRow $null 26
    $row[0]=New-ValueCell $Code; $row[16]=New-ValueCell $Id
    $row[6]=New-UnitCostCell $Cost; $row[7]=New-UnitCostCell $Quantity; $row[8]=New-ValueCell 1
    $row[17]=New-ValueCell ([string]([char]0x552E)+[char]0x5356+[char]0x4E2D)
    return ,$row
}
function Reset-Mocks {
    $script:skuMock = [Collections.ArrayList]::new()
    $null=$script:skuMock.Add((New-MockRow 'kw4171' 'old-can' 7 1))
    $null=$script:skuMock.Add((New-MockRow 'kw4171' '51199990001' $null 3))
    $script:replenishmentMock=[Collections.ArrayList]::new()
    $script:writeCalls=0; $script:readCalls=0; $script:formulaChecks=0; $script:lastAtomicOperations=@()
}
function Get-SheetRows([string]$SheetName,[string]$Range) {
    $script:readCalls++
    if($Range -eq 'A2:Z3000'){$rows=$script:skuMock}else{$rows=$script:replenishmentMock}
    foreach($row in $rows){Write-Output -NoEnumerate $row}
}
function Convert-MockColumn([string]$Column) { $n=0;foreach($c in $Column.ToCharArray()){$n=$n*26+[int]$c-64};return $n-1 }
function Set-AtomicCellOperations([object[]]$Operations) {
    $script:writeCalls++
    $script:lastAtomicOperations = $Operations
    foreach($op in $Operations){
        $write=$op.input
        if($write.range -notmatch '^([A-Z]+)(\d+):([A-Z]+)(\d+)$'){throw 'Unexpected test range'}
        $column=Convert-MockColumn $Matches[1];$rowNumber=[int]$Matches[2]
        if($write.sheet_name -eq ([string]([char]0x0053)+'KU'+[char]0x6210+[char]0x672C+[char]0x4E3B+[char]0x8868)){$rows=$script:skuMock}else{$rows=$script:replenishmentMock}
        while($rows.Count -le $rowNumber-2){$null=$rows.Add((Copy-CellRow $null 26))}
        $target=$rows[$rowNumber-2]
        for($c=0;$c -lt @($write.cells[0]).Count;$c++){$target[$column+$c]=$write.cells[0][$c]}
    }
}
function Set-CellMatrix([string]$SheetName,[string]$Range,$Rows) {
    Set-AtomicCellOperations @(@{input=@{sheet_name=$SheetName;range=$Range;cells=$Rows}})
}
function Get-SingleSheetRow([string]$SheetName,[string]$Range) {
    if($Range -notmatch '^A(\d+):'){throw 'Unexpected readback range'}
    if($Range.EndsWith(':Z'+$Matches[1])){$rows=$script:skuMock}else{$rows=$script:replenishmentMock}
    return ,$rows[[int]$Matches[1]-2]
}
function Assert-FormulaRange { $script:formulaChecks++ }
function New-Op([string]$Action,[string]$Code,[double]$Quantity) {
    return [pscustomobject]@{action=$Action;arguments=[pscustomobject]@{goods_code=$Code;quantity=$Quantity;purchase_amount=21.35;date='2026-11-04';event_id="test-$Action-$Code"}}
}
function Assert-Rejected($Operations,[string]$Pattern) {
    $rejected=$false
    try{$null=Invoke-BatchSkuMaintenance $Operations}catch{$rejected=$_.Exception.Message -match $Pattern}
    if(-not $rejected -or $script:writeCalls){throw 'Invalid reference did not stop before writes'}
}
$Date=[datetime]'2026-11-04';$EventId='offline-test';$DryRun=$false
Reset-Mocks
Assert-Rejected @((New-Op 'Replenishment' 'kw4171' 3)) 'kw4171'
Reset-Mocks
Assert-Rejected @((New-Op 'Replenishment' 'sku_ref:3:wrong-product' 3)) '3'
Reset-Mocks
Assert-Rejected @((New-Op 'Replenishment' 'sku_ref:99:51199990001' 3)) '99'
Reset-Mocks
$op=New-Op 'Replenishment' 'sku_ref:3:51199990001' 3
$op.arguments|Add-Member NoteProperty transition_code 'csx123'
Assert-Rejected @($op) '.+'
Reset-Mocks
$old=ConvertTo-Json -InputObject $script:skuMock[0] -Depth 6 -Compress
$ops=@((New-Op 'SetCostBookQuantity' 'sku_ref:3:51199990001' 0),(New-Op 'Replenishment' 'sku_ref:3:51199990001' 3))
$DryRun=$true;$preview=Invoke-BatchSkuMaintenance $ops
if($script:writeCalls -ne 0 -or $preview.operations[1].after_quantity -ne 3 -or [math]::Abs($preview.operations[1].after_average_cost-21.35/3) -gt 0.000001){throw 'Preview quantity or cost incorrect'}
$DryRun=$false;$result=Invoke-BatchSkuMaintenance $ops
if($script:writeCalls -ne 1 -or $script:formulaChecks -ne 1){throw 'Expected one atomic write and formula check'}
if((ConvertTo-Json -InputObject $script:skuMock[0] -Depth 6 -Compress) -ne $old){throw 'Old can profile changed'}
if((Get-CellValue $script:skuMock[1] 7) -ne '3' -or $result.operations[1].goods_code -ne 'kw4171'){throw 'Wrong SKU quantity or display code'}
if($script:replenishmentMock.Count -ne 1 -or (Get-CellValue $script:replenishmentMock[0] 14) -ne '51199990001'){throw 'Wrong product in replenishment record'}
Reset-Mocks
$unknown=Invoke-BatchSkuMaintenance @((New-Op 'Replenishment' 'sku_ref:3:51199990001' 3))
if($null -ne $unknown.operations[0].after_average_cost -or $unknown.operations[0].after_quantity -ne 6){throw 'Unknown old cost was invented'}
Reset-Mocks
$priorExpiry = Convert-ToExcelSerial ([datetime]'2027-02-01')
$script:skuMock[1][15] = New-ValueCell $priorExpiry
$dated = New-Op 'Replenishment' 'sku_ref:3:51199990001' 3
$dated.arguments | Add-Member NoteProperty expiry_date '2027-05-01'
$DryRun = $true
$expiryPreview = Invoke-BatchSkuMaintenance @($dated)
if ($expiryPreview.operations[0].expiry_date -ne '2027-05-01' -or $script:writeCalls) { throw 'Direct expiry not previewed safely' }
$DryRun = $false
$null = Invoke-BatchSkuMaintenance @($dated)
if ((Get-CellValue $script:replenishmentMock[0] 18) -ne (Convert-ToExcelSerial ([datetime]'2027-05-01')) -or (Get-CellValue $script:skuMock[1] 15) -ne $priorExpiry) { throw 'New lot expiry missing or old SKU expiry overwritten' }
Reset-Mocks
$script:skuMock[1][15] = New-ValueCell $priorExpiry
$undated = New-Op 'Replenishment' 'sku_ref:3:51199990001' 3
$undated.arguments | Add-Member NoteProperty no_expiry $true
$null = Invoke-BatchSkuMaintenance @($undated)
if ((Get-CellValue $script:replenishmentMock[0] 18) -or (Get-CellValue $script:skuMock[1] 15) -ne $priorExpiry) { throw 'Explicit no expiry was not left blank or cleared old SKU expiry' }
$explicitNoneNote = -join [char[]]@(0x672C,0x6279,0x65E0,0x5230,0x671F,0x65E5)
if ((Get-CellValue $script:replenishmentMock[0] 13) -ne $explicitNoneNote) { throw 'Confirmed no date not persisted' }
Reset-Mocks
$script:skuMock[1][15] = New-ValueCell $priorExpiry
$deferred = New-Op 'Replenishment' 'sku_ref:3:51199990001' 3
$deferred.arguments | Add-Member NoteProperty expiry_pending $true
$null = Invoke-BatchSkuMaintenance @($deferred)
$deferredNote = -join [char[]]@(0x672C,0x6279,0x6548,0x671F,0x5F85,0x8865)
if ((Get-CellValue $script:replenishmentMock[0] 18) -or (Get-CellValue $script:replenishmentMock[0] 13) -ne $deferredNote -or
    (Get-CellValue $script:skuMock[1] 15) -ne $priorExpiry) { throw 'Deferred expiry not stored distinctly or removed prior SKU expiry' }
Reset-Mocks
$deferred.arguments | Add-Member NoteProperty no_expiry $true
Assert-Rejected @($deferred) (-join [char[]]@(0x4E0D,0x80FD,0x540C,0x65F6))
Reset-Mocks
$dated.arguments | Add-Member NoteProperty no_expiry $true
Assert-Rejected @($dated) '.+'
$leap = Resolve-ReplenishmentExpiry $null ([datetime]'2026-08-31') 6 ([string][char]0x6708) $false
if ($leap.ToString('yyyy-MM-dd') -ne '2027-02-28') { throw 'Shelf life date did not respect calendar months' }

$missingCost = '缺少成本'
$wholePack = '默认整件'
$verifiedPack = '采购单位与美团销售单位一致'
function Reset-CostMocks($Before=0, $Ratio=1, $Basis=$verifiedPack, $Status=$missingCost) {
    Reset-Mocks
    $script:skuMock[1][7] = New-UnitCostCell $Before
    $script:skuMock[1][8] = New-UnitCostCell $Ratio
    $script:skuMock[1][10] = New-ValueCell $Status
    $script:skuMock[1][13] = New-ValueCell $Basis
}
Reset-CostMocks
$purchase = New-Op 'Replenishment' 'sku_ref:3:51199990001' 6
$purchase.arguments.purchase_amount = 38
$DryRun = $true
$preview = Invoke-BatchSkuMaintenance @($purchase)
if ($script:writeCalls -or (Get-CellValue $script:skuMock[1] 10) -ne $missingCost -or
    $preview.operations[0].cost_status_transition -ne $wholePack) { throw 'Cost preview must show the transition without writing it' }
$DryRun = $false
$null = Invoke-BatchSkuMaintenance @($purchase)
if ((Get-CellValue $script:skuMock[1] 10) -ne $wholePack) { throw 'Verified first purchase left the stale missing-cost status' }
if ((Get-CellValue $script:skuMock[1] 5) -or [math]::Abs((Get-CellValue $script:skuMock[1] 6)-38/6) -gt 0.000001 -or
    $script:writeCalls -ne 1 -or $script:formulaChecks -ne 1) { throw 'The cost transition must not overwrite baseline or leave the purchase transaction' }

$guardCases = @(
    @{case='auto-created ratio';before=0;ratio=1;basis='美团库存同步自动建档；成本与包装换算待核对';status=$missingCost;amount=38},
    @{case='unknown opening quantity';before=$null;ratio=1;basis=$verifiedPack;status=$missingCost;amount=38},
    @{case='old stock without cost';before=3;ratio=1;basis=$verifiedPack;status=$missingCost;amount=38},
    @{case='manual review';before=0;ratio=1;basis=$verifiedPack;status='待人工核对';amount=38},
    @{case='blank conversion';before=0;ratio=$null;basis=$verifiedPack;status=$missingCost;amount=38},
    @{case='conflicting split ratio';before=0;ratio=4;basis='采购为箱；本地含100g×6袋，美团按单个销售';status=$missingCost;amount=38},
    @{case='zero cost';before=0;ratio=1;basis=$verifiedPack;status=$missingCost;amount=0}
)
foreach ($guard in $guardCases) {
    Reset-CostMocks $guard.before $guard.ratio $guard.basis $guard.status
    $purchase.arguments.purchase_amount = $guard.amount
    $guarded = Invoke-BatchSkuMaintenance @($purchase)
    if ((Get-CellValue $script:skuMock[1] 10) -cne $guard.status -or $guarded.operations[0].cost_status_transition) {
        throw "Unsafe promotion: $($guard.case)"
    }
}
$purchase.arguments.purchase_amount = 38
Reset-CostMocks 0 6 '采购为箱；本地含100g×6袋，美团按单个销售'
$null = Invoke-BatchSkuMaintenance @($purchase)
if ((Get-CellValue $script:skuMock[1] 10) -cne '已自动换算' -or (Get-CellValue $script:skuMock[1] 7) -ne '36') {
    throw 'Valid split-pack evidence did not activate the correct ratio'
}

# Run the real single-purchase switch branch against the same in-memory sheets.
$actionSwitch = $ast.Find({param($n) $n -is [Management.Automation.Language.SwitchStatementAst] -and $n.Condition.Extent.Text -eq '$Action'},$true)
$singleClause = @($actionSwitch.Clauses | Where-Object { $_.Item1.Value -eq 'Replenishment' })
if ($singleClause.Count -ne 1) { throw 'Single-purchase branch not found' }
$singlePurchase = [scriptblock]::Create(($singleClause[0].Item2.Statements.Extent.Text -join [Environment]::NewLine))
Reset-CostMocks
$script:skuMock[1][0] = New-ValueCell 'kw1054'
$null = $script:replenishmentMock.Add((Copy-CellRow $null 26))
$GoodsCode = 'kw1054'; $Quantity = 6; $PurchaseAmount = 38
. $singlePurchase
if ($writeResult.cost_status_transition -ne $wholePack -or (Get-CellValue $script:skuMock[1] 10) -ne $wholePack -or
    @($script:lastAtomicOperations | Where-Object { $_.input.range -in @('G3:H3','K3:K3') }).Count -ne 2) {
    throw 'Single purchase did not write cost and status in the same batch'
}
# Existing receipts must not be used as a new status-transition trigger.
$script:skuMock[1][10] = New-ValueCell $missingCost
. $singlePurchase
if (-not $writeResult.remote_replay -or $writeResult.cost_status_transition -or
    $script:replenishmentMock.Count -ne 1 -or (Get-CellValue $script:skuMock[1] 10) -ne $missingCost) {
    throw 'Existing receipt was treated as new cost evidence'
}
Reset-Mocks
Assert-Rejected @((New-Op 'Replenishment' 'kw987654' 1)) 'kw987654'
$script:skuMock.Clear()
foreach ($id in $script:bagIds) { $null=$script:skuMock.Add((New-MockRow 'kw2038' $id 0.71 39)) }
$reset=New-Op 'SetCostBookQuantity' 'kw2038' 0
$bags=New-Op 'Replenishment' 'kw2038' 144
$reset.arguments.date=$bags.arguments.date='2026-12-20'
$bags.arguments.purchase_amount=108
$bags.arguments | Add-Member NoteProperty expiry_pending $true
$result=Invoke-BatchSkuMaintenance @($reset,$bags)
if($script:replenishmentMock.Count -ne 1 -or $result.operations[1].payment_amount -ne 108 -or
   (Get-CellValue $script:replenishmentMock[0] 13) -notmatch 'cost_before_qty=0;sku_id=51194362168') { throw 'double counted or missing opening marker' }
foreach ($row in $script:skuMock) { if ([double](Get-CellValue $row 6) -ne 0.75) {throw 'shared unit cost mismatch'} }
if (($script:skuMock | ForEach-Object { [double](Get-CellValue $_ 7) } | Measure-Object -Sum).Sum -ne 144) { throw 'shared stock duplicated' }
[pscustomobject]@{ok=$true;cases=(24+$guardCases.Count);external_writes=0}|ConvertTo-Json -Compress
