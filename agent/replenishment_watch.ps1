# Pure comparison: never infer purchase cost or change inventory from a stock delta.
function Get-ReplenishmentGaps($Previous,$Current,$Receipts) {
    $prior = @{}
    foreach ($item in @($Previous.stock)) { $prior[$item.id] = $item }
    $seen = @{}
    foreach ($key in @($Previous.batches)) { if ($key) { $seen[$key] = $true } }
    $credit = @{}
    foreach ($receipt in $Receipts) {
        if ($seen.ContainsKey($receipt.key) -or $receipt.day -le $Previous.day) { continue }
        $credit[$receipt.id] += $receipt.units
    }
    foreach ($item in $Current) {
        $old = $prior[$item.id]
        $delta = $item.qty - [double]$old.qty
        # An intervention stock restoration may increase sellable stock.
        $restored = [math]::Max(0.0,([double]$old.held - $item.held))
        $gap = $delta - $restored - [double]$credit[$item.id]
        if ($gap -le 0.0001) { continue }
        $why = if ($old) { "库存 $($old.qty) → $($item.qty)，未匹配增量 $gap" } else { "新品首次有库存 $($item.qty)，未匹配数量 $gap" }
        [pscustomobject]@{id=$item.id;code=$item.code;reason=$why;units=$gap}
    }
}

function Get-ReplenishmentReminder($Items) {
    $open = @($Items | Where-Object { $_.status -ne '已完成' -and $_.note -match '^\[补货核对:\d+:' })
    if ($open.Count) {
        $codes = @($open | ForEach-Object { ($_.text -split '｜')[1] } | Select-Object -Unique -First 8)
        return "疑似漏记补货 $($open.Count) 项：$($codes -join '、')。请查看「待办事项」，核对补货前实存、进货数量和总价；若为退货或盘点调整，请直接标完成。"
    }
}

function Invoke-ReplenishmentWatch([string]$Root,[string]$Day,[switch]$Observe,[string[]]$NewIds=@()) {
    . (Join-Path $Root 'agent/todo_store.ps1')
    . (Join-Path $Root 'agent/shared_purchase_units.ps1')
    $items = @(Get-PetstarTodos $Root)
    if (-not $Observe) { return Get-ReplenishmentReminder $items }
    $path = Join-Path $Root 'agent/state/replenishment_watch.json'
    $before = if (Test-Path -LiteralPath $path) { [IO.File]::ReadAllText($path) | ConvertFrom-Json }
    if ($before -and $Day -le $before.day) { return Get-ReplenishmentReminder $items }
    $unique = @{}
    $stock = @(foreach ($row in (Get-SheetRows '库存快照' 'A2:O2000')) {
        $id = Get-CellValue $row 13
        $code = Get-CellValue $row 1
        if (-not $id -and -not $code) { continue }
        if ((ConvertTo-TodoDay (Get-CellValue $row 0)) -ne $Day) { throw '库存日期不符' }
        if ($code -notmatch '^kw\d+$') { continue }
        $qty = Convert-ToNumber (Get-CellValue $row 3)
        if ($id -notmatch '^\d+$' -or $null -eq $qty -or $unique[$id]) { throw '库存身份、数量不完整或重复' }
        $unique[$id] = $true
        [pscustomobject]@{id=$id;code=$code.ToUpperInvariant();qty=$qty;held=[double](Convert-ToNumber (Get-CellValue $row 12))}
    })
    if (-not $stock.Count -or $stock.Count -ge 1999 -or ($before -and $stock.Count -lt $before.stock.Count * 0.8)) { throw '库存规模异常' }
    $batchKeys = @{}
    $receipts = @(foreach ($row in (Get-SheetRows '补货记录' 'A2:T1001')) {
        $date = Get-CellValue $row 0
        if (-not $date) { continue }
        $dayOfBuy = ConvertTo-TodoDay $date
        if ($dayOfBuy -gt $Day) { continue }
        $id = Get-CellValue $row 14
        $key = Get-CellValue $row 19
        $units = Convert-ToNumber (Get-CellValue $row 4)
        if (-not $key -or -not $id -or $units -le 0) { continue }
        if ($batchKeys[$key]) { throw '重复补货批次' }
        $batchKeys[$key] = $true
        [pscustomobject]@{id=$id;key=$key;day=$dayOfBuy;units=$units}
    })
    if (-not $receipts.Count -or $receipts.Count -ge 1000) { throw '补货记录读取异常' }
    # The three listings represent one physical stock. Do not sum duplicated inventory.
    $bags = @($stock | Where-Object { $_.id -in $script:bagIds } | Sort-Object qty -Descending)
    if ($bags.Count) {
        $stock = @($stock | Where-Object { $_.id -notin $script:bagIds }) + @(
            [pscustomobject]@{id=$script:bagIds[0];code='KW2038';qty=$bags[0].qty;held=$bags[0].held}
        )
    }
    $actions = @()
    if (-not $before -and $NewIds.Count) {
        $before = [pscustomobject]@{
            day=([datetime]$Day).AddDays(-1).ToString('yyyy-MM-dd')
            stock=@($stock | Where-Object { $_.id -notin $NewIds })
            batches=@()
        }
    }
    if ($before) {
        foreach ($gap in @(Get-ReplenishmentGaps $before $stock $receipts)) {
            $key = "[补货核对:$($gap.id):$Day]"
            if (@($items | Where-Object { ([string]$_.note).StartsWith($key) }).Count) { continue }
            $actions += [pscustomobject]@{ action='AddTodo';arguments=@{
                todo_date=$Day;todo_text="疑似漏记补货｜$($gap.code)｜$($gap.reason)。请核对补货前数量及采购金额。"
                note="$key 区间起点=$($before.day) 缺口=$($gap.units)；仅核实，非采购凭证"
            }}
        }
    }
    foreach ($item in $items) {
        if ($item.status -eq '已完成' -or $item.note -notmatch '^\[补货核对:(\d+):([\d-]+)\] 区间起点=([\d-]+) 缺口=([\d.]+)；') { continue }
        $id = $Matches[1]; $end = $Matches[2]; $start = $Matches[3]; $missing = [double]$Matches[4]
        # Only a matching late receipt for this exact observation window can clear a task.
        if (-not $before) { continue }
        $received = 0.0
        foreach ($receipt in $receipts) {
            if ($receipt.id -eq $id -and $receipt.day -gt $start -and $receipt.day -le $end -and $receipt.key -notin $before.batches) {
                $received += $receipt.units
            }
        }
        if ($received -ge $missing -and $missing -gt 0) {
            $actions += [pscustomobject]@{action='CompleteTodo';arguments=@{todo_ref=$item.todo_ref}}
        }
    }
    foreach ($action in $actions) {
        $event = "watch:$($action.action):$($action.arguments.note):$($action.arguments.todo_ref)"
        $result = Invoke-TodoActions $Root @($action) $event ([datetimeoffset]::Now.ToString('o'))
        if (-not $result.ok -or $result.needs_information) { throw '待办写入未确认' }
    }
    if ($actions.Count) { $items = @(Get-PetstarTodos $Root) }
    $state = @{ day=$Day;stock=$stock;batches=@($batchKeys.Keys) }
    $temp = "$path.$([guid]::NewGuid().ToString('N')).tmp"
    [IO.File]::WriteAllText($temp,($state | ConvertTo-Json -Depth 6 -Compress),[Text.UTF8Encoding]::new($false))
    if (Test-Path -LiteralPath $path) { [IO.File]::Replace($temp,$path,"$path.bak") } else { [IO.File]::Move($temp,$path) }
    Get-ReplenishmentReminder $items
}
