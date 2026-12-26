$ErrorActionPreference='Stop'
$agent = Join-Path (Split-Path $PSScriptRoot -Parent) 'agent'
# Parse entry points, load only pure cell helpers. Never execute their top-level code.
foreach ($file in 'run_scheduled_job.ps1','run_sync_and_notify.ps1','sync_daily_ledger.ps1','mini_retail_ledger.ps1') {
    $errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $agent $file),[ref]$null,[ref]$errors)
    if ($errors) { throw ($errors -join ' ') }
    if ($file -eq 'run_scheduled_job.ps1') {
        $invoke=$ast.Find({param($x) $x -is [Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq 'Invoke-Script'},$false)
        & {
            . ([scriptblock]::Create($invoke.Extent.Text))
            $syncScript='mock-sync.ps1'
            $powershellExe={ $args }
            foreach ($MiniRetail in $false,$true) {
                foreach ($target in $syncScript,'mock-weekly.ps1','mock-promotion.ps1') {
                    $sent=@(Invoke-Script $target @('-Mode','midday'))
                    $expected=[int]($MiniRetail -and $target -eq $syncScript)
                    if ($sent -notcontains 'midday' -or @($sent | Where-Object { $_ -eq '-MiniRetail' }).Count -ne $expected) {
                        throw 'scheduler flag routing failed'
                    }
                }
            }
        }
    }
    if ($file -eq 'run_sync_and_notify.ps1') {
        $gate=$ast.Find({param($x) $x -is [Management.Automation.Language.AssignmentStatementAst] -and $x.Left.Extent.Text -eq '$includeRetail'},$true)
        if (-not $gate -or $gate.Right.Find({param($x) $x -is [Management.Automation.Language.CommandAst]},$true)) { throw 'invalid gate' }
        $enabled=[scriptblock]::Create($gate.Right.Extent.Text)
        foreach ($mask in 0..31) {
            $MiniRetail=$mask -band 1
            $DryRun=$mask -band 2
            $SkipSync=$mask -band 4
            $SkipOrders=$mask -band 8
            $FullRebuild=$mask -band 16
            if ((& $enabled) -ne ($mask -eq 1)) { throw "opt-in gate failed: $mask" }
        }
    }
    if ($file -eq 'sync_daily_ledger.ps1') {
        foreach ($fn in $ast.FindAll({param($x) $x -is [Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -in @('Get-CellValue','Convert-ToNullableNumber','Convert-ToDate','Convert-ToExcelSerial','New-ValueCell','New-FormulaCell')},$false)) {
            . ([scriptblock]::Create($fn.Extent.Text))
        }
    }
}
. (Join-Path $agent 'mini_retail_ledger.ps1')
function Check($Ok,$Why) { if (-not $Ok) { throw $Why } }
function Reject([scriptblock]$Case,[string]$Pattern) {
    try { $null = & $Case } catch { if ($_.Exception.Message -match $Pattern) { return }; throw }
    throw "Expected rejection: $Pattern"
}
function Cell($v) { [pscustomobject]@{value=$v} }
function Row($cells) { return ,@($cells | ForEach-Object { Cell $_.value }) }
$key='p-321817540142916210556387690917531369314'
Check ((Get-MiniProductKey '123456') -ceq $key) 'data.mjs vector'
$schema=@{ProductId=@{Index=0};MovingAverageCost=@{Index=1};CostStatus=@{Index=2}}
$sku=@((Cell '123456'),(Cell 2.35),(Cell '已核对'),(Cell 'kw8888'))
$other=@((Cell '123457'),(Cell 99),(Cell '已核对'),(Cell 'kw1001'))
$costs=Get-MiniCostIndex @($sku,$other) $schema
$time=[DateTimeOffset]::Parse('2026-09-30T23:59:00+08:00').ToUnixTimeMilliseconds()
$line=[pscustomobject]@{id=$key;code='1001';name='样品';spec='小';unit='件';qty=2;price=550}
$o=[pscustomobject]@{id=('a'*32);confirmedAt=$time;paidFen=999;discountFen=101;refundedFen=0;refundAt=$null;pickupAt=$null;status='待自提';lines=@($line)}
$feed=[pscustomobject]@{version=1;asOf=($time+600000);orders=@($o)}
$empty=@{rows=@();row_indices=@()}
foreach ($disputed in '包装换算待核对','待人工核对','缺少成本','缺少参考成本','新SKU待核对','当前KW冲突待核对','零成本','') {
    $disputedSku=@((Cell '123456'),(Cell 12.34),(Cell $disputed))
    $disputedIndex=Get-MiniCostIndex (,$disputedSku) $schema
    Reject { New-MiniRetailPlan $feed $empty $disputedIndex } 'SKU'
}
$validSku=@((Cell '123456'),(Cell 12.34),(Cell '已核对'))
$validPlan=New-MiniRetailPlan $feed $empty (Get-MiniCostIndex (,$validSku) $schema)
Check ($validPlan.changes[0].cells[5].value -eq 24.68) 'verified 12.34 x 2'
$multiSchema=$schema.Clone()
$multiSchema.CurrentKw=@{Index=3}
$multiSchema.CurrentSpec=@{Index=4}
$multiSchema.UnitsPerPack=@{Index=5}
$multiSchema.BaselineUnitCost=@{Index=6}
$one=@((Cell '123456'),(Cell 2.35),(Cell '当前KW冲突待核对'),(Cell 'kw1001'),(Cell '小'),(Cell 1),(Cell 2.35))
$pack=@((Cell '123457'),(Cell 99),(Cell '当前KW冲突待核对'),(Cell 'kw1001'),(Cell '大'),(Cell 1),(Cell 99))
$unique=Get-MiniCostIndex @($pack,$one) $multiSchema
Check ((New-MiniRetailPlan $feed $empty $unique).changes[0].cells[5].value -eq 4.70) 'same KW different SKU'
Reject { New-MiniRetailPlan $feed $empty (Get-MiniCostIndex @($one,$one) $multiSchema) } 'SKU'
foreach ($change in @(@(3,'kw9999'),@(4,'大'),@(4,''),@(5,6),@(6,9),@(1,$null),@(2,'包装换算待核对'))) {
    $unsafe=$one.Clone()
    $unsafe[$change[0]]=Cell $change[1]
    Reject { New-MiniRetailPlan $feed $empty (Get-MiniCostIndex @($pack,$unsafe) $multiSchema) } 'SKU'
}
$plan=New-MiniRetailPlan $feed $empty $costs
& {
    Set-StrictMode -Version 2
    $blank=@(1..10 | ForEach-Object { [pscustomobject]@{} })
    $template=@{rows=(,$blank);row_indices=[int[]]@(2)}
    $blank[6]=[pscustomobject]@{formula='=1'}
    Check ((New-MiniRetailPlan $feed $template $costs).changes[0].number -eq 2) 'unused template in scheduled mode'
    $blank[9]=[pscustomobject]@{formula='=""'}
    Check ((New-MiniRetailPlan $feed $template $costs).changes[0].number -eq 3) 'preserve formula-only cell'
}
$c=$plan.changes[0].cells
Check ($plan.count -eq 1 -and $c[1].value -eq '小程序1号单' -and $c[2].value -eq "OFF-20260930-WX-$($o.id)" -and $c[3].value -eq 9.99 -and $c[5].value -eq 4.70 -and $c[8].value -eq '未到账') 'net/frozen/receipt'
$script:writes=0
function Set-SourceCellMatrix($sheet,$range,$matrix) {
    Check ($sheet -eq '线下订单' -and $range -eq 'A2:J2' -and $matrix.Count -eq 1 -and $matrix[0].Count -eq 10) 'unsafe write'
    $script:writes++
}
function Assert-FormulaRange($sheet,$range,$book) { Check ($sheet -eq '线下订单' -and $range -eq 'G2:G2' -and $book -eq 'fake') 'formula' }
function Get-SheetRows { return $source }
$sourceToken='fake'
$row=Row $c
$row[6].value=5.29
$source=@{rows=(,$row);row_indices=[int[]]@(2)}
Invoke-MiniRetailPlan $plan
Check ($script:writes -eq 0) 'dry run wrote'
Reject { Invoke-MiniRetailPlan $plan -Apply } '事务'
$script:financeTransaction=@{test=$true}
Invoke-MiniRetailPlan $plan -Apply
Check ($script:writes -eq 1) 'single row'
$row[0].value='2026-09-30'
$row[4].value='0.00'
$row[5].value='4.70'
Invoke-MiniRetailPlan $plan -Apply
$row[4].value=''
Reject { Invoke-MiniRetailPlan $plan -Apply } '回读不一致'
$row[4].value='0.01'
Reject { Invoke-MiniRetailPlan $plan -Apply } '回读不一致'
$row[4].value='0.00'
$row[6].value=99
Reject { Invoke-MiniRetailPlan $plan -Apply } '利润回读'
$row[6].value=5.29
$costs[$key].price=90
$again=New-MiniRetailPlan $feed $source $costs
Check ($again.count -eq 0 -and $again.affected_months.Count -eq 0) 'replay repriced'
$o.status='退款中'
$pending=New-MiniRetailPlan $feed $source @{}
Check ($pending.changes[0].cells[3].value -eq 9.99) 'pending deducted'
$pendingRow=Row $pending.changes[0].cells
$pendingRow[6].value=5.29
$unpickedPending=@{rows=(,$pendingRow);row_indices=@(2)}
$o.pickupAt=$time+10000
$pickedPendingPlan=New-MiniRetailPlan $feed $source @{}
$pickedPendingRow=Row $pickedPendingPlan.changes[0].cells
$pickedPendingRow[6].value=5.29
$pickedPending=@{rows=(,$pickedPendingRow);row_indices=@(2)}
$o.status='已提货'
Reject { New-MiniRetailPlan $feed $pickedPending @{} } '倒退'
Reject { New-MiniRetailPlan $feed $unpickedPending @{} } '倒退'
foreach ($state in '退款中','已退款') {
    $o.status=$state
    if ($state -eq '已退款') { $o.refundAt=$time+120000; $o.refundedFen=999 }
    $o.pickupAt=$time+10000
    Reject { New-MiniRetailPlan $feed $unpickedPending @{} } '提货证据'
    $stable=New-MiniRetailPlan $feed $pickedPending @{}
    if ($state -eq '已退款') { Check ($stable.changes[0].cells[5].value -eq 4.70) 'picked refund' }
    else { Check ($stable.count -eq 0) 'pending replay' }
    $o.pickupAt=$time+20000
    Reject { New-MiniRetailPlan $feed $pickedPending @{} } '提货证据'
    $o.pickupAt=$null
    Reject { New-MiniRetailPlan $feed $pickedPending @{} } '提货证据'
    $stable=New-MiniRetailPlan $feed $unpickedPending @{}
    if ($state -eq '已退款') { Check ($stable.changes[0].cells[5].value -eq 0) 'unpicked refund' }
    else { Check ($stable.count -eq 0) 'unpicked pending replay' }
}
$o.refundAt=$null
$o.refundedFen=0
$o.status='待自提'
Reject { New-MiniRetailPlan $feed @{rows=(,$pendingRow);row_indices=@(2)} @{} } '倒退'
$line.code='KW1001'
Reject { New-MiniRetailPlan $feed $source @{} } '商品身份'
$line.code='1001'
$o.lines=@($line,$line)
Reject { New-MiniRetailPlan $feed $source @{} } '商品身份'
$o.lines=@($line)
$o.status='已退款'
Reject { New-MiniRetailPlan $feed $source @{} } '时间'
$o.refundAt=$time+120000
$o.refundedFen=999
$refund=New-MiniRetailPlan $feed $source @{}
Check ($refund.changes[0].cells[3].value -eq 0 -and $refund.changes[0].cells[5].value -eq 0 -and $refund.affected_months[0] -eq '2026-09' -and $refund.affected_dates[0] -eq '2026-09-30') 'pre-pickup refund/month'
$o.pickupAt=$time+20000
$post=New-MiniRetailPlan $feed $source @{}
Check ($post.changes[0].cells[5].value -eq 4.70) 'pickup cost lost'
$o.refundedFen=998
Reject { New-MiniRetailPlan $feed $source @{} } '退款证据'
$o.refundedFen=999
Reject { New-MiniRetailPlan $feed $empty @{} } 'SKU'
Reject { New-MiniRetailPlan $feed $empty (Get-MiniCostIndex @($sku,$sku) $schema) } 'SKU'
$feed.orders=@($o,$o)
Reject { New-MiniRetailPlan $feed $source @{} } '重复'
$feed.orders=@()
Reject { New-MiniRetailPlan $feed $source @{} } '缺少历史'
$feed.orders=@($o)
$full=@{rows=((,@((Cell 1)))*1000);row_indices=(2..1001)}
Reject { New-MiniRetailPlan $feed $full $costs } '容量'
$income=@($c[1],$c[2],$c[0],$c[3],$c[5],$c[4],$c[6],$c[7],@{},@{},$c[9])
$actual=Row $income
Assert-MiniIncome (,$income) (,$actual)
$actual[2].value='2026-09-30'
$actual[4].value='4.70'
$actual[5].value='0.00'
Assert-MiniIncome (,$income) (,$actual)
$actual[2].value='2026-10-01'
Reject { Assert-MiniIncome (,$income) (,$actual) } '不一致'
$actual[2].value='2026-09-30'
Reject { Assert-MiniIncome (,$income) @($actual,$actual) } '重复'
Reject { Assert-MiniIncome (,$income) @() } '漏记'
$actual[3].value=0
Reject { Assert-MiniIncome (,$income) (,$actual) } '不一致'
'PASS: synthetic retail ledger, dry-run, refunds, replay, source and income audit'
