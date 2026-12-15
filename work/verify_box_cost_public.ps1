# 公开脱敏版：整盒商品按销售单位复算，全部数值为虚构样例。
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
function Money($a) { [math]::Round([decimal]$a, 2, [MidpointRounding]::AwayFromZero) }

# 旧账可能把负库存截为零，不从当前结余倒推补货前库存。
$opening = 14
$beforeSale = 12
$oldCost = 2.00
$piecesPerBox = 12
$boxes = 2
$paid = 66.00
$afterSale = 12

$pre = $opening - $beforeSale
$units = $boxes * $piecesPerBox
if ($pre -lt 0 -or $units -le 0 -or $pre + $units -lt $afterSale) {
    throw '流水与期初数量矛盾'
}
$avg = ($pre * $oldCost + $paid) / ($pre + $units)
$cost = Money ($avg * $afterSale)
$left = $pre + $units - $afterSale
if ($pre -ne 2 -or $left -ne 14 -or $cost -ne 32.31) { throw '整盒样例核算不一致' }
[pscustomobject]@{
    sample = $true
    before_quantity = $pre
    average_unit_cost = $avg
    sale_cost = $cost
    ending_quantity = $left
}
