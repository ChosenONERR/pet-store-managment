$ErrorActionPreference = 'Stop'
$file = Join-Path (Split-Path $PSScriptRoot -Parent) 'agent/rebuild_cost_snapshots.ps1'
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($file,[ref]$null,[ref]$errors)
if ($errors.Count) { throw 'Cannot parse cost replay' }
$fn = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Test-ConfirmedEmptyStockBeforeReplenishment'},$true)
. ([scriptblock]::Create($fn.Extent.Text))
$branch = $ast.Find({
    param($n)
    $n -is [Management.Automation.Language.IfStatementAst] -and $n.Clauses[0].Item1.Extent.Text -ceq '$event.kind -eq ''purchase'''
},$true)
$code = $branch.Clauses[0].Item2.Extent.Text
$replay = [scriptblock]::Create($code.Substring(1,$code.Length-2))
$script:cases = 0
function Check([bool]$ok,[string]$why) { if (-not $ok) { throw $why }; $script:cases++ }
function Simulate([bool]$Confirmed,[double]$Qty,[double]$Avg,[double]$Units,[double]$Amount) {
    $state = [pscustomobject]@{qty=$Qty;avg=$Avg}
    $event = [pscustomobject]@{payload=[pscustomobject]@{confirmed_empty_before=$Confirmed;units=$Units;unit_cost=($Amount/$Units);amount=$Amount;before_qty=$null;before_avg=$null;after_qty=$null;after_avg=$null}}
    . $replay
    return $event.payload
}
$id = '1234567890'
$batch = 'EVT-ABCDEF0123456789ABCD'
$marker = "[cost_before_qty=0;sku_id=$id;batch_id=$batch]"
Check (Test-ConfirmedEmptyStockBeforeReplenishment "已按盘点核实。$marker；效期待补" $id $batch) 'Matching evidence rejected'
Check (-not (Test-ConfirmedEmptyStockBeforeReplenishment '没有正式盘点标记' $id $batch)) 'Free text changed past state'
foreach ($inputCase in @(
    @($marker,'9876543210',$batch),
    @($marker,$id,'EVT-11111111111111111111'),
    @("[cost_before_qty=1;sku_id=$id;batch_id=$batch]",$id,$batch),
    @("$marker$marker",$id,$batch)
)) {
    $rejected = $false
    try { $null = Test-ConfirmedEmptyStockBeforeReplenishment @inputCase } catch { $rejected = $true }
    Check $rejected 'Mismatched, unsupported or duplicate evidence was accepted'
}
$ordinary = Simulate $false 1 17.64 15 179.13
Check ($ordinary.before_qty -eq 1 -and $ordinary.after_qty -eq 16 -and [math]::Abs($ordinary.after_avg-12.298125) -lt 0.000001) 'Unmarked purchases changed'
$corrected = Simulate $true 1 17.64 15 179.13
Check ($corrected.before_qty -eq 0 -and $corrected.before_avg -eq 17.64 -and $corrected.after_qty -eq 15 -and [math]::Abs($corrected.after_avg-11.942) -lt 0.000001) 'Confirmed empty before batch did not reset old quantity'
$following = Simulate $false $corrected.after_qty $corrected.after_avg 1 12.50
Check ($following.before_qty -eq 15 -and $following.after_qty -eq 16 -and [math]::Abs($following.after_avg-11.976875) -lt 0.000001) 'Later purchase failed to use corrected starting stock'
[ordered]@{ok=$true;cases=$script:cases;external_writes=0} | ConvertTo-Json -Compress
