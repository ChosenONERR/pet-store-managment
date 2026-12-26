$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'agent/todo_store.ps1')
. (Join-Path $root 'agent/stock_todos.ps1')
function Row($day,$no,$sold,$note=''){
    return ,@(@($day,'',$no,1,0,1,0,$sold,'',$note) | ForEach-Object { [pscustomobject]@{value=$_} })
}
function Check($ok,$label){ if (!$ok){throw $label} }
$day='2026-12-26'
$start=$day
$master=@((Row 'kw1028' '' ''),(Row 'kw2038' '' ''),(Row 'kw2038' '' ''))
$offline=Row $day 'OFF-20261226-01234567' 'kw1028×2、kw2038×3'
$late=Row $day 'OFF-20261226-22222222' 'kw1028×1'
$prior=Row '2026-12-25' 'OFF-20261225-050505' 'kw1028×99'
$wx='OFF-20261225-WX-'+('a'*32)
$prefix='小程序 v1 '+('B'*64)+' 成本分:100 '
$time=[datetimeoffset]::Parse('2026-12-26T00:30:00+08:00').ToUnixTimeMilliseconds()
$pickup=Row '2026-12-25' $wx 'kw1028×5' ($prefix+"已提货 提货:$time 退款:")
$pending=Row '2026-12-25' $wx 'kw1028×5' ($prefix+'待自提 提货: 退款:')
$refund=Row '2026-12-25' $wx 'kw1028×5' ($prefix+"已退款 提货:$time 退款:$time")
$unpicked=Row '2026-12-25' $wx 'kw1028×5' ($prefix+"已退款 提货: 退款:$time")
$plans=@(Get-StockTodoPlan @($offline,$prior,$pickup) $master @() $start $day)
Check ($plans.Count -eq 2) 'group count'
$deduct=@($plans|Where-Object {$_.arguments.todo_text -match '^待扣库存'})
Check ($deduct.Count -eq 1 -and $deduct[0].arguments.todo_text -match 'KW1028 × 7 .*线下 2，小程序 5' -and $deduct[0].arguments.todo_date -eq $day) 'channel grouping'
Check (@($plans|Where-Object {$_.arguments.todo_text -match '^库存待核实.*KW2038'}).Count -eq 1) 'shared code'
$done=@($plans|ForEach-Object {[pscustomobject]@{note=$_.arguments.note;status='已完成'}})
Check (@(Get-StockTodoPlan @($pickup,$offline) $master $done $start $day).Count -eq 0) 'idempotency'
$extra=@(Get-StockTodoPlan @($pickup,$offline,$late) $master $done $start $day)
Check ($extra.Count -eq 1 -and $extra[0].arguments.todo_text -match 'KW1028 × 1 ') 'late addition'
foreach($skip in @($unpicked,$pending,$prior)){
    Check (@(Get-StockTodoPlan @(,$skip) $master @() $start $day).Count -eq 0) 'not picked up or outside start'
}
$r=@(Get-StockTodoPlan @(,$refund) $master $done $start $day)
Check ($r.Count -eq 1 -and $r[0].arguments.todo_text -match '提货后退款核实') 'post pickup refund'
$old=Row $day 'OFF-20261226-01234567' 'kw1028×4'
$p=@(Get-StockTodoPlan @(,$old) $master $done $start $day)
Check ($p.Count -eq 1 -and $p[0].arguments.todo_text -match '库存待核实') 'quantity correction'
$bad=Row $day 'OFF-20261226-02222222' 'kw1028×2、不明确'
foreach($batch in @(@($offline,$offline),@($bad,$late))){
    $failed=$false
    try { $null=Get-StockTodoPlan $batch $master @() $start $day } catch { $failed=$true }
    Check $failed 'duplicate or malformed order'
}
'PASS: grouping, shared code, completed rows, late sales, pickup date, refunds, corrections, invalid rows'
