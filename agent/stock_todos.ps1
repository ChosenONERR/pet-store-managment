# Pure planning over the existing 10-column offline sheet and todo snapshots.
function Get-StockTodoPlan($Orders,$Master,$Todos,[string]$Start,[string]$Day) {
    $codes=@{}
    foreach ($row in $Master) {
        $kw=(Get-TodoCell $row 0).ToUpperInvariant()
        if ($kw -match '^KW[0-9]+$') { $codes[$kw]=1+[int]$codes[$kw] }
    }
    if (!$codes.Count) { throw 'SKU 主表不可用' }
    $seen=@{}
    foreach ($item in $Todos) {
        if ($item.note -notmatch '^\[库存核对:(售出|复核|退货)\] ') { continue }
        $kind=$Matches[1]
        foreach ($src in [regex]::Matches($item.note,'@([a-f0-9]{24})=([a-f0-9]{16})')) {
            $seen['来源'+$src.Groups[1].Value]=$src.Groups[2].Value
        }
        foreach ($m in [regex]::Matches($item.note,'\b([a-f0-9]{24}):([a-f0-9]{16})\b')) {
            $seen[$kind+$m.Groups[1].Value]=$m.Groups[2].Value
        }
    }
    $ids=@{}
    $groups=[ordered]@{}
    foreach ($row in $Orders) {
        $no=Get-TodoCell $row 2
        $saleDay=ConvertTo-TodoDay (Get-TodoCell $row 0)
        $sold=Get-TodoCell $row 7
        if (!$saleDay -and !$no -and !$sold) { continue }
        if (!$saleDay -or !$no -or $ids[$no]) { throw '线下订单日期或编号异常' }
        $ids[$no]=$true
        $note=Get-TodoCell $row 9
        $mini=$no -match '^OFF-\d{8}-WX-[a-f0-9]{32}$'
        $date=$saleDay
        $returned=$false
        if ($mini) {
            if ($note -notmatch '^小程序 v1 [a-f0-9]{64} 成本分:\d+ (待自提|已提货|退款中|已退款) 提货:(\d*) 退款:(\d*)$') { throw '小程序状态不完整' }
            $status=$Matches[1]; $pickup=$Matches[2]; $refund=$Matches[3]
            if (($status -eq '已提货' -and !$pickup) -or ($status -eq '待自提' -and $pickup) -or
                (($status -eq '已退款') -ne [bool]$refund)) { throw '小程序提货或退款证据冲突' }
            if (!$pickup) { continue }
            $date=[DateTimeOffset]::FromUnixTimeMilliseconds([long]$pickup).UtcDateTime.AddHours(8).ToString('yyyy-MM-dd')
            if ($date -lt $saleDay) { throw '提货日期早于付款' }
            $returned=$status -in '退款中','已退款'
        } elseif ($note -match '^小程序 v1 ' -or $no -match '-WX-') { throw '小程序身份不一致' }
        if ($date -lt $Start -or $date -gt $Day) { continue }
        if (!$mini -and $no -notmatch '^OFF-\d{8}-([a-f0-9]{8}|\d{6})$') { throw '线下单编号需核对' }
        $cancelled=!$mini -and $note -match '取消|退货|退款|已扣库存|已扣减'
        $ref=(Get-TodoHash $no).Substring(0,24)
        $fingerprint=(Get-TodoHash "$date/$sold").Substring(0,16)
        $changed=$seen["来源$ref"] -and $seen["来源$ref"] -ne $fingerprint
        $units=@{}
        foreach ($part in $sold.Split('、')) {
            if ($part -notmatch '^(KW[0-9]{4})×([1-9][0-9]{0,4})$') { throw '售出明细不能唯一拆分，请核对库存' }
            $kw=$Matches[1].ToUpperInvariant()
            $units[$kw]=[int]$units[$kw]+[int]$Matches[2]
        }
        foreach ($kw in $units.Keys) {
            $kind=if ($returned) {'退货'} elseif ($changed -or $cancelled -or $codes[$kw] -ne 1) {'复核'} else {'售出'}
            $key=(Get-TodoHash "$no/$kw").Substring(0,24)
            $mark=(Get-TodoHash "$date/$kw/$($units[$kw])").Substring(0,16)
            $prior=$seen["售出$key"]
            if ($kind -eq '售出' -and $prior -and $prior -ne $mark) { $kind='复核' }
            if ($seen[$kind+$key] -eq $mark -or ($kind -eq '售出' -and $seen["复核$key"])) { continue }
            $group="$date/$kw/$kind"
            if (!$groups.Contains($group)) {
                $groups[$group]=@{date=$date;kw=$kw;kind=$kind;refs=@();mini=0;offline=0}
            }
            $g=$groups[$group]
            $g.refs+="${key}:$mark @$ref=$fingerprint"
            if ($mini) { $g.mini+=$units[$kw] } else { $g.offline+=$units[$kw] }
        }
    }
    foreach ($g in $groups.Values) {
        $title=switch ($g.kind) {
            '售出' {'待扣库存（已手扣请勿重复）'}
            '复核' {'库存待核实（规格、订单或数量有疑问，请勿直接扣减）'}
            '退货' {'提货后退款核实（确认是否退回可售，先核对原待扣项）'}
        }
        $summary="$title｜$($g.kw) × $($g.mini+$g.offline) 销售单位｜线下 $($g.offline)，小程序 $($g.mini)"
        $proof="[库存核对:$($g.kind)] "+(@($g.refs | Sort-Object) -join ' ')
        if ($proof.Length -gt 4000) { throw '单个货号来源过多，需人工核对' }
        [pscustomobject]@{action='AddTodo';arguments=@{todo_date=$g.date;todo_text=$summary;note=$proof}}
    }
}

function Invoke-StockTodos([string]$Root,[string]$Day) {
    $startFile=Join-Path $Root 'agent/state/stock_todo_start.txt'
    if (!(Test-Path -LiteralPath $startFile -PathType Leaf)) { return }
    $start=[IO.File]::ReadAllText($startFile).Trim()
    if ($start -notmatch '^\d{4}-\d{2}-\d{2}$' -or
        [datetime]::ParseExact($start,'yyyy-MM-dd',[cultureinfo]::InvariantCulture) -lt [datetime]'2026-12-26') { throw '请核对清单起始日' }
    if ($Day -lt $start) { return }
    . (Join-Path $Root 'agent/todo_store.ps1')
    $orders=@(Get-SheetRows '线下订单' 'A2:J1001')
    $master=@(Get-SheetRows 'SKU成本主表' 'A2:A3000')
    $todos=@(Get-PetstarTodos $Root)
    $plans=@(Get-StockTodoPlan $orders $master $todos $start $Day)
    foreach ($action in $plans) {
        $event='stock-todo:'+(Get-TodoHash $action.arguments.note)
        $result=Invoke-TodoActions $Root @($action) $event ([datetimeoffset]::Now.ToString('o'))
        if (!$result.ok -or $result.needs_information) { throw '待扣清单未确认' }
    }
    if ($plans.Count) {
        $after=@(Get-PetstarTodos $Root)
        foreach ($action in $plans) {
            $a=$action.arguments
            if (@($after | Where-Object { $_.note -ceq $a.note -and $_.text -ceq $a.todo_text -and $_.date -eq $a.todo_date }).Count -ne 1) {
                throw '库存待办回读不一致'
            }
        }
        return "新增库存待办 $($plans.Count) 项，请核对后手动调整美团库存。"
    }
}
