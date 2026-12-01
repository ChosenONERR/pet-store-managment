param(
    [datetime]$Date = [datetime]::Today,
    [switch]$DryRun,
    [string]$ProjectRoot
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if (-not $ProjectRoot) { $ProjectRoot = Split-Path $PSScriptRoot -Parent }
$projectRoot = $ProjectRoot
$stateRoot = Join-Path $projectRoot 'agent\state'
$promotionStateRoot = Join-Path $stateRoot 'promotion_expense'
$extractor = Join-Path $projectRoot 'work\meituan_promotion_extract.mjs'
$recordScript = Join-Path $projectRoot 'agent\record_finance_event.ps1'
$runtimePaths = Join-Path $projectRoot 'agent\runtime_paths.ps1'
. $runtimePaths
. (Join-Path $PSScriptRoot 'promotion_recovery.ps1')
$dateText = $Date.ToString('yyyy-MM-dd')

function Invoke-JsonProcess([string]$Executable, [string[]]$Arguments, [string]$FailureLabel) {
    $global:LASTEXITCODE = 0
    $output = @(& $Executable @Arguments 2>&1 | ForEach-Object { [string]$_ })
    if ($LASTEXITCODE -ne 0) {
        $detail = (($output | Where-Object { $_ -and $_.Trim() }) -join ' ').Trim()
        throw "$FailureLabel：$detail"
    }
    $raw = ($output -join "`n").Trim()
    try { return ($raw | ConvertFrom-Json) }
    catch { throw "$FailureLabel：没有返回有效 JSON" }
}

try {
    if ($Date.Date -gt [datetime]::Today -or $Date.Date -lt [datetime]::Today.AddDays(-7)) {
        throw "推广费超出自动补查范围：$dateText"
    }
    $powershellExe = Get-PetstarWindowsPowerShell
    $dependencyCheck = Get-PetstarWebAccessCheck
    if (-not (Test-Path -LiteralPath $extractor -PathType Leaf)) { throw "缺少推广费读取脚本：$extractor" }
    $dependency = @(& node $dependencyCheck 2>&1 | ForEach-Object { [string]$_ })
    if ($LASTEXITCODE -ne 0 -or -not ($dependency -match 'chrome: ok') -or -not ($dependency -match 'proxy: ready')) {
        throw "Chrome CDP 未连接：$(($dependency -join ' ').Trim())"
    }

    $extraction = $null
    $errors = [Collections.Generic.List[string]]::new()
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            $extraction = Invoke-JsonProcess 'node' @($extractor, '--date', $dateText) '美团推广费读取失败'
            break
        } catch {
            $attemptError = [string]$_.Exception.Message
            $errors.Add($attemptError)
            if ($attemptError -match 'Promotion history row.+(?:not settled yet|was not found)') { break }
            # A missing/stale DevTools endpoint does not improve by reopening the
            # promotion page three times. Stop immediately and let the scheduled
            # recovery try again after Chrome becomes reachable.
            if ($attemptError -match 'Could not connect to Chrome DevTools|Chrome DevToolsActivePort is invalid|CDP command timed out: Target\.attachToTarget|WebSocket 未连接|CDP proxy request failed') { break }
            if ($attempt -lt 3) { Start-Sleep -Seconds (2 * $attempt) }
        }
    }
    if ($null -eq $extraction) { throw ($errors -join '；') }
    if (-not $extraction.ok -or [string]$extraction.date -ne $dateText -or $null -eq $extraction.amount) {
        throw '美团推广费读取结果未通过日期或金额校验'
    }
    $amount = [math]::Round([double]$extraction.amount, 2)
    if ($amount -lt 0) { throw "推广费不能为负数：$amount" }

    $writeResult = [pscustomobject]@{ status = 'zero'; changed = $false; amount = 0 }
    if ($amount -gt 0) {
        $expenseMemo = if ([bool]$extraction.recovery_capture) { '次日自动补抓（已结算推广消费）' } else { '23:55自动读取（当日累计消费）' }
        $arguments = @(
            '-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$recordScript,
            '-Action','OperatingExpense','-Date',$dateText,'-Amount',([string]$amount),'-Note','投流推广费',
            '-ReplaceMatchingProject','-ExpenseSource','美团推广','-ExpenseMemo',$expenseMemo,
            '-ProjectRoot',$projectRoot
        )
        if ($DryRun) { $arguments += '-DryRun' }
        $write = Invoke-JsonProcess $powershellExe $arguments '推广费写入失败'
        if (-not $write.ok) { throw '推广费经营事件未返回成功状态' }
        $writeResult = $write.result
    }

    $result = [ordered]@{
        ok = $true
        date = $dateText
        amount = $amount
        provisional = [bool]$extraction.provisional
        recovery_capture = [bool]$extraction.recovery_capture
        dry_run = [bool]$DryRun
        write_status = [string]$writeResult.status
        expense_sheet = $writeResult.expense_sheet
        expense_row = $writeResult.expense_row
        captured_at = [datetime]::Now.ToString('yyyy-MM-dd HH:mm:ss')
        evidence = @($extraction.evidence)
    }
    if (-not $DryRun) {
        Write-PromotionState (Join-Path $promotionStateRoot "$dateText.json") $result
        Write-PromotionState (Join-Path $stateRoot 'promotion_expense_last_run.json') $result
    }
    $result | ConvertTo-Json -Depth 8
} catch {
    $reason = $_.Exception.Message
    $awaitingSettlement = [bool]($reason -match 'Promotion history row.+not settled yet|推广流水.+尚未结算')
    $missingHistory = [bool]($reason -match 'Promotion history row.+was not found')
    $failure = [ordered]@{
        ok=$false
        date=$dateText
        error=([regex]::Replace($reason, 'https?://\S+', '[链接已省略]'))
        status=$(if($awaitingSettlement){'awaiting_settlement'}elseif($missingHistory){'missing_history'}else{'capture_failed'})
        notification='pending_promotion_recovery'
        failed_at=[datetime]::Now.ToString('yyyy-MM-dd HH:mm:ss')
    }
    if (-not $DryRun) {
        Write-PromotionState (Join-Path $promotionStateRoot "pending-$dateText.json") $failure
        Write-PromotionState (Join-Path $stateRoot 'promotion_expense_last_run.json') $failure
    }
    $failure | ConvertTo-Json -Depth 6
    # Missing or unsettled data remains in the dated follow-up queue. A
    # transport or write failure still returns a non-zero exit code.
    if ($awaitingSettlement -or $missingHistory) { exit 0 }
    exit 1
}
