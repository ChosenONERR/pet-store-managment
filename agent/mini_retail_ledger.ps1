# Loaded only by the opt-in daily ledger path. No I/O when dot-sourced.
function Read-MiniRetailFeed {
    $root = 'C:/Users/55496/.codex/worktrees/xingban-shelf/pet-store-managment'
    Push-Location -LiteralPath $root -ErrorAction Stop
    try {
        $raw = & node 'storefront/v2/checkout_retail_feed.mjs' --ledger 2>$null | Out-String
        if ($LASTEXITCODE -ne 0 -or $raw.Trim() -notmatch '^\{') { throw 'feed' }
        return ($raw | ConvertFrom-Json -ErrorAction Stop)
    } catch { throw '小程序零售快照读取失败，停止入账' }
    finally { Pop-Location }
}

function Get-MiniDigest([string]$Text) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))).Replace('-','') }
    finally { $sha.Dispose() }
}

# storefront/v2/data.mjs productKey(sku): unsigned first 128 bits, padded decimal.
function Get-MiniProductKey([string]$Sku) {
    $hex = (Get-MiniDigest "petstar:v2:$Sku").Substring(0,32)
    return 'p-' + [Numerics.BigInteger]::Parse("0$hex",[Globalization.NumberStyles]::HexNumber).ToString('D39')
}

function Assert-MiniFields($Object,[string]$Names) {
    $keys = $Names.Split(' ')
    if ($null -eq $Object -or @($Object.PSObject.Properties).Count -ne $keys.Count) { throw '小程序快照字段异常' }
    foreach ($key in $keys) {
        if ($null -eq $Object.PSObject.Properties[$key]) { throw '小程序快照缺少字段' }
    }
}

function Assert-MiniInteger($Value,[long]$Minimum=0,[long]$Maximum=2147483647) {
    if (($Value -isnot [int] -and $Value -isnot [long]) -or $Value -lt $Minimum -or $Value -gt $Maximum) { throw '小程序金额、数量或时间无效' }
}

function Get-MiniCostIndex($Rows,$Schema) {
    $costs = @{}
    foreach ($row in $Rows) {
        $sku = Get-CellValue $row $Schema.ProductId.Index
        if ($sku -notmatch '^[0-9]{6,24}$') { continue }
        $key = Get-MiniProductKey $sku
        $cost = Convert-ToNullableNumber (Get-CellValue $row $Schema.MovingAverageCost.Index)
        # record_finance_event.ps1 OfflineSale: a numeric average cannot resolve a disputed cost.
        $status = ([string](Get-CellValue $row $Schema.CostStatus.Index)).Trim()
        $disputed = $status -in @('待人工核对','包装换算待核对','缺少成本','缺少参考成本') -or
            -not $status -or $status -match '待(人工)?(核对|确认)|冲突|缺少|争议|异常'
        # sync_sku_master_by_identity.ps1 flags every SKU sharing a KW.
        # Like rebuild_cost_snapshots.ps1, use only that SKU's own cost, never a KW lookup.
        $matchSpec = $null
        $matchCode = $null
        if ($status -in @('当前KW冲突待核对','当前KW冲突待核对（成本已确认）') -and
            $Schema.CurrentSpec -and $Schema.CurrentKw -and $Schema.UnitsPerPack -and $Schema.BaselineUnitCost) {
            $spec = Get-CellValue $row $Schema.CurrentSpec.Index
            $kw = Get-CellValue $row $Schema.CurrentKw.Index
            $units = Convert-ToNullableNumber (Get-CellValue $row $Schema.UnitsPerPack.Index)
            $baseline = Convert-ToNullableNumber (Get-CellValue $row $Schema.BaselineUnitCost.Index)
            if ($cost -gt 0 -and $baseline -eq $cost -and $units -eq 1 -and
                -not [string]::IsNullOrWhiteSpace($spec) -and $kw -match '^kw([0-9]{1,18})\z') {
                $matchCode = $Matches[1]
                $matchSpec = $spec
                $disputed = $false
            }
        }
        if ($costs.ContainsKey($key) -or $disputed -or $null -eq $cost -or $cost -lt 0 -or
            [double]::IsNaN($cost) -or [double]::IsInfinity($cost) -or
            (($cost -eq 0) -ne ($status -eq '零成本'))) {
            $cost = $null
        }
        $costs[$key] = if ($null -ne $cost) { @{price=$cost; requiredSpec=$matchSpec; requiredCode=$matchCode} }
    }
    return $costs
}

function New-MiniRetailPlan($Feed,$Source,$Costs) {
    Assert-MiniFields $Feed 'version asOf orders'
    Assert-MiniInteger $Feed.version 1 1
    Assert-MiniInteger $Feed.asOf 1 ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+300000)
    if ($Feed.orders -isnot [array]) { throw '小程序订单集合不完整' }
    $existing = @{}
    $used = @{}
    $sequence = @{}
    $changes = [Collections.Generic.List[object]]::new()
    if ($Source.rows.Count -and $Source.row_indices.Count -ne $Source.rows.Count) { throw '线下订单缺少物理行号' }
    for ($i=0; $i -lt $Source.rows.Count; $i++) {
        $row = $Source.rows[$i]
        $n = [int]$Source.row_indices[$i]
        if ($n -lt 2 -or $n -gt 1001 -or $used.ContainsKey($n)) { throw '线下订单行号冲突' }
        # A blank template may already contain the profit formula in G.
        $occupied = $false
        foreach ($j in 0,1,2,3,4,5,7,8,9) {
            $cell = $row[$j]
            if ((Get-CellValue $row $j) -or ($null -ne $cell -and $cell.PSObject.Properties['formula'] -and $cell.formula)) {
                $occupied = $true; break
            }
        }
        if (-not $occupied) { continue }
        $used[$n] = $true
        $no = Get-CellValue $row 2
        $label = Get-CellValue $row 1
        if ($no -notmatch '^OFF-.*-WX-' -and $label -notlike '小程序*') { continue }
        if ($no -cnotmatch '^OFF-([0-9]{8})-WX-([a-f0-9]{32})$') { throw '小程序编号异常' }
        $dateKey = $Matches[1]
        $id = $Matches[2]
        if ($existing.ContainsKey($id) -or $label -notmatch '^小程序([1-9][0-9]{0,3})号单$') { throw '小程序订单重复或单号异常' }
        $sequence[$dateKey] = [Math]::Max([int]$sequence[$dateKey],[int]$Matches[1])
        $existing[$id] = @{row=$row; number=$n}
    }
    $seen = @{}
    $next = 2
    foreach ($order in $Feed.orders) {
        Assert-MiniFields $order 'id confirmedAt paidFen discountFen refundedFen refundAt pickupAt status lines'
        if ($order.id -isnot [string] -or $order.id -notmatch '^[0-9a-f]{32}\z' -or $seen.ContainsKey($order.id)) { throw '小程序交易编号无效或重复' }
        if ($order.status -isnot [string]) { throw '小程序状态无效' }
        $id = $order.id.ToLowerInvariant()
        $seen[$id] = $true
        Assert-MiniInteger $order.confirmedAt 1 $Feed.asOf
        Assert-MiniInteger $order.paidFen 1
        Assert-MiniInteger $order.discountFen
        Assert-MiniInteger $order.refundedFen
        $picked = $null -ne $order.pickupAt
        $refunded = $order.status -eq '已退款'
        if ($picked) { Assert-MiniInteger $order.pickupAt $order.confirmedAt $Feed.asOf }
        if ($refunded) {
            Assert-MiniInteger $order.refundAt $order.confirmedAt $Feed.asOf
            if ($order.refundedFen -ne $order.paidFen -or ($picked -and $order.pickupAt -gt $order.refundAt)) { throw '小程序退款证据冲突' }
        } elseif ($order.refundedFen -ne 0 -or $null -ne $order.refundAt -or
            $order.status -notin @('待自提','已提货','退款中') -or ($order.status -eq '待自提' -and $picked) -or
            ($order.status -eq '已提货' -and -not $picked)) { throw '小程序支付或提货状态冲突' }
        $day = [DateTimeOffset]::FromUnixTimeMilliseconds($order.confirmedAt).UtcDateTime.AddHours(8).Date
        if ($day -lt [datetime]'2026-08-24') { throw '小程序交易不在简账期间' }
        $dateKey = $day.ToString('yyyyMMdd')
        $no = "OFF-$dateKey-WX-$id"
        $old = $existing[$id]
        if ($order.lines -isnot [array] -or -not $order.lines.Count -or $order.lines.Count -gt 100) { throw '小程序商品明细异常' }
        $lineKeys = @{}
        $gross = 0L
        $total = [decimal]0
        $parts = @()
        $items = @()
        foreach ($line in $order.lines) {
            Assert-MiniFields $line 'id code name spec unit qty price'
            if ($line.id -isnot [string] -or $line.id -cnotmatch '^p-[0-9]{39}\z' -or
                $lineKeys.ContainsKey($line.id) -or $line.code -isnot [string] -or $line.code -notmatch '^[0-9]{1,18}\z') { throw '小程序商品身份异常' }
            $lineKeys[$line.id] = $true
            Assert-MiniInteger $line.qty 1 9999
            Assert-MiniInteger $line.price 1
            $gross += [long]$line.price * $line.qty
            $parts += "kw$($line.code)×$($line.qty)"
            $items += "$($line.id):$($line.code):$($line.qty):$($line.price)"
            if (-not $old) {
                $entry = $Costs[$line.id]
                if ($null -eq $entry -or ($entry.requiredSpec -and
                    ($line.spec -isnot [string] -or $entry.requiredSpec -cne $line.spec -or $entry.requiredCode -cne $line.code))) {
                    throw "小程序商品 KW$($line.code) 的 SKU 未唯一匹配或成本未确认"
                }
                $total += [decimal]$entry.price * $line.qty
            }
        }
        if ($gross -ne ([long]$order.paidFen + $order.discountFen)) { throw '小程序商品合计与实付优惠不符' }
        $sold = $parts -join '、'
        $proof = Get-MiniDigest "$no|$($order.confirmedAt)|$($order.paidFen)|$($order.discountFen)|$($items -join ',')"
        $frozen = [long][math]::Round(($total * 100),0,[MidpointRounding]::AwayFromZero)
        if ($old) {
            $n = $old.number
            $row = $old.row
            $label = Get-CellValue $row 1
            $note = Get-CellValue $row 9
            if ($note -cnotmatch "^小程序 v1 $proof 成本分:([0-9]+) (待自提|已提货|退款中|已退款) 提货:([0-9]*) 退款:([0-9]*)\z") { throw '小程序冻结快照不一致' }
            $frozen = [long]$Matches[1]
            $priorStatus = $Matches[2]
            $wasRefund = $priorStatus -eq '已退款'
            $priorPickup = $Matches[3]
            $priorRefund = $Matches[4]
            if ($priorStatus -eq '退款中' -and $order.status -notin @('退款中','已退款')) { throw '小程序退款状态倒退' }
            # Once a refund starts, absence of pickup is also frozen evidence.
            if (($priorPickup -or $priorStatus -in @('退款中','已退款')) -and $priorPickup -cne [string]$order.pickupAt) {
                throw '小程序提货证据变化，停止入账'
            }
            if ($wasRefund -and (-not $refunded -or $priorRefund -ne [string]$order.refundAt)) { throw '小程序退款证据倒退' }
            $priorIncome = if ($wasRefund) { 0 } else { $order.paidFen/100.0 }
            $priorCost = if ($wasRefund -and -not $priorPickup) { 0 } else { $frozen/100.0 }
            $priorProfit = Convert-ToNullableNumber (Get-CellValue $row 6)
            if ($null -eq $priorProfit -or [math]::Abs($priorProfit-($priorIncome-$priorCost)) -gt 0.001 -or
                (Convert-ToDate (Get-CellValue $row 0)) -ne $day -or (Get-CellValue $row 2) -cne $no -or
                (Convert-ToNullableNumber (Get-CellValue $row 3)) -ne $priorIncome -or
                (Convert-ToNullableNumber (Get-CellValue $row 4)) -ne 0 -or
                (Convert-ToNullableNumber (Get-CellValue $row 5)) -ne $priorCost -or
                (Get-CellValue $row 7) -cne $sold -or (Get-CellValue $row 8) -ne '未到账') { throw '小程序线下订单与冻结快照冲突' }
        } else {
            while ($used.ContainsKey($next)) { $next++ }
            if ($next -gt 1001) { throw '线下订单超过1000行容量' }
            $n = $next++
            $sequence[$dateKey] = 1 + [int]$sequence[$dateKey]
            $label = "小程序$($sequence[$dateKey])号单"
        }
        $newNote = "小程序 v1 $proof 成本分:$frozen $($order.status) 提货:$($order.pickupAt) 退款:$($order.refundAt)"
        if ($old -and $note -ceq $newNote) { continue }
        $income = ($order.paidFen-$order.refundedFen)/100.0
        $cost = if ($refunded -and -not $picked) { 0 } else { $frozen/100.0 }
        $cells = @(
            (New-ValueCell (Convert-ToExcelSerial $day)),(New-ValueCell $label),(New-ValueCell $no),
            (New-ValueCell $income),(New-ValueCell 0),(New-ValueCell $cost),
            (New-FormulaCell ('=IF(C{0}="","",IF(F{0}="","",IFERROR(D{0},0)-F{0}-IFERROR(E{0},0)))' -f $n)),
            (New-ValueCell $sold),(New-ValueCell '未到账'),(New-ValueCell $newNote)
        )
        $changes.Add([pscustomobject]@{number=$n; cells=$cells; date=$day.ToString('yyyy-MM-dd'); month=$day.ToString('yyyy-MM')})
    }
    if ($existing.Count -and @($existing.Keys | Where-Object { -not $seen.ContainsKey($_) }).Count) { throw '小程序全量快照缺少历史交易' }
    return [pscustomobject]@{changes=$changes.ToArray(); count=$changes.Count; affected_dates=@($changes | ForEach-Object date | Sort-Object -Unique); affected_months=@($changes | ForEach-Object month | Sort-Object -Unique)}
}

function Test-MiniReadback($Expected, $Actual, [int]$Column, [int]$DateColumn) {
    # Sheets may return formatted text instead of the serial or number written.
    if ($Column -eq $DateColumn) {
        $day = Convert-ToDate $Actual
        return ($null -ne $day -and $day -eq (Convert-ToDate $Expected))
    }
    if ($Column -in 3,4,5) {
        if ([string]$Actual -notmatch '^(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?$') { return $false }
        $number = Convert-ToNullableNumber $Actual
        return ($null -ne $number -and $number -eq $Expected)
    }
    return ([string]$Expected -ceq [string]$Actual)
}

function Invoke-MiniRetailPlan($Plan,[switch]$Apply) {
    if (-not $Apply -or -not $Plan.count) { return }
    if ($null -eq $script:financeTransaction -or $script:financeTransactionClosed) { throw '缺少小程序入账事务' }
    foreach ($change in $Plan.changes) {
        $n = $change.number
        Set-SourceCellMatrix '线下订单' "A${n}:J${n}" (,$change.cells)
        Assert-FormulaRange '线下订单' "G${n}:G${n}" $sourceToken
    }
    $check = Get-SheetRows $sourceToken '线下订单' 'A2:J1001'
    foreach ($change in $Plan.changes) {
        $index = [array]::IndexOf($check.row_indices,[int]$change.number)
        if ($index -lt 0) { throw '小程序源行回读缺失' }
        $row = $check.rows[$index]
        foreach ($j in 0,1,2,3,4,5,7,8,9) {
            if (-not (Test-MiniReadback $change.cells[$j].value (Get-CellValue $row $j) $j 0)) { throw "小程序源行回读不一致 列$($j+1)" }
        }
        $profit = Convert-ToNullableNumber (Get-CellValue $row 6)
        if ($null -eq $profit -or [math]::Abs($profit - ($change.cells[3].value - $change.cells[5].value)) -gt 0.001) { throw '小程序利润回读不一致' }
    }
}

function Assert-MiniIncome($Expected,$Actual) {
    $byId = @{}
    foreach ($row in $Expected) {
        $no = $row[1].value
        if ($no -notlike 'OFF-*-WX-*') { continue }
        if ($byId.ContainsKey($no)) { throw '小程序收入重复' }
        $byId[$no] = $row
    }
    foreach ($row in $Actual) {
        $no = Get-CellValue $row 1
        if ($no -notlike 'OFF-*-WX-*') { continue }
        if (-not $byId.ContainsKey($no)) { throw '小程序收入重复或来源缺失' }
        foreach ($j in 0,2,3,4,5,7,10) {
            if (-not (Test-MiniReadback $byId[$no][$j].value (Get-CellValue $row $j) $j 2)) { throw "小程序收入回读不一致 列$($j+1)" }
        }
        $byId.Remove($no)
    }
    if ($byId.Count) { throw '小程序收入漏记' }
}
