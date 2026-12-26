# Only owner-verified, one sales unit = one small bag, not a generic KW merge.
$script:bagIds = @('51194362168','51194362167','51194362169')
$script:bagStart = [datetime]'2026-12-20'
function Get-SharedBagRows($Rows,$Code,[datetime]$Day) {
    if ($Day -lt $script:bagStart -or $Code -notmatch '^(?:kw2038|sku_ref:\d+:5119436216[789])$') { return }
    if ($Code -match '^sku_ref:') { $null = Resolve-UniqueSkuReference $Rows $Code }
    $members = @(Get-SkuCodeCandidates $Rows 'kw2038')
    if ($members.Count -ne 3) { throw 'KW2038 规格数已变化，暂停共享补货' }
    foreach ($id in $script:bagIds) {
        $found = @($members | Where-Object {
            (Get-CellValue $_.cells $skuSchema.ProductId.Index) -eq $id -and
            (Get-CellValue $_.cells $skuSchema.CurrentKw.Index) -eq 'kw2038' -and
            [double](Get-CellValue $_.cells $skuSchema.UnitsPerPack.Index) -eq 1
        })
        if ($found.Count -ne 1) { throw 'KW2038 规格或袋数换算已变化，暂停共享补货' }
        $found[0]
    }
}
