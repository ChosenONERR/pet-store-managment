$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'agent/promotion_recovery.ps1')

$cases = 0
function Check([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
    $script:cases++
}
Check ((Get-PromotionBusinessDate ([datetime]'2026-12-01 00:59')).ToString('yyyy-MM-dd') -eq '2026-11-30') 'Delayed task chose the new month'
Check ((Get-PromotionBusinessDate ([datetime]'2026-12-01 23:55')).ToString('yyyy-MM-dd') -eq '2026-12-01') 'On-time task chose the wrong day'
Check ((Get-PromotionBusinessDate ([datetime]'2027-01-01 08:00')).ToString('yyyy-MM-dd') -eq '2026-12-31') 'Delayed task crossed the year incorrectly'
Check ((Get-PromotionBusinessDate ([datetime]'2026-12-01 23:54')).ToString('yyyy-MM-dd') -eq '2026-11-30') 'Delayed start before next 23:55 chose the wrong business date'

$script:fixtures = @{}
function Read-PromotionState([string]$Path,[string]$DateText) {
    $v = $script:fixtures[[IO.Path]::GetFileName($Path)]
    if ($v.date -eq $DateText) { return $v }
}
function Get-ChildItem {
    param($LiteralPath,$Filter,[switch]$File,$ErrorAction)
    foreach($key in $script:fixtures.Keys) {
        if ($key -like 'pending-*') { [pscustomobject]@{Name=$key;BaseName=[IO.Path]::GetFileNameWithoutExtension($key)} }
    }
}
$fakeRoot = Join-Path $root 'offline-fixture'
$now = [datetime]'2026-12-02 12:00'
Check ((Get-PromotionRecoveryWork $fakeRoot $now).date -eq '2026-12-01') 'Missed capture not seeded'
$script:fixtures['2026-12-01.json'] = @{ok=$true;date='2026-12-01';amount=0}
$script:fixtures['pending-2026-11-30.json'] = @{ok=$false;date='2026-11-30';failed_at='2026-12-02 10:00'}
$script:fixtures['pending-2026-11-20.json'] = @{ok=$false;date='2026-11-20';failed_at='2026-12-01 22:00'}
Check ((Get-PromotionRecoveryWork $fakeRoot $now).date -eq '2026-11-30') 'Older outstanding date not preserved or recovery window exceeded'
$script:fixtures['pending-2026-11-30.json'].failed_at = '2026-12-02 11:30'
Check (@(Get-PromotionRecoveryWork $fakeRoot $now).Count -eq 0) 'Cooldown ignored or confirmed zero retried'
$script:fixtures['2026-11-30.json'] = @{ok=$true;date='2026-11-30';amount=0}
Check (@(Get-PromotionRecoveryWork $fakeRoot $now).Count -eq 0) 'Settled zero must not notify'
$script:fixtures['2026-11-30.json'].amount = 4.16
Check ((Get-PromotionRecoveryWork $fakeRoot $now).action -eq 'notify') 'Verified nonzero still needs a correction'
$script:fixtures['reported-2026-11-30.json'] = @{ok=$true;date='2026-11-30'}
Check (@(Get-PromotionRecoveryWork $fakeRoot $now).Count -eq 0) 'Correction already reported still retried'
$null = $script:fixtures.Remove('reported-2026-11-30.json')
$script:fixtures['2026-11-30.json'].date = '2026-12-01'
$script:fixtures['pending-2026-11-30.json'].failed_at = '2026-12-02 10:00'
Check ((Get-PromotionRecoveryWork $fakeRoot $now).action -eq 'capture') 'Wrong date accepted as a verified capture'

$run = [Management.Automation.Language.Parser]::ParseFile((Join-Path $root 'agent/run_sync_and_notify.ps1'), [ref]$null, [ref]$null)
$followup = $run.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-PromotionFollowup'},$true)
Check ($null -ne $followup) 'Missing production promotion follow-up'
Invoke-Expression $followup.Extent.Text
$stateRoot = $fakeRoot
$script:fixtures.Clear()
$testDate = [datetime]::Today.AddDays(-1).ToString('yyyy-MM-dd')
$ownerDay = [datetime]::Today.AddDays(-2)
$ownerDate = $ownerDay.ToString('yyyy-MM-dd')
$script:fixtures["pending-$testDate.json"] = @{date=$testDate;ok=$false;failed_at='2026-01-01T10:00:00'}
$script:stagedAmount = 4.16
$script:sourceAmount = 0.0
$script:reported = 0
function Write-PromotionState([string]$Path,$Value) { $script:fixtures[[IO.Path]::GetFileName($Path)] = $Value }
function Invoke-PromotionCaptureForDay($Day,$Root) {
    Check ($Day -eq $testDate) 'Attempted to read a different business day'
    $script:fixtures["$Day.json"] = @{date=$Day;ok=$true;amount=$script:sourceAmount}
    return $script:fixtures["$Day.json"]
}
function Get-DailyNetProfit($Day) { return @{promotion_expense=$script:stagedAmount} }
function Format-Money($Amount) { [string]$Amount }
function Format-CrossDayCorrection($Day,$Profit) { return 'fixture correction' }
function Send-FeishuMessage($Text,$Card,$Key) {
    Check ($Key -eq "petstar-promotion-correction-$testDate") 'Unstable correction key'
    $script:reported++
    return @{sent=$true}
}
$ownerZero = Save-PromotionOwnerConfirmedZero $fakeRoot $ownerDay
Check ($ownerZero.date -eq $ownerDate -and $ownerZero.amount -eq 0 -and $ownerZero.ok -and $ownerZero.write_status -eq 'owner_confirmed_zero') 'Did not save date-specific owner confirmation'
Check ((Save-PromotionOwnerConfirmedZero $fakeRoot $ownerDay).captured_at -eq $ownerZero.captured_at -and -not $script:fixtures.ContainsKey("$testDate.json")) 'Owner confirmation affected a different day or was not idempotent'
$script:fixtures["$ownerDate.json"].amount = 1
$conflict = $false
try { $null = Save-PromotionOwnerConfirmedZero $fakeRoot $ownerDay } catch { $conflict = $true }
Check ($conflict -and $script:fixtures["$ownerDate.json"].amount -eq 1) 'Owner zero overwrote verified nonzero'
$openDayRejected = $false
try { $null = Save-PromotionOwnerConfirmedZero $fakeRoot ([datetime]::Today) } catch { $openDayRejected = $true }
Check ($openDayRejected) 'Owner zero marked an open day'
$script:stagedAmount=0
$zero = Invoke-PromotionFollowup
Check ($zero.status -eq 'no_spend' -and $script:reported -eq 0 -and -not $script:fixtures.ContainsKey("reported-$testDate.json")) 'Verified zero should close the retry without sending'
$null = $script:fixtures.Remove("$testDate.json")
$script:sourceAmount=4.16
$mismatch=$false
try { $null = Invoke-PromotionFollowup } catch { $mismatch=$true }
Check ($mismatch -and $script:reported -eq 0) 'Ledger mismatch emitted correction or lost work'
$script:stagedAmount=4.16
$verified=Invoke-PromotionFollowup
Check ($verified.status -eq 'corrected' -and $script:reported -eq 1) 'Verified historical capture emitted no correction'
Check ($null -eq (Invoke-PromotionFollowup) -and $script:reported -eq 1) 'Correction repeated after receipt'
[ordered]@{ok=$true;cases=$cases;external_writes=0} | ConvertTo-Json -Compress
