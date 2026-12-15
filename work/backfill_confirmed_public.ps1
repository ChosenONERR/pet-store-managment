# 公开脱敏版：只用合成样例，不接触平台、凭据或账本。
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
function Money($a) { [math]::Round([decimal]$a, 2, [MidpointRounding]::AwayFromZero) }

# 两件商品复用同一货号。按稳定 ID 计算，不把旧商品按新价格重算。
$sku = @{
    'demo-A' = @{ code='sample'; q=3; avg=11.00; buy=$false }
    'demo-B' = @{ code='sample'; q=0; avg=$null; buy=$false }
}
$plan = @{
    # 金额、分摊运费以分记；数量已换算到可售单位。
    buys = @(
        @{ day='2000-01-02'; id='demo-A'; q=2; v=2700; f=100 }
        @{ day='2000-01-03'; id='demo-B'; q=4; v=3600; f=0 }
    )
    # 只传入有效销售，使用退回入库后的净数量。原成本快照保留供比较。
    orders = @(
        @{ day='2000-01-01'; id='demo-A'; qty=1; amt=11; no='before' }
        @{ day='2000-01-02'; id='demo-A'; qty=2; amt=22; no='affected' }
        @{ day='2000-01-03'; id='demo-B'; qty=1; amt=10; no='affected' }
    )
}
$changes = @{}
$total = 0
$days = @($plan.buys.day + $plan.orders.day | Sort-Object -Unique)
foreach ($day in $days) {
    foreach ($x in $plan.buys | Where-Object day -eq $day) {
        $z = $sku[$x.id]
        $pre = $z.q
        $old = $z.avg
        if ($pre -gt 0 -and $null -eq $old) { throw '缺期初成本' }
        $amt = ($x.v + $x.f) / 100.0
        $total += $amt
        $post = $pre + $x.q
        $z.avg = ([double]$old * $pre + $amt) / $post
        $z.q = $post
        $z.buy = $true
    }
    foreach ($x in $plan.orders | Where-Object day -eq $day) {
        $z = $sku[$x.id]
        if ($z.buy) {
            if ($null -eq $z.avg) { throw '订单成本未明' }
            $cost = Money ($x.qty * $z.avg)
            if ($cost -ne $x.amt) { $changes[$x.no] += $cost - $x.amt }
        }
        $z.q = [math]::Max(0.0, [double]$z.q - $x.qty)
    }
}
$sold = Money $sku['demo-A'].avg
$gifts = Money $sku['demo-B'].avg
$offlineProfit = Money (40 - $sold - $gifts)
if ($total -ne 64 -or $changes.Count -ne 1 -or $changes['affected'] -ne 2 -or
    $sku['demo-A'].q -ne 2 -or $sku['demo-B'].q -ne 3 -or $offlineProfit -ne 18.5) {
    throw '合成样例核算不一致'
}
[pscustomobject]@{
    sample = $true
    purchases = $total
    original_order_profit_delta = -$changes['affected']
    offline_profit_including_gifts = $offlineProfit
}
