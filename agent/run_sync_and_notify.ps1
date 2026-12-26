param(
    [datetime]$Date = [datetime]::Today,
    [ValidateSet('midday','reminder','night','manual')][string]$Mode = 'manual',
    [switch]$SkipSync,
    [switch]$SkipOrders,
    [switch]$SkipInventory,
    [switch]$Silent,
    [switch]$DryRun,
    [switch]$ForceResend,
    [switch]$FullRebuild,
    [string]$ProjectRoot,
    [switch]$MiniRetail
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'runtime_paths.ps1')
Initialize-PetstarLarkUserEnvironment
# 定时任务和 Hermes 子进程必须使用同一个 CLI 与凭据目录，避免 PATH 命中不同安装。
$larkCliDirectory = Join-Path $env:APPDATA 'npm'
$larkCliCommand = Join-Path $larkCliDirectory 'lark-cli.cmd'
if (-not (Test-Path -LiteralPath $larkCliCommand -PathType Leaf)) { throw "找不到飞书 CLI：$larkCliCommand" }
$env:PATH = "$larkCliDirectory;$env:PATH"
# Hermes Gateway 会继承系统代理；飞书 CLI 的 OAuth 刷新不经过该代理，降低本地代理波动导致的瞬时失败。
$env:LARK_CLI_NO_PROXY = '1'
if (-not $ProjectRoot) { $ProjectRoot = Split-Path $PSScriptRoot -Parent }
$projectRoot = $ProjectRoot
$workRoot = Join-Path $projectRoot 'work'
$stateRoot = Join-Path $projectRoot 'agent\state'
$metaPath = Join-Path $workRoot 'simple_finance_meta.json'
$orderScript = Join-Path $workRoot 'sync_meituan_orders.ps1'
$inventoryScript = Join-Path $workRoot 'sync_meituan_inventory.ps1'
$ledgerScript = Join-Path $projectRoot 'agent\sync_daily_ledger.ps1'
$costScript = Join-Path $projectRoot 'agent\rebuild_cost_snapshots.ps1'
$giftReconcileScript = Join-Path $projectRoot 'agent\reconcile_pending_gifts.ps1'
$deliveryFeeScript = Join-Path $projectRoot 'agent\sync_delivery_fees.ps1'
$integrityAuditScript = Join-Path $workRoot 'audit_finance_integrity.ps1'
$ledgerMetaPath = Join-Path $workRoot 'daily_ledger_meta.json'
$larkIdentityCachePath = Join-Path $stateRoot 'lark_user_identity.json'
$failureNotificationRoot = Join-Path $stateRoot 'failure_notifications'
$deliveryAlertReceiptsPath = Join-Path $stateRoot 'delivery_fee_alert_receipts.json'
$interactivePriorityPath = Join-Path $stateRoot 'interactive_priority.json'
$promotionCaptureScript = Join-Path $projectRoot 'agent\sync_promotion_expense.ps1'
$promotionAutomationStartDate = [datetime]'2026-09-23'
. (Join-Path $PSScriptRoot 'intervention_record.ps1')
. (Join-Path $PSScriptRoot 'refund_notice_followup.ps1')
. (Join-Path $PSScriptRoot 'promotion_recovery.ps1')

$syncMutex = [Threading.Mutex]::new($false, 'Local\PetstarSyncAndNotify')
if (-not $syncMutex.WaitOne(0)) {
    [ordered]@{ok=$true;skipped=$true;reason='已有同步任务正在运行';date=$Date.ToString('yyyy-MM-dd');mode=$Mode;completed_at=[datetime]::Now.ToString('yyyy-MM-dd HH:mm:ss')} | ConvertTo-Json -Compress
    $syncMutex.Dispose()
    exit 0
}

# Scheduled syncs yield before taking the global finance lock when a confirmed
# Feishu write is starting. This never interrupts an in-flight transaction.
if ($Mode -ne 'manual' -and (Test-Path -LiteralPath $interactivePriorityPath)) {
    $priorityIsActive = $false
    try {
        $priorityState = Get-Content -LiteralPath $interactivePriorityPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $priorityStartedAt = [datetimeoffset]::MinValue
        if ([datetimeoffset]::TryParse([string]$priorityState.started_at,[ref]$priorityStartedAt)) {
            # A queued confirmation may wait behind one full rebuild and then run
            # its own atomic recalculation. Keep later scheduled jobs out of the
            # way for the whole bounded retry window.
            $priorityIsActive = ([datetimeoffset]::Now - $priorityStartedAt).TotalMinutes -lt 90
        }
    } catch {}
    if ($priorityIsActive) {
        [ordered]@{ok=$true;skipped=$true;reason='人工确认写账优先，定时同步已让路；下一次计划任务会自动补跑';date=$Date.ToString('yyyy-MM-dd');mode=$Mode;completed_at=[datetime]::Now.ToString('yyyy-MM-dd HH:mm:ss')} | ConvertTo-Json -Compress
        try { $syncMutex.ReleaseMutex() } catch {}
        $syncMutex.Dispose()
        exit 0
    }
}

if (-not (Test-Path -LiteralPath $metaPath)) { throw '缺少飞书经营驾驶舱元数据' }
$meta = Get-Content -LiteralPath $metaPath -Raw -Encoding UTF8 | ConvertFrom-Json
$spreadsheetToken = ([uri]$meta.workbook_url).Segments[-1].Trim('/')
. (Join-Path $PSScriptRoot 'finance_transaction.ps1')
. (Join-Path $PSScriptRoot 'sku_master_schema.ps1')
. (Join-Path $PSScriptRoot 'runtime_paths.ps1')
$webAccessCheck = if (-not $SkipSync) { Get-PetstarWebAccessCheck }
$skuSchema = $null
$dateText = $Date.ToString('yyyy-MM-dd')
$runStartedAt = [datetime]::Now
$stageTelemetry = [ordered]@{}
$script:financeTransaction = $null
$script:financeTransactionClosed = $false
$script:financeDataCommitted = $false

function Get-FinanceWorkbookTokens {
    if (-not (Test-Path -LiteralPath $ledgerMetaPath)) { throw '缺少每日经营简账元数据' }
    $ledgerMeta = [System.IO.File]::ReadAllText($ledgerMetaPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    return @{source=$spreadsheetToken;ledger=([uri]$ledgerMeta.workbook_url).Segments[-1].Trim('/')}
}
function Start-SyncFinanceTransaction {
    if ($null -ne $script:financeTransaction) { return }
    $tokens = Get-FinanceWorkbookTokens
    $script:financeTransaction = New-FinanceTransaction $stateRoot "定时经营同步 $dateText $Mode" $null -AcquireLock -WorkbookTokens $tokens -LarkCli $larkCliCommand
}
function Complete-SyncFinanceTransaction {
    if ($script:financeTransactionClosed -or $null -eq $script:financeTransaction) { return }
    Complete-FinanceTransaction $script:financeTransaction
    Close-FinanceTransaction $script:financeTransaction
    $script:financeTransactionClosed = $true
    $script:financeDataCommitted = $true
}
function Rollback-SyncFinanceTransaction([string]$Reason) {
    if ($script:financeTransactionClosed -or $null -eq $script:financeTransaction) { return $null }
    $rollback = Invoke-FinanceTransactionRollback $script:financeTransaction (Get-FinanceWorkbookTokens) $larkCliCommand $Reason
    Close-FinanceTransaction $script:financeTransaction
    $script:financeTransactionClosed = $true
    return $rollback
}

function Invoke-FinanceIntegrityAudit([string[]]$MonthKeys = @()) {
    if (-not (Test-Path -LiteralPath $integrityAuditScript -PathType Leaf)) { throw '缺少经营账目一致性审计脚本' }
    $powershellExe = Get-PetstarWindowsPowerShell
    $global:LASTEXITCODE = 0
    $arguments = @('-NoProfile','-ExecutionPolicy','Bypass','-File',$integrityAuditScript,'-ProjectRoot',$projectRoot)
    if (@($MonthKeys).Count -gt 0) { $arguments += @('-MonthFilter',(@($MonthKeys | Sort-Object -Unique) -join ',')) }
    $raw = & $powershellExe @arguments | Out-String
    if ($LASTEXITCODE -ne 0) { throw "经营账目一致性审计执行失败：$($raw.Trim())" }
    try { $result = $raw | ConvertFrom-Json }
    catch { throw "经营账目一致性审计没有返回有效结果：$($_.Exception.Message)" }
    if (-not $result.ok) {
        $issues = [Collections.Generic.List[string]]::new()
        foreach ($spec in @(
            @('重复源订单','duplicate_source_orders'),@('重复收入订单','duplicate_income_orders'),
            @('收入与源表不一致','income_source_mismatches'),@('干预单混入收入','intervention_orders_in_income'),
            @('补单数据异常','intervention_data_errors'),
            @('利润算术错误','profit_arithmetic_errors'),@('收入排序错误','income_sort_errors'),
            @('自然单缺失','missing_natural_orders'),@('干预支出配对错误','intervention_expense_pair_errors')
        )) {
            $property = $result.PSObject.Properties[$spec[1]]
            $values = if ($null -ne $property) { @($property.Value) } else { @() }
            if ($values.Count -gt 0) { $issues.Add("$($spec[0])：$((@($values | Select-Object -First 5)) -join '、')") }
        }
        $detail = if ($issues.Count -gt 0) { $issues -join '；' } else { '审计结果未提供具体异常' }
        throw "经营账目一致性审计未通过：$detail"
    }
    return $result
}

function Get-PromotionCaptureState {
    if ($Mode -ne 'night' -or $Date.Date -lt $promotionAutomationStartDate.Date) { return $null }
    $root = Join-Path $stateRoot 'promotion_expense'
    $path = Join-Path $root "$dateText.json"
    $state = Read-PromotionState $path $dateText
    if ($state.ok -and $null -ne $state.amount) { return $state }
    if (-not $DryRun -and -not $SkipSync -and $Date.Date -eq [datetime]::Today.AddDays(-1)) {
        $candidate = Get-PromotionRecoveryWork $root ([datetime]::Now) | Where-Object { $_.date -eq $dateText -and $_.action -eq 'capture' }
        if ($candidate) {
            $state = Invoke-PromotionCaptureForDay $dateText $root
            if ($state.ok -and $null -ne $state.amount) { return $state }
        }
    }
    $pending = Read-PromotionState (Join-Path $root "pending-$dateText.json") $dateText
    $reason = switch ([string]$pending.status) {
        'missing_history' { '未查到该日推广流水，不能确认金额' }
        'awaiting_settlement' { '找到该日推广流水，但尚未结算' }
        'capture_failed' { '推广后台读取失败' }
        default { '尚无已核实的读取结果' }
    }
    throw "$dateText $reason"
}

function Invoke-PromotionCaptureForDay([string]$Day, [string]$Root) {
    $powershellExe = Get-PetstarWindowsPowerShell
    $null = & $powershellExe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $promotionCaptureScript -Date $Day -ProjectRoot $projectRoot 2>&1
    return Read-PromotionState (Join-Path $Root "$Day.json") $Day
}

function Invoke-PromotionFollowup {
    $root = Join-Path $stateRoot 'promotion_expense'
    $work = Get-PromotionRecoveryWork $root ([datetime]::Now) |
        Sort-Object @{Expression={if($_.action -eq 'notify'){0}else{1}}},retry_after,date | Select-Object -First 1
    if (-not $work) { return $null }
    $day = [string]$work.date
    $pendingPath = Join-Path $root "pending-$day.json"
    if ($work.action -eq 'capture' -and -not (Read-PromotionState $pendingPath $day)) {
        # Remember the follow-up before writing so a send failure after capture
        # is retried even when the original scheduled capture never ran.
        Write-PromotionState $pendingPath @{ok=$false;date=$day;status='capture_started';failed_at=[datetime]::Now.ToString('s')}
    }
    $capture = if ($work.action -eq 'capture') { Invoke-PromotionCaptureForDay $day $root } else { Read-PromotionState (Join-Path $root "$day.json") $day }
    if (-not $capture.ok -or $null -eq $capture.amount) { return [pscustomobject]@{date=$day;status='pending'} }
    $profit = Get-DailyNetProfit ([datetime]$day)
    if ([math]::Abs([double]$profit.promotion_expense - [double]$capture.amount) -gt 0.01) {
        throw "推广费补抓后未通过账表金额校验：$day"
    }
    if ([double]$capture.amount -eq 0) { return [pscustomobject]@{date=$day;status='no_spend'} }
    $text = "📊 $day 推广费已核实：$(Format-Money $capture.amount)。`n" + (Format-CrossDayCorrection $day $profit)
    $sent = Send-FeishuMessage $text $null "petstar-promotion-correction-$day"
    if (-not $sent.sent) { throw "推广费更正未发送：$day" }
    Write-PromotionState (Join-Path $root "reported-$day.json") @{ok=$true;date=$day;reported_at=[datetime]::Now.ToString('s')}
    return [pscustomobject]@{date=$day;status='corrected'}
}

function Get-TextFingerprint([string]$Value) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $normalized = ([string]$Value).Trim()
        $normalized = $normalized -replace '\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?', '<timestamp>'
        $normalized = $normalized -replace '"failed_at"\s*:\s*"[^"]+"', '"failed_at":"<timestamp>"'
        $normalized = $normalized -replace '\.tmp\.\d+', '.tmp.<pid>'
        $bytes = [Text.Encoding]::UTF8.GetBytes($normalized)
        return (([BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', '').Substring(0, 12)).ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
}

function Get-NewDeliveryConflicts($Conflicts, [hashtable]$Receipts) {
    $seen = @{}
    foreach ($conflict in $Conflicts) {
        if (-not $Receipts.ContainsKey($conflict.key) -and -not $seen.ContainsKey($conflict.key)) {
            $seen[$conflict.key] = $true
            $conflict
        }
    }
}

function Read-DeliveryAlertReceipts([string]$Path) {
    $receipts = @{}
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
        $saved = [IO.File]::ReadAllText($Path,[Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($null -eq $saved -or -not $saved.PSObject.Properties['keys']) { throw '配送费提醒去重记录格式无效' }
        foreach ($key in $saved.keys) {
            if ($key -notmatch '^\d{16,22}:(?:[0-9a-f]{64}|[0-9a-f]{12})$') { throw '配送费提醒去重记录格式无效' }
            $receipts[[string]$key] = $true
        }
    }
    return $receipts
}

function Save-DeliveryAlertReceipts([string]$Path, [hashtable]$Receipts, $Alerts, $SendReceipt) {
    if (-not $SendReceipt.sent -or $SendReceipt.dry_run) { return }
    foreach ($alert in $Alerts) { $Receipts[$alert.key] = $true }
    $temporary = "$Path.$PID.tmp"
    [IO.File]::WriteAllText($temporary, (@{keys=@($Receipts.Keys | Sort-Object)} | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporary -Destination $Path -Force
}

function Get-FailureNotificationCategory([string]$Reason) {
    if ($Reason -match '推广费.*(?:读取|补抓|状态|抓取)|当天推广费') { return 'promotion-capture' }
    if ($Reason -match 'MEITUAN_CDP_AUTH_REQUIRED') { return 'meituan-cdp-auth' }
    if ($Reason -match 'MEITUAN_STORE_CONTEXT_REQUIRED|MEITUAN_BOUND_PROFILE_UNAVAILABLE|MEITUAN_STORE_IDENTITY_UNVERIFIED') { return 'meituan-context' }
    if ($Reason -match 'MEITUAN_AUTH_REQUIRED|login_gw|美团商家后台登录态已失效') { return 'meituan-auth' }
    return (Get-TextFingerprint $Reason)
}

function Get-FailureNotificationReceiptPath([string]$Category) {
    if (-not (Test-Path -LiteralPath $failureNotificationRoot)) {
        $null = New-Item -ItemType Directory -Path $failureNotificationRoot
    }
    $safeCategory = $Category -replace '[^a-zA-Z0-9_-]', '_'
    if ($Category -in @('meituan-auth','meituan-context','meituan-cdp-auth')) {
        return (Join-Path $failureNotificationRoot "active-$safeCategory.json")
    }
    return (Join-Path $failureNotificationRoot "$dateText-$Mode-$safeCategory.json")
}

function Test-FailureNotificationReceipt([string]$Path, [string]$Category) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    if ($Category -notin @('meituan-auth','meituan-context','meituan-cdp-auth')) { return $true }
    try {
        $receipt = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json
        return ($receipt.active -eq $true)
    } catch {
        # A corrupt receipt must not hide an incident that still needs attention.
        return $false
    }
}

function Save-FailureNotificationReceipt([string]$Path, [string]$Category, [string]$IdempotencyKey) {
    $payload = [ordered]@{
        active = $true
        date = $dateText
        mode = $Mode
        category = $Category
        idempotency_key = $IdempotencyKey
        notified_at = [datetime]::Now.ToString('o')
    } | ConvertTo-Json -Compress
    $temporary = "$Path.$PID.tmp"
    [IO.File]::WriteAllText($temporary, $payload, [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporary -Destination $Path -Force
}

function Resolve-FailureNotification([string]$Category) {
    if ($Category -notin @('meituan-auth','meituan-context','meituan-cdp-auth')) { return }
    $path = Get-FailureNotificationReceiptPath $Category
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return }
    $payload = [ordered]@{
        active = $false
        category = $Category
        resolved_at = [datetime]::Now.ToString('o')
        resolution = 'authenticated_order_read_succeeded'
    } | ConvertTo-Json -Compress
    $temporary = "$path.$PID.tmp"
    [IO.File]::WriteAllText($temporary, $payload, [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporary -Destination $path -Force
}

function Invoke-WithRetry([string]$Name, [scriptblock]$Operation, [int]$MaxAttempts = 3) {
    $started = [datetime]::Now
    $errors = [Collections.Generic.List[string]]::new()
    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        try {
            $value = & $Operation
            $stageTelemetry[$Name] = [ordered]@{
                ok = $true
                attempts = $attempt
                duration_seconds = [math]::Round(([datetime]::Now - $started).TotalSeconds, 2)
                errors = @($errors)
            }
            return [pscustomobject]@{ value = $value; attempts = $attempt }
        } catch {
            $message = $_.Exception.Message
            $errors.Add($message)
            $nonRetryable = $message -match 'MEITUAN_CDP_UNAVAILABLE|MEITUAN_CDP_AUTH_REQUIRED|MEITUAN_STORE_CONTEXT_REQUIRED|MEITUAN_BOUND_PROFILE_UNAVAILABLE|MEITUAN_STORE_IDENTITY_UNVERIFIED|MEITUAN_AUTH_REQUIRED|美团商家后台登录态已失效|表头与自动同步约定不一致|缺少必要字段|超过\d+行容量|公式存在错误|数量不一致|不是完整XLSX|干预订单匹配校验失败|"type"\s*:\s*"validation"|invalid JSON|invalid_argument'
            if ($attempt -ge $MaxAttempts -or $nonRetryable) {
                $stageTelemetry[$Name] = [ordered]@{
                    ok = $false
                    attempts = $attempt
                    duration_seconds = [math]::Round(([datetime]::Now - $started).TotalSeconds, 2)
                    errors = @($errors)
                }
                throw
            }
            Start-Sleep -Seconds ([math]::Min(12, 2 + ($attempt * 3)))
        }
    }
}

function Invoke-LarkJson([scriptblock]$Command, [string]$Label, [int]$MaxAttempts = 3) {
    $errors = [Collections.Generic.List[string]]::new()
    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        $global:LASTEXITCODE = 0
        try {
            $raw = & $Command | Out-String
            $exitCode = $LASTEXITCODE
            $result = $raw | ConvertFrom-Json
            if ($exitCode -eq 0 -and $result.ok -ne $false) { return $result }
            $detail = $null
            if ($null -ne $result.error -and $result.error.message) {
                $detail = [string]$result.error.message
            } elseif ($null -ne $result.identities -and $null -ne $result.identities.user -and $result.identities.user.message) {
                $detail = [string]$result.identities.user.message
            }
            $detailSuffix = if ($detail) { "，$detail" } else { '' }
            $errors.Add("第${attempt}次：退出码=$exitCode$detailSuffix")
        } catch {
            $errors.Add("第${attempt}次：$($_.Exception.Message)")
        }
        if ($attempt -lt $MaxAttempts) { Start-Sleep -Seconds ([math]::Min(8, $attempt * 2)) }
    }
    throw "$Label；重试${MaxAttempts}次仍失败：$($errors -join '；')"
}

function Get-LarkAuthStatus([switch]$Verify) {
    $commandArguments = @('auth','status','--json')
    if ($Verify) { $commandArguments += '--verify' }
    return Invoke-LarkJson { & $larkCliCommand @commandArguments } '无法读取飞书授权状态' 2
}

function Save-LarkUserIdentity($AuthStatus) {
    if ($null -eq $AuthStatus -or $null -eq $AuthStatus.identities -or $null -eq $AuthStatus.identities.user) { return }
    $openId = $AuthStatus.identities.user.openId
    if (-not $openId) { $openId = $AuthStatus.identities.user.open_id }
    if (-not $openId) { return }
    if (-not (Test-Path -LiteralPath $stateRoot)) { $null = New-Item -ItemType Directory -Path $stateRoot }
    $identity = [ordered]@{
        open_id = [string]$openId
        app_id = [string]$AuthStatus.appId
        updated_at = [datetime]::Now.ToString('yyyy-MM-dd HH:mm:ss')
    }
    $tempPath = "$larkIdentityCachePath.tmp"
    [System.IO.File]::WriteAllText($tempPath, ($identity | ConvertTo-Json), [System.Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $tempPath -Destination $larkIdentityCachePath -Force
}

function Get-CachedLarkUserOpenId {
    if (-not (Test-Path -LiteralPath $larkIdentityCachePath -PathType Leaf)) { return $null }
    try {
        $identity = [System.IO.File]::ReadAllText($larkIdentityCachePath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($identity.open_id) { return [string]$identity.open_id }
    } catch {}
    return $null
}

function Convert-ToSafeState($Value) {
    if ($null -eq $Value) { return $null }
    $json = $Value | ConvertTo-Json -Depth 30 -Compress
    $json = [regex]::Replace($json, 'https://[^\s)"'']+/sheets/[A-Za-z0-9_-]+', '[飞书表格链接已省略]')
    $json = [regex]::Replace($json, '(?i)("(?:access_?token|refresh_?token|authorization|cookie|secret)"\s*:\s*)"[^"]*"', '$1"[已省略]"')
    return ($json | ConvertFrom-Json)
}

function Get-SafeRuntimeContext {
    $larkRegistryPath = 'Registry::HKEY_CURRENT_USER\Software\LarkCli\keychain\lark-cli'
    $larkRegistryItem = Get-Item -LiteralPath $larkRegistryPath -ErrorAction SilentlyContinue
    return [ordered]@{
        windows_identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
        user_name = [string]$env:USERNAME
        user_profile = [string]$env:USERPROFILE
        app_data = [string]$env:APPDATA
        local_app_data = [string]$env:LOCALAPPDATA
        lark_channel = [string]$env:LARK_CHANNEL
        lark_channel_config = [string]$env:LARK_CHANNEL_CONFIG
        hermes_home = [string]$env:HERMES_HOME
        lark_registry_present = ($null -ne $larkRegistryItem)
        lark_registry_value_count = if ($null -ne $larkRegistryItem) { @($larkRegistryItem.Property).Count } else { 0 }
        current_directory = [Environment]::CurrentDirectory
        process_session_id = [Diagnostics.Process]::GetCurrentProcess().SessionId
    }
}

function Save-RunState($Value) {
    if ($Value.sync_skipped -and $ForceResend) { return }
    if (-not (Test-Path -LiteralPath $stateRoot)) { $null = New-Item -ItemType Directory -Path $stateRoot }
    $json = $Value | ConvertTo-Json -Depth 16
    $stateFileName = if ($Value.sync_skipped -eq $true) { 'last_health_check.json' } else { 'last_run.json' }
    $tempPath = Join-Path $stateRoot "$stateFileName.tmp"
    [System.IO.File]::WriteAllText($tempPath, $json, [System.Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $tempPath -Destination (Join-Path $stateRoot $stateFileName) -Force
    $historyPath = Join-Path $stateRoot 'sync_runs.ndjson'
    if (Test-Path -LiteralPath $historyPath) {
        $existingHistory = [System.IO.File]::ReadAllText($historyPath, [System.Text.Encoding]::UTF8)
        $sanitizedHistory = [regex]::Replace($existingHistory, 'https://[^\s)"'']+/sheets/[A-Za-z0-9_-]+', '[飞书表格链接已省略]')
        if ($sanitizedHistory -ne $existingHistory) {
            [System.IO.File]::WriteAllText($historyPath, $sanitizedHistory, [System.Text.UTF8Encoding]::new($false))
        }
    }
    $historyLine = ($Value | ConvertTo-Json -Depth 16 -Compress) + [Environment]::NewLine
    [System.IO.File]::AppendAllText($historyPath, $historyLine, [System.Text.UTF8Encoding]::new($false))
    if ($Value.sync_skipped) { return }
    if (Test-PetstarNightCompleted ([pscustomobject]$Value) ([string]$Value.date)) {
        $completedPath = Join-Path $stateRoot 'last_completed_night.json'
        [System.IO.File]::WriteAllText("$completedPath.tmp", $json, [System.Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath "$completedPath.tmp" -Destination $completedPath -Force
    }
    if ($Value.mode -eq 'night' -and $Value.ok -eq $true -and $Value.degraded -ne $true) {
        $healthyNightPath = Join-Path $stateRoot 'last_healthy_night.json'
        $healthyNightTemp = "$healthyNightPath.tmp"
        [System.IO.File]::WriteAllText($healthyNightTemp, $json, [System.Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath $healthyNightTemp -Destination $healthyNightPath -Force
    }
}

function Get-CellValue($Row, [int]$Index) {
    if ($null -eq $Row -or $Index -ge @($Row).Count) { return $null }
    $cell = @($Row)[$Index]
    if ($null -eq $cell) { return $null }
    $valueProperty = $cell.PSObject.Properties['value']
    if ($null -eq $valueProperty -or $null -eq $valueProperty.Value) { return $null }
    return [string]$valueProperty.Value
}

function Convert-ToNumber($Value) {
    if ($null -eq $Value -or "$Value" -eq '') { return $null }
    $number = 0.0
    if ([double]::TryParse(([string]$Value).Replace(',',''), [Globalization.NumberStyles]::Any, [Globalization.CultureInfo]::InvariantCulture, [ref]$number)) {
        return $number
    }
    return $null
}

function Convert-ToDateValue($Value) {
    if ($null -eq $Value) { return $null }
    $text = ([string]$Value).Trim()
    if (-not $text -or $text -eq '-') { return $null }

    # 飞书日期单元格回读时可能是 Excel 序列值，也可能是已格式化的日期文本。
    $serial = Convert-ToNumber $text
    if ($null -ne $serial -and $serial -ge 20000 -and $serial -le 80000) {
        return ([datetime]'1899-12-30').AddDays($serial).Date
    }

    $parsed = [datetime]::MinValue
    $formats = @('yyyy-MM-dd','yyyy/M/d','yyyy年M月d日','yyyy.MM.dd','M/d/yyyy')
    foreach ($format in $formats) {
        if ([datetime]::TryParseExact($text, $format, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$parsed)) {
            return $parsed.Date
        }
    }
    if ([datetime]::TryParse($text, [Globalization.CultureInfo]::CurrentCulture, [Globalization.DateTimeStyles]::None, [ref]$parsed)) {
        return $parsed.Date
    }
    return $null
}

function Get-ExpiryRemainingText([int]$DaysRemaining) {
    if ($DaysRemaining -lt 0) { return "已过期$([math]::Abs($DaysRemaining))天" }
    if ($DaysRemaining -eq 0) { return '今天到期' }
    return "剩$DaysRemaining天"
}

function Get-ExpiringProductRecords($MasterRows, $InventoryRecords, [datetime]$AsOfDate) {
    $inventoryByCode = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($record in @($InventoryRecords)) {
        foreach ($candidateCode in @($record.code, $record.shelf_code)) {
            if ($candidateCode -and -not $inventoryByCode.ContainsKey([string]$candidateCode)) {
                $inventoryByCode.Add([string]$candidateCode, $record)
            }
        }
    }

    $cutoff = $AsOfDate.Date.AddMonths(8)
    $items = [Collections.Generic.List[object]]::new()
    foreach ($row in @($MasterRows)) {
        $expiryDate = Convert-ToDateValue (Get-CellValue $row $skuSchema.EarliestExpiry.Index)
        if ($null -eq $expiryDate -or $expiryDate -gt $cutoff) { continue }

        $currentKw = Get-CellValue $row 0
        $transitionCode = Get-CellValue $row 1
        $inventoryRecord = $null
        foreach ($candidateCode in @($currentKw, $transitionCode)) {
            if ($candidateCode -and $inventoryByCode.ContainsKey($candidateCode)) {
                $inventoryRecord = $inventoryByCode[$candidateCode]
                break
            }
        }

        $stock = if ($null -ne $inventoryRecord) { Convert-ToNumber $inventoryRecord.stock } else { Convert-ToNumber (Get-CellValue $row $skuSchema.CostBookQuantity.Index) }
        # 已经没有库存的商品不再提醒；无法取得数量但主表仍有到期日时保守提醒并标记待核对。
        if ($null -ne $stock -and $stock -le 0) { continue }
        $daysRemaining = [int]($expiryDate - $AsOfDate.Date).TotalDays
        $items.Add([pscustomobject]@{
            code = $(if ($currentKw) { $currentKw } elseif ($transitionCode) { $transitionCode } else { '缺货号' })
            title = $(if ($null -ne $inventoryRecord -and $inventoryRecord.name) { $inventoryRecord.name } else { Get-CellValue $row 2 })
            stock = $stock
            expiry_date = $expiryDate.ToString('yyyy-MM-dd')
            days_remaining = $daysRemaining
            remaining_text = Get-ExpiryRemainingText $daysRemaining
        })
    }
    return @($items | Sort-Object days_remaining, code)
}

function Get-SheetRows([string]$SheetName, [string]$Range) {
    $readRange = $null
    $readRange = {
        param([string]$CurrentRange)

        $result = Invoke-LarkJson { lark-cli sheets +cells-get --as user --spreadsheet-token $spreadsheetToken --sheet-name $SheetName --range $CurrentRange --include value --max-chars 500000 --format json } "读取飞书失败：$SheetName $CurrentRange"
        if (-not $result.ok) { throw "飞书读取失败：$SheetName $CurrentRange" }
        if (-not $result.data.has_more) { return @($result.data.ranges[0].cells) }

        # lark-cli 会在大范围结果超过 max-chars 时返回 has_more=true。这个标志表示
        # 当前 JSON 已被截断，不能继续拿部分数据计算日结；按行二分读取，直到每段完整。
        if ($CurrentRange -notmatch '^([A-Z]+)(\d+):([A-Z]+)(\d+)$') {
            throw "飞书读取结果不完整且范围无法拆分：$SheetName $CurrentRange"
        }
        $startColumn = $Matches[1]
        $startRow = [int]$Matches[2]
        $endColumn = $Matches[3]
        $endRow = [int]$Matches[4]
        if ($startRow -ge $endRow) {
            throw "飞书单行读取仍不完整：$SheetName $CurrentRange"
        }

        $middleRow = [int][math]::Floor(($startRow + $endRow) / 2)
        $leftRange = "${startColumn}${startRow}:${endColumn}${middleRow}"
        $rightStart = $middleRow + 1
        $rightRange = "${startColumn}${rightStart}:${endColumn}${endRow}"
        $rows = [Collections.Generic.List[object]]::new()
        foreach ($row in @(& $readRange $leftRange)) { $rows.Add($row) }
        foreach ($row in @(& $readRange $rightRange)) { $rows.Add($row) }
        return $rows.ToArray()
    }

    return @(& $readRange $Range)
}

function Get-LedgerRows([string]$SheetName, [string]$Range) {
    if (-not (Test-Path -LiteralPath $ledgerMetaPath)) { throw '缺少每日经营简账元数据' }
    $ledgerMeta = [System.IO.File]::ReadAllText($ledgerMetaPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
    $ledgerToken = ([uri]$ledgerMeta.workbook_url).Segments[-1].Trim('/')
    $result = Invoke-LarkJson { lark-cli sheets +cells-get --as user --spreadsheet-token $ledgerToken --sheet-name $SheetName --range $Range --include value --max-chars 1000000 --format json } "读取每日经营简账失败：$SheetName"
    if (-not $result.ok -or $result.data.has_more) { throw "每日经营简账读取结果不完整：$SheetName" }
    return @($result.data.ranges[0].cells)
}

function Test-RowDate($Value, [datetime]$ExpectedDate) {
    if ($null -eq $Value -or [string]$Value -eq '') { return $false }
    $parsed = [datetime]::MinValue
    if ([datetime]::TryParse([string]$Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$parsed)) {
        return $parsed.Date -eq $ExpectedDate.Date
    }
    $serial = Convert-ToNumber $Value
    if ($null -ne $serial) {
        return ([datetime]'1899-12-30').AddDays($serial).Date -eq $ExpectedDate.Date
    }
    return $false
}

function Get-OrderNumberDistance([string]$Left, [string]$Right) {
    if (-not $Left -or -not $Right -or $Left.Length -ne $Right.Length) { return [int]::MaxValue }
    $distance = 0
    for ($index = 0; $index -lt $Left.Length; $index++) {
        if ($Left[$index] -ne $Right[$index]) { $distance++ }
    }
    return $distance
}

function Assert-TargetDateInterventionCoverage {
    $orderRows = Get-SheetRows '订单汇总' 'A2:E2001'
    $targetOrders = @($orderRows | Where-Object { Test-RowDate (Get-CellValue $_ 0) $Date })
    $targetOrderNumbers = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($row in $targetOrders) {
        $orderNo = Get-CellValue $row 2
        if ($orderNo) { $null = $targetOrderNumbers.Add($orderNo) }
    }

    $interventionRows = Get-SheetRows '干预订单' 'A2:M1001'
    $targetInterventions = @($interventionRows | Where-Object {
        (Test-ActiveInterventionOrderNo (Get-CellValue $_ 3)) -and (Test-RowDate (Get-CellValue $_ 0) $Date)
    })
    $unmatched = [Collections.Generic.List[string]]::new()
    foreach ($row in $targetInterventions) {
        $interventionOrderNo = Get-CellValue $row 3
        if (-not $interventionOrderNo -or $targetOrderNumbers.Contains($interventionOrderNo)) { continue }
        $nearby = @($targetOrders | ForEach-Object { Get-CellValue $_ 2 } | Where-Object {
            $_ -and (Get-OrderNumberDistance $interventionOrderNo $_) -eq 1
        } | Select-Object -Unique)
        if ($nearby.Count -eq 1) {
            $unmatched.Add("$interventionOrderNo（疑似 $($nearby[0])）")
        } else {
            $unmatched.Add($interventionOrderNo)
        }
    }
    if ($unmatched.Count -gt 0) {
        throw "干预订单匹配校验失败：$($unmatched -join '、')。系统已停止生成日结，避免把干预单误算成自然单"
    }
    return [pscustomobject]@{
        order_count = $targetOrderNumbers.Count
        intervention_count = $targetInterventions.Count
        unmatched_count = 0
    }
}

function Get-DailyNetProfit {
    param([datetime]$ForDate = $Date)
    . (Join-Path $PSScriptRoot 'expense_accounting.ps1')
    $incomeSheet = "$($ForDate.Month)月收入"
    $expenseSheet = "$($ForDate.Month)月支出"
    $incomeRows = Get-LedgerRows $incomeSheet 'A2:K1001'
    $expenseRows = Get-LedgerRows $expenseSheet 'A2:F1001'
    $orderProfit = 0.0
    $incomeTotal = 0.0; $productCostTotal = 0.0; $firstDeliveryTotal = 0.0
    $incomeMissing = $false; $costMissing = $false
    $orderCount = 0; $pendingCostCount = 0
    foreach ($row in $incomeRows) {
        if (-not (Test-RowDate (Get-CellValue $row 2) $ForDate)) { continue }
        $orderCount++
        $incomeValue = Convert-ToNumber (Get-CellValue $row 3)
        $costValue = Convert-ToNumber (Get-CellValue $row 4)
        $deliveryValue = Convert-ToNumber (Get-CellValue $row 5)
        if ($null -eq $incomeValue) { $incomeMissing = $true } else { $incomeTotal += $incomeValue }
        if ($null -eq $costValue) { $costMissing = $true } else { $productCostTotal += $costValue }
        if ($null -ne $deliveryValue) { $firstDeliveryTotal += $deliveryValue }
        $value = Convert-ToNumber (Get-CellValue $row 6)
        if ($null -ne $value) { $orderProfit += $value }
        else { $pendingCostCount++ }
    }
    $expenseSummary = Get-PetstarExpenseSummary @(foreach($row in $expenseRows) {
        if (-not (Test-RowDate (Get-CellValue $row 0) $ForDate)) { continue }
        [pscustomobject]@{project=(Get-CellValue $row 1);fee=(Get-CellValue $row 2);order_no=(Get-CellValue $row 3);source=(Get-CellValue $row 4)}
    })
    $expenseTotal = $expenseSummary.total
    $promotionExpense = $expenseSummary.promotion
    return [pscustomobject]@{
        order_count = $orderCount
        pending_cost_count = $pendingCostCount
        income_total = $(if ($incomeMissing) { $null } else { [math]::Round($incomeTotal,2) })
        product_cost_total = $(if ($costMissing) { $null } else { [math]::Round($productCostTotal,2) })
        first_delivery_total = [math]::Round($firstDeliveryTotal,2)
        gross_profit = $(if ($incomeMissing -or $costMissing -or $pendingCostCount -gt 0) { $null } else { [math]::Round($orderProfit,2) })
        order_profit = [math]::Round($orderProfit, 2)
        expense_total = [math]::Round($expenseTotal, 2)
        promotion_expense = [math]::Round($promotionExpense, 2)
        intervention_expense = $expenseSummary.intervention
        rider_bonus_expense = $expenseSummary.rider_bonus
        after_sales_expense = $expenseSummary.after_sales
        other_expense = $expenseSummary.other_without_rider_bonus
        net_profit = [math]::Round($orderProfit - $expenseTotal, 2)
        expense_status = $expenseSummary.status
        pending_expenses = $expenseSummary.pending
    }
}

function Format-DailyProfitDetails($Profit) {
    $amount = { param($Value) if ($null -eq $Value) { '待核对' } else { '{0:N2}' -f [double]$Value } }
    $gross = & $amount $Profit.gross_profit
    $net = & $amount $Profit.net_profit
    $promotionPending = $null -ne $Profit.PSObject.Properties['promotion_pending'] -and [bool]$Profit.promotion_pending
    $pending = $null -eq $Profit.gross_profit -or @($Profit.pending_expenses).Count -gt 0 -or $promotionPending
    $estimate = if ($pending) { '（暂估；待核对项目未齐，费用仅计已知部分）' } else { '' }
    $grossLabel = if ($null -eq $Profit.gross_profit) { $gross } else { "${gross}元" }
    $profitCalculation = if ($pending) { '存在待核对项目，暂不列完整数值等式；当前仅按已知金额暂估。' } else {
        '＝{0}－{1}－{2}－{3}－{4}－{5}＝{6}元' -f $gross,(& $amount $Profit.promotion_expense),(& $amount $Profit.intervention_expense),(& $amount $Profit.rider_bonus_expense),(& $amount $Profit.after_sales_expense),(& $amount $Profit.other_expense),$net
    }
    return ("经营毛利＝{0}`n（线上与线下收入－商品成本－首次配送费）`n＝{1}－{2}－{3}＝{0}`n`n经营利润＝{4}元{5}`n（经营毛利－推广费－补单费用－骑手红包－售后追加配送费－其他经营费用）`n{6}" -f
        $grossLabel,(& $amount $Profit.income_total),(& $amount $Profit.product_cost_total),(& $amount $Profit.first_delivery_total),$net,$estimate,$profitCalculation)
}

function Format-CrossDayCorrection([string]$Day,$Profit) {
    $pending = [int]$Profit.pending_cost_count -gt 0 -or @($Profit.pending_expenses).Count -gt 0 -or
        ($null -ne $Profit.PSObject.Properties['promotion_pending'] -and [bool]$Profit.promotion_pending)
    $label = if ($pending) { '暂估，仍有成本或费用待核对' } else { '按当前已核实账表' }
    $details = if ($null -ne $Profit.PSObject.Properties['income_total']) { "`n`n" + (Format-DailyProfitDetails $Profit) } else { '' }
    return ("📊 {0}经营日结更新（跨日补齐）`n真实/线下订单：{1}单`n订单利润合计 ¥{2:N2}－经营支出 ¥{3:N2}＝当天赚/亏 ¥{4:N2}`n{5}；已更新原日期账表，此结果替代此前该日金额。{6}" -f
        $Day,$Profit.order_count,[double]$Profit.order_profit,[double]$Profit.expense_total,[double]$Profit.net_profit,$label,$details)
}

function Assert-FormulaRange([string]$SheetName, [string]$Range) {
    # Lark CLI 1.0.98 validates one continuous A1 area per invocation. Keep the
    # existing compact call sites, but verify comma-separated areas one by one.
    foreach ($continuousRange in @($Range -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })) {
        $result = Invoke-LarkJson { lark-cli sheets +formula-verify --as user --spreadsheet-token $spreadsheetToken --sheet-name $SheetName --range $continuousRange --format json --exit-on-error } "公式校验调用失败：$SheetName $continuousRange"
        if ($result.data.status -ne 'success') { throw "公式存在错误：$SheetName $continuousRange" }
    }
}

function Test-ResolvedCancelledRefundObservation($Observation) {
    if ($null -eq $Observation) { return $false }
    foreach ($name in @('state','platform_order_status','ledger_order_status','refund_amount','item_count')) {
        if ($null -eq $Observation.PSObject.Properties[$name]) { return $false }
    }
    return ($Observation.state -eq 'completed' -and
        $Observation.platform_order_status -eq '已取消' -and $Observation.ledger_order_status -eq '已取消' -and
        $null -ne $Observation.refund_amount -and [double]$Observation.refund_amount -eq 0 -and
        $null -ne $Observation.item_count -and [int]$Observation.item_count -eq 0)
}

function Get-DeliveryFeeFailureWarning([string]$Reason) {
    $cause = if ($Reason -match 'DELIVERY_LOCAL_JSON_FAILED|Invalid object passed|ConvertFrom-Json') {
        '本地配置或待查数据读取失败，请检查本机UTF-8配置文件；不是平台登录判断'
    } elseif ($Reason -match '(?i)MEITUAN_CDP|DevTools|CDP.*(?:unavailable|未连接|未就绪)|Could not connect to Chrome') {
        '浏览器连接未就绪，请保持已授权Chrome打开'
    } elseif ($Reason -match '(?i)AUTH_REQUIRED|login required|登录(?:态)?(?:已)?失效|未登录') {
        '配送平台需要登录，请检查麦芽田、青云聚信登录状态'
    } else {
        '配送费查询或处理失败，具体原因已保留在本机分阶段日志；不能据此判断为登录失效'
    }
    return "配送费同步异常：$cause；原费用不动，后台自动重查，不逐单催补费用。"
}

function Invoke-JsonPowerShellScript([string]$Path, [hashtable]$Arguments) {
    $invokeArguments = @{ WorkRoot = $workRoot }
    foreach ($entry in $Arguments.GetEnumerator()) {
        if ($entry.Value -is [switch] -and $entry.Value.IsPresent) {
            $invokeArguments[$entry.Key] = $true
        } elseif ($null -ne $entry.Value -and [string]$entry.Value -ne '') {
            $invokeArguments[$entry.Key] = $entry.Value
        }
    }
    $global:LASTEXITCODE = 0
    # 按真实文件路径执行，保留子脚本的 $PSScriptRoot；动态脚本块会令其为空并破坏相对依赖路径。
    $output = @(& $Path @invokeArguments 2>&1 | ForEach-Object { [string]$_ })
    if ($LASTEXITCODE -ne 0) {
        $detail = (($output | Where-Object { $_ -and $_.Trim() }) -join ' ').Trim()
        $jsonErrorLine = @($output | Where-Object { $_ -and $_.Trim().StartsWith('{') -and $_.Trim().EndsWith('}') } | Select-Object -Last 1)
        if ($jsonErrorLine) {
            try {
                $parsedError = ([string]$jsonErrorLine[-1]).Trim() | ConvertFrom-Json
                if ($parsedError.error) { $detail = [string]$parsedError.error }
                elseif ($parsedError.message) { $detail = [string]$parsedError.message }
            } catch {}
        }
        if (-not $detail) { $detail = '子脚本未返回错误详情' }
        if ($detail.Length -gt 1800) { $detail = $detail.Substring(0, 1800) }
        throw "执行失败：$(Split-Path $Path -Leaf)：$detail"
    }
    $jsonLine = @($output | ForEach-Object { [string]$_ } | Where-Object { $_.Trim().StartsWith('{') -and $_.Trim().EndsWith('}') } | Select-Object -Last 1)
    if (-not $jsonLine) { throw "脚本未返回有效结果：$(Split-Path $Path -Leaf)" }
    return ($jsonLine | ConvertFrom-Json)
}

function Invoke-DailyLedgerSync([string[]]$MonthKeys = @(), [switch]$IncludeMiniRetail) {
    $global:LASTEXITCODE = 0
    $ledgerArguments = @{ ThroughDate=$Date; ProjectRoot=$projectRoot }
    if ($IncludeMiniRetail) { $ledgerArguments.MiniRetail = $true }
    if (@($MonthKeys).Count -gt 0) { $ledgerArguments.MonthFilter = (@($MonthKeys | Sort-Object -Unique) -join ',') }
    $output = @(& $ledgerScript @ledgerArguments 2>&1 | ForEach-Object { [string]$_ })
    if ($LASTEXITCODE -ne 0) {
        $detail = (($output | Where-Object { $_ -and $_.Trim() }) -join ' ').Trim()
        if (-not $detail) { $detail = '子脚本未返回错误详情' }
        if ($detail.Length -gt 1800) { $detail = $detail.Substring(0, 1800) }
        throw "每日经营简账刷新失败：$detail"
    }
    $jsonLine = @($output | ForEach-Object { [string]$_ } | Where-Object { $_.Trim().StartsWith('{') -and $_.Trim().EndsWith('}') } | Select-Object -Last 1)
    if (-not $jsonLine) { throw '每日经营简账未返回有效结果' }
    return ($jsonLine | ConvertFrom-Json)
}
function Invoke-CostSnapshotRebuild([string[]]$EligibleOrderNumbers = @(), [bool]$Incremental = $false) {
    if (-not (Test-Path -LiteralPath $costScript)) { throw '缺少成本快照刷新脚本' }
    $global:LASTEXITCODE = 0
    $costArguments = @{ ProjectRoot=$projectRoot; EligibleOrderNumbers=$EligibleOrderNumbers }
    if ($Incremental) { $costArguments.Incremental = $true }
    $output = @(& $costScript @costArguments 2>&1 | ForEach-Object { [string]$_ })
    if ($LASTEXITCODE -ne 0) {
        $detail = (($output | Where-Object { $_ -and $_.Trim() }) -join ' ').Trim()
        if (-not $detail) { $detail = '子脚本未返回错误详情' }
        if ($detail.Length -gt 1800) { $detail = $detail.Substring(0, 1800) }
        throw "成本快照刷新失败：$detail"
    }
    $jsonLine = @($output | ForEach-Object { [string]$_ } | Where-Object { $_.Trim().StartsWith('{') -and $_.Trim().EndsWith('}') } | Select-Object -Last 1)
    if (-not $jsonLine) { throw '成本快照未返回有效结果' }
    return ($jsonLine | ConvertFrom-Json)
}

function Test-UseNoChangeFastPath(
    [string]$SyncMode,
    $OrderSyncResult,
    $GiftSyncResult,
    [bool]$WasSyncSkipped,
    [bool]$WereOrdersSkipped,
    [bool]$ForceFullRebuild = $false
) {
    if ($SyncMode -notin @('midday','reminder','night','manual') -or $WasSyncSkipped -or $WereOrdersSkipped -or $ForceFullRebuild) { return $false }
    if ($null -eq $OrderSyncResult -or $null -eq $GiftSyncResult) { return $false }
    $orderOkProperty = $OrderSyncResult.PSObject.Properties['ok']
    $orderChangedProperty = $OrderSyncResult.PSObject.Properties['data_changed']
    $orderRefundObservationProperty = $OrderSyncResult.PSObject.Properties['refund_observation_count']
    $orderRefundObservationDetailsProperty = $OrderSyncResult.PSObject.Properties['refund_observation_details']
    $giftUpdatedProperty = $GiftSyncResult.PSObject.Properties['updated_cells']
    $giftOkProperty = $GiftSyncResult.PSObject.Properties['ok']
    if ($null -eq $orderOkProperty -or $null -eq $orderChangedProperty -or $null -eq $orderRefundObservationProperty -or $null -eq $orderRefundObservationDetailsProperty -or $null -eq $giftUpdatedProperty -or $null -eq $giftOkProperty) { return $false }
    if ($OrderSyncResult.ok -ne $true -or $GiftSyncResult.ok -ne $true) { return $false }
    return ($OrderSyncResult.data_changed -eq $false -and [int]$GiftSyncResult.updated_cells -eq 0)
}

function Test-UseIncrementalChangePath(
    [string]$SyncMode,
    $OrderSyncResult,
    $GiftSyncResult,
    [bool]$WasSyncSkipped,
    [bool]$WereOrdersSkipped,
    [bool]$ForceFullRebuild = $false
) {
    if ($SyncMode -notin @('midday','reminder','night','manual') -or $WasSyncSkipped -or $WereOrdersSkipped -or $ForceFullRebuild) { return $false }
    if ($null -eq $OrderSyncResult -or $null -eq $GiftSyncResult) { return $false }
    foreach ($requiredProperty in @('ok','data_changed','change_details','new_item_order_nos','changed_order_nos','affected_months','newly_detected_refunds','pending_refund_items','applied_refund_details','refund_observation_count','refund_observation_details')) {
        if ($null -eq $OrderSyncResult.PSObject.Properties[$requiredProperty]) { return $false }
    }
    foreach ($requiredProperty in @('ok','updated_cells')) {
        if ($null -eq $GiftSyncResult.PSObject.Properties[$requiredProperty]) { return $false }
    }
    if ($OrderSyncResult.ok -ne $true -or $GiftSyncResult.ok -ne $true) { return $false }
    if ($null -eq $OrderSyncResult.change_details) { return $false }
    return ($OrderSyncResult.data_changed -eq $true -or [int]$GiftSyncResult.updated_cells -gt 0)
}

function Get-TargetedOrderNumbers($OrderSyncResult, $GiftSyncResult) {
    $targets = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    if ($null -ne $OrderSyncResult) {
        foreach ($orderNo in @($OrderSyncResult.changed_order_nos) + @($OrderSyncResult.new_item_order_nos) + @($OrderSyncResult.refund_orders)) {
            if ($orderNo) { $null = $targets.Add([string]$orderNo) }
        }
        foreach ($repair in @($OrderSyncResult.intervention_repairs)) {
            if ($repair.order_no) { $null = $targets.Add([string]$repair.order_no) }
        }
    }
    if ($null -ne $GiftSyncResult) {
        foreach ($orderNo in @($GiftSyncResult.matched_orders) + @($GiftSyncResult.cancelled_orders)) {
            if ($orderNo) { $null = $targets.Add([string]$orderNo) }
        }
    }
    return @($targets | Sort-Object)
}

function Get-TargetedMonthKeys($OrderSyncResult, [string[]]$OrderNumbers, [bool]$IncludeTargetMonth = $false) {
    $months = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($monthKey in @($OrderSyncResult.affected_months)) {
        if ($monthKey -match '^20\d{2}-(?:0[1-9]|1[0-2])$') { $null = $months.Add([string]$monthKey) }
    }
    if (@($OrderNumbers).Count -gt 0) {
        $targetSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($orderNo in $OrderNumbers) { if ($orderNo) { $null = $targetSet.Add([string]$orderNo) } }
        foreach ($row in (Get-SheetRows '订单汇总' 'A2:C2001')) {
            $orderNo = Get-CellValue $row 2
            if (-not $orderNo -or -not $targetSet.Contains($orderNo)) { continue }
            $date = Convert-ToDateValue (Get-CellValue $row 0)
            if ($null -ne $date) { $null = $months.Add($date.ToString('yyyy-MM')) }
        }
    }
    if ($IncludeTargetMonth) { $null = $months.Add($Date.ToString('yyyy-MM')) }
    return @($months | Sort-Object)
}

function Get-CurrentUserOpenId {
    try {
        $status = Get-LarkAuthStatus
        $openId = $status.identities.user.openId
        if (-not $openId) { $openId = $status.identities.user.open_id }
        if ($openId) {
            Save-LarkUserIdentity $status
            return [string]$openId
        }
    } catch {}
    $cachedOpenId = Get-CachedLarkUserOpenId
    if ($cachedOpenId) { return $cachedOpenId }
    throw '无法取得飞书通知收件人；当前授权和本地身份缓存均不可用'
}

function Test-SyncPreflight {
    if ($summaryOnlyNoSync) {
        # The actual schema and ledger reads below verify Feishu connectivity.
        return [pscustomobject]@{mode='summary_only'}
    }
    foreach ($requiredCommand in @('node','curl.exe')) {
        if (-not (Get-Command $requiredCommand -ErrorAction SilentlyContinue)) { throw "同步依赖缺失：$requiredCommand" }
    }
    foreach ($requiredFile in @($orderScript,$inventoryScript,$ledgerScript,$costScript,$giftReconcileScript,$webAccessCheck,$metaPath,$ledgerMetaPath)) {
        if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) { throw "同步文件缺失：$(Split-Path $requiredFile -Leaf)" }
    }
    $inventoryDrive = [System.IO.DriveInfo]::new('D')
    if ($inventoryDrive.IsReady -and $inventoryDrive.AvailableFreeSpace -lt 200MB) { throw 'D盘可用空间不足200MB，暂停库存下载以避免损坏文件' }
    $stateStoragePath = $stateRoot
    $stateItem = Get-Item -LiteralPath $stateRoot -Force -ErrorAction SilentlyContinue
    if ($null -ne $stateItem -and $stateItem.LinkType -in @('Junction','SymbolicLink') -and $stateItem.Target) {
        $stateStoragePath = [string]@($stateItem.Target)[0]
    }
    $stateDriveRoot = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($stateStoragePath))
    $stateDrive = [System.IO.DriveInfo]::new($stateDriveRoot)
    if (-not $stateDrive.IsReady -or $stateDrive.AvailableFreeSpace -lt 1GB) {
        throw "经营事务状态盘 $stateDriveRoot 可用空间不足1GB，已在写入飞书前停止同步"
    }
    $auth = $null
    $authError = $null
    # Read first: the normal API client owns refresh. Metadata/status is not an
    # additional network verification and must never trigger a second refresh.
    try {
        $null = Invoke-LarkJson {
            & $larkCliCommand sheets +cells-get --as user --spreadsheet-token $spreadsheetToken --sheet-name '驾驶舱' --range 'A1:A1' --include value --max-chars 2000 --format json
        } '飞书最小只读探针失败' 2
    } catch {
        try { $auth = Get-LarkAuthStatus } catch { $authError = 'metadata_unavailable' }
        $userStatus = if ($null -ne $auth) { [string]$auth.identities.user.status } else { 'unknown' }
        $tokenStatus = if ($null -ne $auth) { [string]$auth.identities.user.tokenStatus } else { 'unknown' }
        $expiresAt = if ($null -ne $auth) { [string]$auth.identities.user.expiresAt } else { 'unknown' }
        $authDetail = if ($authError) { $authError } else { 'none' }
        throw "飞书用户凭据暂时不可用：user_status=$userStatus；token_status=$tokenStatus；expires_at=$expiresAt；read_probe=$($_.Exception.Message)；auth_status=$authDetail"
    }
    # 只读请求会在需要时刷新用户凭据；再次读取，记录刷新后的真实状态。
    try { $auth = Get-LarkAuthStatus } catch {}
    if ($null -ne $auth) { Save-LarkUserIdentity $auth }
    return [pscustomobject]@{
        node = 'ready'
        curl = 'ready'
        lark_user = 'verified_by_sheet_read'
        lark_bot = if ($null -ne $auth) { [string]$auth.identities.bot.status } else { 'unknown' }
        lark_cli = $larkCliCommand
        token_status = if ($null -ne $auth) { [string]$auth.identities.user.tokenStatus } else { 'unknown' }
        token_expires_at = if ($null -ne $auth) { [string]$auth.identities.user.expiresAt } else { 'unknown' }
        free_space_gb = [math]::Round($stateDrive.AvailableFreeSpace / 1GB, 2)
        state_drive = $stateDriveRoot
        state_free_space_gb = [math]::Round($stateDrive.AvailableFreeSpace / 1GB, 2)
        inventory_drive = $inventoryDrive.Name
        inventory_free_space_gb = [math]::Round($inventoryDrive.AvailableFreeSpace / 1GB, 2)
    }
}

function Convert-ToWindowsCommandLineArgument([string]$Value) {
    if ($null -eq $Value) { return '""' }
    if ($Value.Length -gt 0 -and $Value -notmatch '[\s"]') { return $Value }
    $builder = [System.Text.StringBuilder]::new()
    $null = $builder.Append('"')
    $backslashes = 0
    foreach ($character in $Value.ToCharArray()) {
        if ($character -eq '\') {
            $backslashes++
            continue
        }
        if ($character -eq '"') {
            $null = $builder.Append((('\' * ($backslashes * 2 + 1)) -join ''))
            $null = $builder.Append('"')
            $backslashes = 0
            continue
        }
        if ($backslashes -gt 0) { $null = $builder.Append((('\' * $backslashes) -join '')); $backslashes = 0 }
        $null = $builder.Append($character)
    }
    if ($backslashes -gt 0) { $null = $builder.Append((('\' * ($backslashes * 2)) -join '')) }
    $null = $builder.Append('"')
    return $builder.ToString()
}

function Invoke-LarkCliCaptured([string[]]$Arguments, [int]$MaxAttempts = 3) {
    $nodeCommand = (Get-Command node -ErrorAction Stop).Source
    $larkEntry = Join-Path $larkCliDirectory 'node_modules\@larksuite\cli\scripts\run.js'
    if (-not (Test-Path -LiteralPath $larkEntry)) { throw '找不到飞书 CLI Node 入口' }
    $lastResult = $null
    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
        $startInfo.FileName = $nodeCommand
        $startInfo.UseShellExecute = $false
        $startInfo.CreateNoWindow = $true
        $startInfo.RedirectStandardOutput = $true
        $startInfo.RedirectStandardError = $true
        $startInfo.StandardOutputEncoding = [System.Text.UTF8Encoding]::new($false)
        $startInfo.StandardErrorEncoding = [System.Text.UTF8Encoding]::new($false)
        $allArguments = @($larkEntry) + @($Arguments)
        if ($startInfo.PSObject.Properties.Name -contains 'ArgumentList') {
            foreach ($argument in $allArguments) { $startInfo.ArgumentList.Add([string]$argument) }
        } else {
            $startInfo.Arguments = (@($allArguments | ForEach-Object { Convert-ToWindowsCommandLineArgument ([string]$_) }) -join ' ')
        }
        $process = [System.Diagnostics.Process]::new()
        $process.StartInfo = $startInfo
        if (-not $process.Start()) { throw '无法启动飞书 CLI' }
        $stdout = $process.StandardOutput.ReadToEnd()
        $stderr = $process.StandardError.ReadToEnd()
        $process.WaitForExit()
        $lastResult = [pscustomobject]@{ exit_code=$process.ExitCode; stdout=$stdout; stderr=$stderr; attempts=$attempt }
        $validSuccess = $false
        if ($process.ExitCode -eq 0) {
            try { $validSuccess = [bool](($stdout | ConvertFrom-Json).ok) } catch { $validSuccess = $false }
        }
        if ($validSuccess) { return $lastResult }
        if ($attempt -lt $MaxAttempts) { Start-Sleep -Seconds ([math]::Min(8, $attempt * 2)) }
    }
    return $lastResult
}

function Send-FeishuMessage([string]$Text, $Card, [string]$IdempotencyKey) {
    if ($DryRun) {
        $previewFormat = if ($null -eq $Card) { 'text' } else { 'card' }
        return [pscustomobject]@{ sent = $false; dry_run = $true; format = $previewFormat }
    }
    $openId = Get-CurrentUserOpenId
    $cardError = $null
    if ($null -ne $Card) {
        $cardJson = $Card | ConvertTo-Json -Depth 30 -Compress
        $invocation = Invoke-LarkCliCaptured @('im','+messages-send','--as','bot','--user-id',$openId,'--msg-type','interactive','--content',$cardJson,'--idempotency-key',$IdempotencyKey,'--format','json')
        $raw = $invocation.stdout
        $cardExitCode = $invocation.exit_code
        try { $result = $raw | ConvertFrom-Json } catch { $result = $null }
        if ($cardExitCode -eq 0 -and $result.ok) {
            return [pscustomobject]@{ sent = $true; dry_run = $false; format = 'card' }
        }
        $cardError = if ($null -ne $result -and $result.error.message) { [string]$result.error.message } elseif ($invocation.stderr) { $invocation.stderr.Trim() } else { ($raw.Trim() -split "`r?`n" | Select-Object -First 3) -join ' ' }
    }

    $fallbackKey = if ($IdempotencyKey.Length -le 45) { "$IdempotencyKey-text" } else { $IdempotencyKey.Substring(0,45) + '-text' }
    $invocation = Invoke-LarkCliCaptured @('im','+messages-send','--as','bot','--user-id',$openId,'--text',$Text,'--idempotency-key',$fallbackKey,'--format','json')
    $raw = $invocation.stdout
    $fallbackExitCode = $invocation.exit_code
    if ($fallbackExitCode -ne 0) { throw "飞书私聊发送失败：$($raw.Trim())" }
    $result = $raw | ConvertFrom-Json
    if (-not $result.ok) { throw "飞书私聊发送失败：$($result.error.message)" }
    $messageFormat = if ($null -eq $Card) { 'text' } else { 'text-fallback' }
    return [pscustomobject]@{ sent = $true; dry_run = $false; format = $messageFormat; card_error = $cardError; message_id = [string]$result.data.message_id }
}

function Format-Money($Value) {
    $number = Convert-ToNumber $Value
    if ($null -eq $number) { return '待补' }
    return ('¥{0:N2}' -f $number)
}

function Format-DailyPromotion($Snapshot) {
    $details = $Snapshot.PSObject.Properties['daily_profit_details']
    if ($null -ne $details -and $null -ne $details.Value -and
        $null -ne $details.Value.PSObject.Properties['promotion_pending'] -and $details.Value.promotion_pending) {
        return '未确认（利润暂估）'
    }
    return Format-Money $Snapshot.today_promotion_expense
}

function Format-DailyProfitLabel($Snapshot) {
    $details = $Snapshot.PSObject.Properties['daily_profit_details']
    if ($null -eq $Snapshot.today_net_profit -or $null -eq $details -or $null -eq $details.Value -or
        @($Snapshot.pending_cost).Count -gt 0 -or @($Snapshot.pending_delivery).Count -gt 0 -or
        @($details.Value.pending_expenses).Count -gt 0 -or
        ($null -ne $details.Value.PSObject.Properties['promotion_pending'] -and $details.Value.promotion_pending)) {
        return '当天赚/亏（暂估）'
    }
    return '当天赚/亏'
}

function Build-Snapshot {
    $dashboardRows = Get-SheetRows '驾驶舱' 'A2:C19'
    $metrics = [ordered]@{}
    foreach ($row in $dashboardRows) {
        $name = Get-CellValue $row 1
        if ($name) { $metrics[$name] = Get-CellValue $row 2 }
    }
    # The visible dashboard can be switched to a historical month. Scheduled
    # notifications must still use the hidden current-month gross-profit cell.
    try {
        $systemDashboardRows = Get-SheetRows '驾驶舱' 'J1:J2'
        if (@($systemDashboardRows).Count -ge 2) {
            $systemGrossProfit = Get-CellValue $systemDashboardRows[1] 0
            if ($null -ne $systemGrossProfit -and [string]$systemGrossProfit -ne '') { $metrics['本月经营毛利'] = $systemGrossProfit }
        }
    } catch {}

    $orderRows = Get-SheetRows '订单汇总' 'A2:E2001'
    $todayRows = @($orderRows | Where-Object {
        $orderDate = Get-CellValue $_ 0
        $orderDate -and $orderDate.StartsWith($dateText)
    })
    $activeRows = @($todayRows | Where-Object { (Get-CellValue $_ 3) -ne '已取消' })
    $platformNaturalCount = @($activeRows | Where-Object { (Get-CellValue $_ 4) -eq '自然' }).Count
    $interventionCount = @($activeRows | Where-Object { (Get-CellValue $_ 4) -eq '干预' }).Count
    $cancelledCount = @($todayRows | Where-Object { (Get-CellValue $_ 3) -eq '已取消' }).Count
    $offlineRows = Get-SheetRows '线下订单' 'A2:J1001'
    $offlineCount = @($offlineRows | Where-Object {
        (Test-RowDate (Get-CellValue $_ 0) $Date) -and (Get-CellValue $_ 2)
    }).Count
    $naturalCount = $platformNaturalCount + $offlineCount

    $pendingDelivery = [Collections.Generic.List[object]]::new()
    # Owner policy: absent/zero delivery charges are self delivery by default,
    # not business items awaiting confirmation. Real monetary conflicts are
    # still reported by the delivery sync; platform fees/costs remain separate.

    $pendingCost = [Collections.Generic.List[object]]::new()
    $incomeSheet = "$($Date.Month)月收入"
    foreach ($row in (Get-LedgerRows $incomeSheet 'A2:K1001')) {
        if (-not (Test-RowDate (Get-CellValue $row 2) $Date)) { continue }
        $orderNo = Get-CellValue $row 1
        if (-not $orderNo) { continue }
        $productCost = Convert-ToNumber (Get-CellValue $row 4)
        if ($null -eq $productCost) {
            $pendingCost.Add([pscustomobject]@{
                daily_order_no = Get-CellValue $row 0
                order_no = $orderNo
                sold_goods = Get-CellValue $row 7
                note = Get-CellValue $row 10
            })
        }
    }

    $interventionSales = @{}
    $windowStart = $Date.Date.AddDays(-29)
    $itemRows = Get-SheetRows '订单商品' 'A2:I4001'
    foreach ($row in $itemRows) {
        $rowDateText = Get-CellValue $row 0
        $rowStatus = Get-CellValue $row 3
        $rowType = Get-CellValue $row 4
        $goodsCode = Get-CellValue $row 5
        if (-not $rowDateText -or -not $goodsCode -or $rowType -ne '干预' -or $rowStatus -eq '已取消') { continue }
        $rowDate = [datetime]::MinValue
        if (-not [datetime]::TryParseExact($rowDateText.Substring(0,10), 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$rowDate)) { continue }
        if ($rowDate.Date -lt $windowStart -or $rowDate.Date -gt $Date.Date) { continue }
        $quantity = Convert-ToNumber (Get-CellValue $row 8)
        if ($null -eq $quantity) { continue }
        if (-not $interventionSales.ContainsKey($goodsCode)) { $interventionSales[$goodsCode] = 0.0 }
        $interventionSales[$goodsCode] += $quantity
    }

    $inventoryRows = Get-SheetRows '库存快照' 'B2:M2000'
    $inventoryRecords = @()
    foreach ($row in $inventoryRows) {
        $code = Get-CellValue $row 0
        $name = Get-CellValue $row 1
        if (-not $code -and -not $name) { continue }
        $shelfCode = Get-CellValue $row 5
        $platformMonthlySales = Convert-ToNumber (Get-CellValue $row 3)
        $interventionQuantity = 0.0
        if ($code -and $interventionSales.ContainsKey($code)) { $interventionQuantity += $interventionSales[$code] }
        if ($shelfCode -and $shelfCode -ne $code -and $interventionSales.ContainsKey($shelfCode)) { $interventionQuantity += $interventionSales[$shelfCode] }
        $naturalMonthlySales = if ($null -eq $platformMonthlySales) { $null } else { [math]::Max([double]0.0, [double]$platformMonthlySales - [double]$interventionQuantity) }
        $inventoryRecords += [pscustomobject]@{
            code = $code
            name = $name
            shelf_code = $shelfCode
            stock = Convert-ToNumber (Get-CellValue $row 2)
            platform_monthly_sales = $platformMonthlySales
            intervention_sales_30d = $interventionQuantity
            natural_monthly_sales = $naturalMonthlySales
            status = Get-CellValue $row 4
            reminder = Get-CellValue $row 9
            restore_quantity = Convert-ToNumber (Get-CellValue $row 11)
            is_sample = [bool]($name -match '(?i)(试吃装|尝鲜装|试吃尝鲜|试用装|体验装)')
        }
    }
    $urgent = @($inventoryRecords | Where-Object {
        -not $_.is_sample -and $null -ne $_.stock -and $_.stock -le 1 -and $null -ne $_.natural_monthly_sales -and $_.natural_monthly_sales -ge 1
    } | Sort-Object @{Expression='natural_monthly_sales';Descending=$true}, @{Expression='stock';Descending=$false}, code)
    $excludedSamples = @($inventoryRecords | Where-Object {
        $_.is_sample -and $null -ne $_.stock -and $_.stock -le 1 -and $null -ne $_.natural_monthly_sales -and $_.natural_monthly_sales -ge 1
    })
    $restore = @($inventoryRecords | Where-Object { $null -ne $_.restore_quantity -and $_.restore_quantity -gt 0 } | Sort-Object @{Expression='restore_quantity';Descending=$true}, code)
    $expiringProducts = @()
    $expiryCutoff = $null
    if ($Mode -eq 'night') {
        $skuMasterRows = Get-SheetRows 'SKU成本主表' 'A2:Z3000'
        $expiringProducts = Get-ExpiringProductRecords $skuMasterRows $inventoryRecords $Date
        $expiryCutoff = $Date.Date.AddMonths(8).ToString('yyyy-MM-dd')
    }

    return [pscustomobject]@{
        metrics = $metrics
        today_total = $activeRows.Count + $offlineCount
        today_natural = $naturalCount
        today_platform_natural = $platformNaturalCount
        today_intervention = $interventionCount
        today_cancelled = $cancelledCount
        today_offline = $offlineCount
        pending_delivery = $pendingDelivery.ToArray()
        pending_cost = $pendingCost.ToArray()
        urgent_restock = $urgent
        restock_excluded_samples = $excludedSamples
        restore_inventory = $restore
        expiring_products = $expiringProducts
        expiry_cutoff = $expiryCutoff
    }
}

function Limit-Text([string]$Value, [int]$Length) {
    if (-not $Value) { return '' }
    if ($Value.Length -le $Length) { return $Value }
    return $Value.Substring(0, $Length - 1) + '…'
}

function Get-LarkSyncFailureKind([string]$Reason) {
    if ($Reason -match 'token_missing|need_user_authorization|飞书用户凭据暂时不可用：user_status=missing|(?:飞书|lark).*(?:refresh.*(?:expired|missing)|not_authorized)') { return 'user-authorization' }
    if ($Reason -match '飞书用户凭据暂时不可用|飞书最小只读探针失败') { return 'read-unavailable' }
    return ''
}

function Format-SyncFailureReason([string]$Reason) {
    switch (Get-LarkSyncFailureKind $Reason) {
        'user-authorization' {
            if ($Reason -match '回滚尚未完成|未恢复的经营事务|回滚写入失败') {
                return '飞书用户授权缺失，上次经营表写入尚未恢复。系统已暂停新的账务写入。'
            }
            return '后台读取不到飞书用户授权，本次同步未完成。'
        }
        'read-unavailable' { return '飞书经营表暂时无法读取，系统已停止本次同步，未将本次读取失败判为授权过期。' }
        default { return $Reason }
    }
}

function Get-FailureGuidance([string]$Reason) {
    switch (Get-LarkSyncFailureKind $Reason) {
        'user-authorization' { return '请重新完成飞书用户授权，不需要重新登录美团。授权恢复后，系统会先处理未恢复的账务事务，再继续同步。' }
        'read-unavailable' { return '系统会重试只读检查；若下一整点仍失败，请检查飞书授权及网络。' }
    }
    if ($Reason -match 'MEITUAN_CDP_AUTH_REQUIRED') { return '这是新的 Chrome 实例尚未完成 Allow，不是美团登录失效。系统已主动发起一次连接；请点击 Allow，或打开 chrome://inspect/#remote-debugging 允许当前实例。完成后看门狗会在 5 分钟内自动重连并补跑，不需要等下一整点。' }
    if ($Reason -match 'MEITUAN_STORE_CONTEXT_REQUIRED|MEITUAN_BOUND_PROFILE_UNAVAILABLE|MEITUAN_STORE_IDENTITY_UNVERIFIED') { return '系统只使用已绑定的 Chrome 资料“人员 1”。请打开该资料并确认进入“宠速星宠物用品店”后台；系统不会检查其他 Chrome 账户。' }
    if ($Reason -match 'CDP|remote debugging|远程调试') { return '请保持 Chrome 打开，并确认 chrome://inspect/#remote-debugging 中已允许远程调试。' }
    if ($Reason -match '登录|login|扫码') { return '请在 Chrome 中重新登录美团商家后台；登录后系统会在下一次计划任务自动重试。' }
    if ($Reason -match '库存导出|inventory export|create-export|导出弹窗|下载文件') { return '系统已完成多轮页面重开与重试；零点失败后还会在 00:20、00:40 自动补跑。' }
    if ($Reason -match '下载|XLSX|D盘|空间') { return '请检查网络和 D 盘空间；系统不会用损坏或未完成的文件覆盖上一份库存。' }
    if ($Reason -match 'refresh.*expired|refresh.*missing|重新.*授权|not_authorized') { return '飞书刷新凭据已经失效，需要重新完成一次飞书 CLI 用户授权。' }
    if ($Reason -match '飞书.*凭据|飞书.*授权|授权未就绪|auth|token') { return '系统会自动执行只读探针并阶梯重试；若连续到下一整点仍失败，再检查飞书 CLI 授权状态。' }
    if ($Reason -match '公式|表头|必要字段|容量') { return '这是数据结构或公式校验问题，系统已停止继续写入，避免带着错误数据生成日结。' }
    return '系统已保留分阶段运行记录；下一次计划任务会重新执行，连续失败时请查看失败卡片中的具体阶段。'
}

function Build-Card($Snapshot, [bool]$Succeeded, [string]$FailureReason = '') {
    $modeName = switch ($Mode) { 'midday' { '定时' }; 'reminder' { '补录提醒' }; 'night' { '日结' }; default { '手动' } }
    $timestamp = [datetime]::Now.ToString('yyyy-MM-dd HH:mm')
    if (-not $Succeeded) {
        return [ordered]@{
            schema = '2.0'
            config = [ordered]@{ width_mode = 'fill'; summary = [ordered]@{ content = '宠速星同步失败，需要检查' } }
            header = [ordered]@{
                title = [ordered]@{ tag = 'plain_text'; content = '宠速星｜同步失败' }
                subtitle = [ordered]@{ tag = 'plain_text'; content = $timestamp }
                template = 'red'
                icon = [ordered]@{ tag = 'standard_icon'; token = 'warning_outlined'; color = 'red' }
                text_tag_list = @([ordered]@{ tag = 'text_tag'; text = [ordered]@{ tag = 'plain_text'; content = '需要处理' }; color = 'red' })
            }
            body = [ordered]@{
                direction = 'vertical'
                padding = '12px 12px 20px 12px'
                vertical_spacing = '12px'
                elements = @(
                    [ordered]@{
                        tag = 'column_set'; flex_mode = 'none'
                        columns = @([ordered]@{
                            tag = 'column'; width = 'weighted'; weight = 1; background_style = 'red-50'; padding = '12px'; vertical_spacing = '4px'
                            elements = @(
                                [ordered]@{ tag = 'markdown'; content = '**同步未完成**' },
                                [ordered]@{ tag = 'markdown'; content = (Limit-Text (Format-SyncFailureReason $FailureReason) 260); text_size = 'normal' }
                            )
                        })
                    },
                    [ordered]@{ tag = 'markdown'; content = "$(Get-FailureGuidance $FailureReason)`n系统没有修改任何美团订单或库存。`n[打开经营驾驶舱]($($meta.workbook_url))"; text_size = 'notation' }
                )
            }
        }
    }

    $isNight = $Mode -eq 'night'
    $syncWarnings = @($Snapshot.sync_warnings)
    $hasWarnings = $syncWarnings.Count -gt 0
    $isOperationallyDegraded = [bool]$Snapshot.sync_degraded
    $focusValue = if ($isNight) { Format-Money $Snapshot.today_net_profit } else { Format-Money $Snapshot.metrics['本月经营毛利'] }
    $focusLabel = if ($isNight) { Format-DailyProfitLabel $Snapshot } else { '本月经营毛利（暂估）' }
    $profitNumber = if ($isNight) { Convert-ToNumber $Snapshot.today_net_profit } else { Convert-ToNumber $Snapshot.metrics['本月经营毛利'] }
    $profitColor = if ($null -ne $profitNumber -and $profitNumber -lt 0) { 'red' } else { 'green' }
    $profitBackground = if ($profitColor -eq 'red') { 'red-50' } else { 'green-50' }
    $elements = [Collections.Generic.List[object]]::new()
    $elements.Add([ordered]@{
        tag = 'column_set'; flex_mode = 'none'; horizontal_spacing = '12px'
        columns = @([ordered]@{
            tag = 'column'; width = 'weighted'; weight = 1; background_style = $profitBackground; padding = '12px'; vertical_spacing = '2px'
            elements = @(
                [ordered]@{ tag = 'markdown'; content = "## <font color='$profitColor'>$focusValue</font>"; text_align = 'center' },
                [ordered]@{ tag = 'markdown'; content = "<font color='grey'>$focusLabel</font>"; text_align = 'center'; text_size = 'notation' }
            )
        })
    })

    if ($isNight) {
        $elements.Add([ordered]@{ tag = 'markdown'; content = "**推广费**　$(Format-DailyPromotion $Snapshot)" })
        if ($null -ne $Snapshot.PSObject.Properties['daily_profit_details']) {
            $elements.Add([ordered]@{ tag = 'markdown'; content = (Format-DailyProfitDetails $Snapshot.daily_profit_details) })
        }
    }

    if ($hasWarnings) {
        $warningTitle = if ($isOperationallyDegraded) { '**本次同步已自动降级处理**' } else { '**本次同步完成，但有经营事项需要核对**' }
        $warningContent = "$warningTitle`n" + (($syncWarnings | ForEach-Object { "- $_" }) -join "`n")
        $elements.Add([ordered]@{
            tag = 'column_set'; flex_mode = 'none'
            columns = @([ordered]@{
                tag = 'column'; width = 'weighted'; weight = 1; background_style = 'orange-50'; padding = '12px'; vertical_spacing = '4px'
                elements = @([ordered]@{ tag = 'markdown'; content = $warningContent })
            })
        })
    }
    $elements.Add([ordered]@{
        tag = 'column_set'; flex_mode = 'none'; horizontal_spacing = '8px'
        columns = @(
            [ordered]@{ tag = 'column'; width = 'weighted'; weight = 1; background_style = 'grey-50'; padding = '8px'; vertical_spacing = '2px'; elements = @([ordered]@{ tag = 'markdown'; content = "## $($Snapshot.today_total)"; text_align = 'center' }, [ordered]@{ tag = 'markdown'; content = "<font color='grey'>有效订单</font>"; text_align = 'center'; text_size = 'notation' }) },
            [ordered]@{ tag = 'column'; width = 'weighted'; weight = 1; background_style = 'grey-50'; padding = '8px'; vertical_spacing = '2px'; elements = @([ordered]@{ tag = 'markdown'; content = "## $($Snapshot.today_natural)"; text_align = 'center' }, [ordered]@{ tag = 'markdown'; content = "<font color='grey'>真实单</font>"; text_align = 'center'; text_size = 'notation' }) },
            [ordered]@{ tag = 'column'; width = 'weighted'; weight = 1; background_style = 'grey-50'; padding = '8px'; vertical_spacing = '2px'; elements = @([ordered]@{ tag = 'markdown'; content = "## $($Snapshot.today_intervention)"; text_align = 'center' }, [ordered]@{ tag = 'markdown'; content = "<font color='grey'>干预单</font>"; text_align = 'center'; text_size = 'notation' }) },
            [ordered]@{ tag = 'column'; width = 'weighted'; weight = 1; background_style = 'grey-50'; padding = '8px'; vertical_spacing = '2px'; elements = @([ordered]@{ tag = 'markdown'; content = "## $($Snapshot.today_offline)"; text_align = 'center' }, [ordered]@{ tag = 'markdown'; content = "<font color='grey'>线下单</font>"; text_align = 'center'; text_size = 'notation' }) }
        )
    })

    if ($isNight -and (@($Snapshot.pending_cost).Count -gt 0 -or @($Snapshot.pending_delivery).Count -gt 0)) {
        $warningText = "**数据仍待补齐**"
        if (@($Snapshot.pending_cost).Count -gt 0) { $warningText += "`n货物成本待核对：$(@($Snapshot.pending_cost).Count) 单" }
        if (@($Snapshot.pending_delivery).Count -gt 0) { $warningText += "`n干预单配送费待确认：$(@($Snapshot.pending_delivery).Count) 单" }
        $warningText += "`n<font color='grey'>当天赚/亏目前是暂估值，补录后系统会重算原日期。</font>"
        $elements.Add([ordered]@{
            tag = 'column_set'; flex_mode = 'none'
            columns = @([ordered]@{
                tag = 'column'; width = 'weighted'; weight = 1; background_style = 'orange-50'; padding = '12px'; vertical_spacing = '4px'
                elements = @([ordered]@{ tag = 'markdown'; content = $warningText })
            })
        })
    }

    $urgentItems = @($Snapshot.urgent_restock | Select-Object -First 10)
    $elements.Add([ordered]@{ tag = 'markdown'; content = "**重点补货**　共 $(@($Snapshot.urgent_restock).Count) 个商品" })
    if ($urgentItems.Count -gt 0) {
        $tableRows = @()
        foreach ($item in $urgentItems) {
            $tableRows += [ordered]@{
                code = $(if ($item.code) { $item.code } else { '缺货号' })
                title = Limit-Text $item.name 42
                stock = [double]$item.stock
                natural_sales = [double]$item.natural_monthly_sales
            }
        }
        $elements.Add([ordered]@{
            tag = 'table'; page_size = [math]::Min(10, $tableRows.Count); row_height = 'auto'; row_max_height = '72px'; freeze_first_column = $true
            header_style = [ordered]@{ background_style = 'grey'; bold = $true; lines = 1 }
            columns = @(
                [ordered]@{ name = 'code'; display_name = '货号'; data_type = 'text'; width = '18%' },
                [ordered]@{ name = 'title'; display_name = '商品标题'; data_type = 'text'; width = '52%' },
                [ordered]@{ name = 'stock'; display_name = '库存'; data_type = 'number'; width = '12%'; horizontal_align = 'right'; format = [ordered]@{ precision = 0 } },
                [ordered]@{ name = 'natural_sales'; display_name = '自然月售'; data_type = 'number'; width = '18%'; horizontal_align = 'right'; format = [ordered]@{ precision = 0 } }
            )
            rows = $tableRows
        })
    } else {
        $elements.Add([ordered]@{ tag = 'markdown'; content = '<font color=''grey''>暂无符合规则的重点补货商品。</font>' })
    }

    if ($isNight) {
        $expiringItems = @($Snapshot.expiring_products | Select-Object -First 10)
        $elements.Add([ordered]@{ tag = 'markdown'; content = "**临期商品**　8个月内到期，共 $(@($Snapshot.expiring_products).Count) 个商品" })
        if ($expiringItems.Count -gt 0) {
            $expiryRows = @()
            foreach ($item in $expiringItems) {
                $expiryRows += [ordered]@{
                    code = $item.code
                    title = Limit-Text $item.title 34
                    stock = $(if ($null -eq $item.stock) { '待核对' } else { ('{0:0.##}' -f [double]$item.stock) })
                    expiry = $item.expiry_date
                    remaining = $item.remaining_text
                }
            }
            $elements.Add([ordered]@{
                tag = 'table'; page_size = [math]::Min(10, $expiryRows.Count); row_height = 'auto'; row_max_height = '72px'; freeze_first_column = $true
                header_style = [ordered]@{ background_style = 'grey'; bold = $true; lines = 1 }
                columns = @(
                    [ordered]@{ name = 'code'; display_name = '货号'; data_type = 'text'; width = '18%' },
                    [ordered]@{ name = 'title'; display_name = '商品标题'; data_type = 'text'; width = '35%' },
                    [ordered]@{ name = 'stock'; display_name = '库存'; data_type = 'text'; width = '12%'; horizontal_align = 'right' },
                    [ordered]@{ name = 'expiry'; display_name = '到期日'; data_type = 'text'; width = '20%' },
                    [ordered]@{ name = 'remaining'; display_name = '剩余'; data_type = 'text'; width = '15%' }
                )
                rows = $expiryRows
            })
        } else {
            $elements.Add([ordered]@{ tag = 'markdown'; content = '<font color=''grey''>未来8个月内暂无已登记的临期商品；未填写到期日期的商品不会进入提醒。</font>' })
        }
    }

    $footer = "**补货规则**　库存≤1，且自然月售估算≥1；试吃/尝鲜/试用/体验装不提醒`n<font color='grey'>自然月售估算 = 平台月售 − 近30天未取消干预销量，最低按0计。</font>"
    if (@($Snapshot.urgent_restock).Count -gt 10) { $footer += "`n其余 $(@($Snapshot.urgent_restock).Count - 10) 个请在驾驶舱查看。" }
    if (@($Snapshot.restock_excluded_samples).Count -gt 0) { $footer += "`n已自动排除 $(@($Snapshot.restock_excluded_samples).Count) 个试吃/尝鲜类商品。" }
    if (@($Snapshot.restore_inventory).Count -gt 0) { $footer += "`n**待恢复库存：$(@($Snapshot.restore_inventory).Count) 个货号**" }
    if ($isNight) {
        $footer += "`n**临期规则**　当前库存最早到期日≤$($Snapshot.expiry_cutoff)（日结日起8个自然月）；未登记日期的不提醒。"
        if (@($Snapshot.expiring_products).Count -gt 10) { $footer += "`n其余 $(@($Snapshot.expiring_products).Count - 10) 个临期商品请在 SKU 成本主表查看。" }
    }
    $footer += "`n取消单 $($Snapshot.today_cancelled)｜缺货 $($Snapshot.metrics['当前缺货SKU数'])｜低库存 $($Snapshot.metrics['当前低库存SKU数'])｜待核对 $($Snapshot.metrics['待核对数据数'])"
    $footer += "`n[打开经营驾驶舱]($($meta.workbook_url))"
    $elements.Add([ordered]@{ tag = 'markdown'; content = $footer; text_size = 'notation' })

    return [ordered]@{
        schema = '2.0'
        config = [ordered]@{
            width_mode = 'fill'; update_multi = $true; summary = [ordered]@{ content = $(if ($isNight) { "宠速星经营日结：$focusLabel $focusValue" } else { "宠速星${modeName}同步：本月经营毛利（暂估）$focusValue" }) }
            style = [ordered]@{
                color = [ordered]@{
                    'cus-primary' = [ordered]@{ light_mode = 'rgba(30,120,255,1)'; dark_mode = 'rgba(80,150,255,1)' }
                    'cus-muted' = [ordered]@{ light_mode = 'rgba(100,106,115,1)'; dark_mode = 'rgba(150,155,163,1)' }
                }
            }
        }
        header = [ordered]@{
            title = [ordered]@{ tag = 'plain_text'; content = $(if ($isNight) { "宠速星｜$($Date.Month)月$($Date.Day)日经营日结" } else { "宠速星｜${modeName}同步" }) }
            subtitle = [ordered]@{ tag = 'plain_text'; content = "$timestamp · 平台订单、线下订单与库存" }
            template = $(if ($hasWarnings) { 'orange' } else { $profitColor })
            icon = [ordered]@{ tag = 'standard_icon'; token = 'wiki-bitable_colorful' }
            text_tag_list = @([ordered]@{ tag = 'text_tag'; text = [ordered]@{ tag = 'plain_text'; content = $(if ($isOperationallyDegraded) { '已完成·有降级' } elseif ($hasWarnings) { '已完成·需核对' } else { '已完成' }) }; color = $(if ($hasWarnings) { 'orange' } else { $profitColor }) })
        }
        body = [ordered]@{ direction = 'vertical'; padding = '12px 12px 20px 12px'; vertical_spacing = '12px'; elements = $elements.ToArray() }
    }
}

function Get-TradeBillNotice {
    $shelf='C:/Users/55496/.codex/worktrees/xingban-shelf/pet-store-managment'
    if (!(Test-Path -LiteralPath (Join-Path $shelf 'outputs/checkout_store_retail01/daily_bill.json') -PathType Leaf)) { return }
    Push-Location -LiteralPath $shelf -ErrorAction Stop
    try {
        $raw=& node 'storefront/v2/checkout_retail_daily.mjs' 2>$null | Out-String
        if ($LASTEXITCODE -ne 0) { throw 'bill unavailable' }
        $report=$raw | ConvertFrom-Json -ErrorAction Stop
        if ($report.PSObject.Properties['off'] -and $report.off) { return }
        if ($null -eq $report.issues -or $null -eq $report.pending) { throw 'bill response' }
        $labels=@{missing='本店有交易但未取得账单';compare='交易明细有差异';orders='订单证据不完整';creating='微信仍在生成账单';original='跨日原单待核';expired='超过自动核对范围';format='账单格式或合计异常';checksum='账单校验失败'}
        $labels.receipt='本机对账回执异常'
        $parts=[Collections.Generic.List[string]]::new()
        foreach ($issue in @($report.issues | Select-Object -First 3)) {
            if ($issue.date -notmatch '^\d{4}-\d\d-\d\d$') { throw 'bill date' }
            $label=$labels[[string]$issue.stage]
            if (!$label) { $label='核对未完成' }
            $parts.Add("$($issue.date) $label")
        }
        $extra=[int]$report.pending+@($report.issues).Count-$parts.Count
        if ($extra -gt 0) { $parts.Add("另有 $extra 天待核") }
        if ($parts.Count) { return '⚠️ 微信交易账单：'+($parts -join '；')+'。请对照商户平台核查，未自动改账。' }
    } finally { Pop-Location }
}

function Build-Message($Snapshot, [bool]$Succeeded, [string]$FailureReason = '') {
    $modeName = switch ($Mode) { 'midday' { '定时' }; 'reminder' { '补录提醒' }; 'night' { '日结' }; default { '手动' } }
    if (-not $Succeeded) {
        return "【宠速星经营助手｜同步失败】`n时间：$([datetime]::Now.ToString('yyyy-MM-dd HH:mm'))`n原因：$(Format-SyncFailureReason $FailureReason)`n处理：$(Get-FailureGuidance $FailureReason)`n系统没有修改任何美团订单或库存。"
    }
    if ($Mode -eq 'reminder') {
        $lines = [Collections.Generic.List[string]]::new()
        $lines.Add("⏰ 23:00 日结前补录提醒")
        foreach ($field in @('stock_todo_notice','trade_bill_notice')) {
            if (($Snapshot -is [hashtable] -or $Snapshot.PSObject.Properties[$field]) -and $Snapshot.$field) {
                $lines.Add($Snapshot.$field)
            }
        }
        $lines.Add('')
        $lines.Add('距离 00:00 日结还有 1 小时，请检查今天是否都已告诉经营管家：')
        $lines.Add('')
        try{
            . (Join-Path $projectRoot 'agent\todo_store.ps1')
            $todoItems=@(Get-PetstarTodos $projectRoot)
            $lines.Add((Get-TodoReminderText $todoItems $dateText))
        }catch{
            $lines.Add('⚠️ 待办清单读取失败，请打开“待办事项”表核对；这不代表没有未完成事项。')
        }
        $lines.Add('')
        $lines.Add('1. 🚚 每一单配送费')
        $lines.Add('逐单确认配送费；自己送也要确认，按 0 元记录。')
        $lines.Add('')
        $lines.Add('2. 💸 其他支出')
        $lines.Add('补录采购付款、店铺杂费、平台外配送等当天实际支出。')
        $lines.Add('')
        $lines.Add('3. 📦 补货')
        $lines.Add('补录货号、数量和金额；录入后记得把平台库存调高。')
        $lines.Add('')
        $lines.Add('4. 🧾 干预单')
        $lines.Add('补录订单号、补单人和配送费；完成后记得恢复平台库存。')
        $lines.Add('')
        $lines.Add('5. 🛍️ 线下成单')
        $lines.Add('补录实收金额、售出 KW 和数量；完成后记得扣减平台库存。')
        $pendingDelivery = @($Snapshot.pending_delivery)
        $pendingCost = @($Snapshot.pending_cost)
        $lines.Add('')
        $lines.Add("🔎 系统检测到的待确认项")
        $lines.Add("配送费待确认：$($pendingDelivery.Count) 单")
        if ($pendingDelivery.Count -eq 0) {
            $lines.Add('✅ 暂未发现干预单配送费缺失。')
        } else {
            foreach ($item in @($pendingDelivery | Select-Object -First 12)) {
                $label = if ($item.daily_order_no) { $item.daily_order_no } else { '单号待同步' }
                $lines.Add("- $label｜$($item.order_no)")
            }
            $lines.Add('你可以直接说“这单我自己送”或“这单配送费 6.5 元”。')
        }
        $lines.Add('')
        $lines.Add("货物成本待核对：$($pendingCost.Count) 单")
        if ($pendingCost.Count -eq 0) {
            $lines.Add('✅ 今天自然单货物成本已齐。')
        } else {
            foreach ($item in @($pendingCost | Select-Object -First 12)) {
                $label = if ($item.daily_order_no) { $item.daily_order_no } else { '单号待同步' }
                $detail = if ($item.note) { $item.note } else { $item.sold_goods }
                $lines.Add("- $label｜$($item.order_no)｜$((Limit-Text $detail 70))")
            }
            $lines.Add('⚠️ 这些订单不补齐成本，00:00 的赚/亏只能是暂估值。')
        }
        return ($lines -join "`n")
    }
    if ($Mode -eq 'night') {
        $dayLabel = "$($Date.Month)月$($Date.Day)日"
        $profitText = if ($null -eq $Snapshot.today_net_profit) { '待核对' } else { ('¥{0:N2}' -f [double]$Snapshot.today_net_profit) }
        $allUrgentItems = @($Snapshot.urgent_restock)
        $urgentItems = @($allUrgentItems | Select-Object -First 8)
        $lines = [Collections.Generic.List[string]]::new()
        $lines.Add("📊 $dayLabel 经营日结")
        $lines.Add('')
        $lines.Add("🧾 有效订单：$($Snapshot.today_total) 单")
        $lines.Add("真实单 $($Snapshot.today_natural)｜干预单 $($Snapshot.today_intervention)｜取消单 $($Snapshot.today_cancelled)｜线下单 $($Snapshot.today_offline)")
        $lines.Add('')
        $lines.Add("💰 $(Format-DailyProfitLabel $Snapshot)：$profitText")
        $lines.Add("📣 推广费：$(Format-DailyPromotion $Snapshot)")
        if ($null -ne $Snapshot.PSObject.Properties['daily_profit_details']) {
            $lines.Add('')
            $lines.Add((Format-DailyProfitDetails $Snapshot.daily_profit_details))
        }
        if (@($Snapshot.sync_warnings).Count -gt 0) {
            $lines.Add('')
            $warningHeading = if ([bool]$Snapshot.sync_degraded) { '⚠️ 本次同步已自动降级处理：' } else { '⚠️ 经营事项提醒：' }
            $lines.Add($warningHeading)
            foreach ($warning in @($Snapshot.sync_warnings)) { $lines.Add("- $warning") }
        }
        $pendingCost = @($Snapshot.pending_cost)
        $pendingDelivery = @($Snapshot.pending_delivery)
        if ($pendingCost.Count -gt 0) {
            $lines.Add("🚨 强烈提醒：仍有 $($pendingCost.Count) 单货物成本待核对，上述金额不是最终结果！")
            foreach ($item in @($pendingCost | Select-Object -First 8)) {
                $detail = if ($item.note) { $item.note } else { '' }
                $lines.Add("- $($item.daily_order_no)｜$($item.order_no)$(if ($detail) { "｜$((Limit-Text $detail 60))" } else { '' })")
            }
        }
        if ($pendingDelivery.Count -gt 0) {
            $lines.Add("⚠️ 仍有 $($pendingDelivery.Count) 笔干预单配送费待确认，暂估赚/亏可能偏高。")
            foreach ($item in @($pendingDelivery | Select-Object -First 8)) { $lines.Add("- $($item.daily_order_no)｜$($item.order_no)") }
        }
        $lines.Add('')
        $lines.Add("🚨 紧急补货：$($allUrgentItems.Count) 款")
        if ($urgentItems.Count -eq 0) {
            $lines.Add('✅ 目前没有符合规则的紧急补货商品。')
        } else {
            foreach ($item in $urgentItems) {
                $code = if ($item.code) { $item.code } elseif ($item.shelf_code) { $item.shelf_code } else { '缺货号' }
                $title = Limit-Text $item.name 24
                $stock = if ($null -eq $item.stock) { '待核对' } else { ('{0:N0}' -f [double]$item.stock) }
                $lines.Add("- $code｜$title｜库存 $stock")
            }
            if ($allUrgentItems.Count -gt $urgentItems.Count) { $lines.Add("另有 $($allUrgentItems.Count - $urgentItems.Count) 款请在驾驶舱查看。") }
        }
        $allExpiringItems = @($Snapshot.expiring_products)
        $expiringItems = @($allExpiringItems | Select-Object -First 8)
        $lines.Add('')
        $lines.Add("⏳ 临期商品：$($allExpiringItems.Count) 款（未来8个月内到期）")
        if ($expiringItems.Count -eq 0) {
            $lines.Add('✅ 暂无已登记的临期商品；未填写到期日期的商品不会进入提醒。')
        } else {
            foreach ($item in $expiringItems) {
                $title = Limit-Text $item.title 22
                $stock = if ($null -eq $item.stock) { '待核对' } else { ('{0:0.##}' -f [double]$item.stock) }
                $lines.Add("- $($item.code)｜$title｜库存 $stock｜到期 $($item.expiry_date)｜$($item.remaining_text)")
            }
            if ($allExpiringItems.Count -gt $expiringItems.Count) { $lines.Add("另有 $($allExpiringItems.Count - $expiringItems.Count) 款请在 SKU 成本主表查看。") }
        }
        return ($lines -join "`n")
    }
    $lines = [Collections.Generic.List[string]]::new()
    $lines.Add("【宠速星经营助手｜${modeName}同步完成】")
    $lines.Add("本月经营毛利（暂估）：$(Format-Money $Snapshot.metrics['本月经营毛利'])")
    $lines.Add("今日订单：自然 $($Snapshot.today_natural) / 干预 $($Snapshot.today_intervention) / 取消 $($Snapshot.today_cancelled)")
    $lines.Add("重点补货：$(@($Snapshot.urgent_restock).Count) 个（库存≤1且自然月售估算≥1）")
    foreach ($item in @($Snapshot.urgent_restock | Select-Object -First 10)) {
        $lines.Add("- $($item.code)｜$((Limit-Text $item.name 30))｜库存 $($item.stock)｜自然月售估算 $($item.natural_monthly_sales)")
    }
    if (@($Snapshot.restore_inventory).Count -gt 0) { $lines.Add("待恢复库存：$(@($Snapshot.restore_inventory).Count) 个货号") }
    $lines.Add("驾驶舱：$($meta.workbook_url)")
    return ($lines -join "`n")
}

$orderResult = $null
$inventoryResult = $null
$ledgerResult = $null
$costResult = $null
$giftReconcileResult = $null
$preflightResult = $null
$promotionCapture = $null
$promotionCaptureError = $null
$integrityAuditResult = $null
$useNoChangeFastPath = $false
$useIncrementalChangePath = $false
$deliveryFeeResult = $null
$deliveryOnlyChange = $false
$executionPath = 'full'
$executionPathReason = $null
$syncWarnings = [Collections.Generic.List[string]]::new()
$deliveryConflicts = [Collections.Generic.List[object]]::new()
$operationalDegraded = $false
$nightRecoveryRequired = $false
$summaryOnlyNoSync = [bool]$SkipSync -and -not [bool]$FullRebuild
try {
    # Keep only the finance per-day export claim.
    $inventoryArgs = @{ SnapshotDate = $Date }
    if ($Mode -eq 'night' -and -not $SkipSync -and -not $SkipInventory -and -not $DryRun -and
        $Date.Date -eq [datetime]::Today.AddDays(-1)) {
        $inventoryArgs.ShareNightExport = $true
    }
    $stage = Invoke-WithRetry 'preflight' { Test-SyncPreflight } 5
    $preflightResult = $stage.value
    # The schema read uses the Feishu user credential and can be the first
    # request after a PC has been offline long enough for that credential to
    # expire. Keep it after the read probe and inside the guarded retry path so
    # a refresh race cannot terminate the scheduled process before state and
    # failure notification are recorded.
    $stage = Invoke-WithRetry 'sku_schema' { Get-SkuMasterSchema -SpreadsheetToken $spreadsheetToken } 4
    $skuSchema = $stage.value
    try {
        $promotionCapture = Get-PromotionCaptureState
        if (-not $SkipSync -and $null -ne $promotionCapture) { Resolve-FailureNotification 'promotion-capture' }
    } catch {
        if ($Mode -ne 'night') { throw }
        # Promotion amounts have their own dated follow-up. Do not rerun a
        # successfully committed order/ledger close for this dependency alone.
        $promotionCaptureError = $_.Exception.Message
        $syncWarnings.Add("推广费未确认：$promotionCaptureError；利润暂估，后续单独核对推广费。")
    }
    if (-not $SkipSync) {
        $dependencyCheck = Invoke-WithRetry 'chrome_cdp' {
            $global:LASTEXITCODE = 0
            $output = @(& node $webAccessCheck 2>&1 | ForEach-Object { [string]$_ })
            if ($LASTEXITCODE -ne 0 -or -not ($output -match 'chrome: ok') -or -not ($output -match 'proxy: ready')) {
                throw "Chrome CDP 未连接：$(($output -join ' ').Trim())"
            }
            return ($output -join '; ')
        } 1
        # Browser availability is read-only. Never take the global finance lock
        # until Chrome is usable; otherwise an unavailable browser blocks owner-
        # confirmed writes even though this run cannot mutate valid data.
        Start-SyncFinanceTransaction
        if (-not $SkipOrders) {
            # Include yesterday in hourly reads so late orders can settle after
            # midnight. Writes remain limited to changed orders/months.
            $orderStartDate = if ($Mode -eq 'night') { $Date.AddDays(-7).ToString('yyyy-MM-dd') } else { $Date.AddDays(-1).ToString('yyyy-MM-dd') }
            $stage = Invoke-WithRetry 'order_sync' { Invoke-JsonPowerShellScript $orderScript @{ StartDate = $orderStartDate; EndDate = $dateText } } 3
            $orderResult = $stage.value
            # A successful authenticated order read resolves the persistent login incident.
            Resolve-FailureNotification 'meituan-auth'
            Resolve-FailureNotification 'meituan-context'
            Resolve-FailureNotification 'meituan-cdp-auth'
            if ([int]$orderResult.intervention_repair_count -gt 0 -and $Mode -eq 'night') {
                $repairText = @($orderResult.intervention_repairs | Select-Object -First 8 | ForEach-Object {
                    "$($_.order_no)（$(@($_.fields) -join '、')）"
                }) -join '；'
                $syncWarnings.Add("补单数据自动补救 $([int]$orderResult.intervention_repair_count) 单：$repairText。相关月份支出已随日结重新核对。")
            }
            if ([int]$orderResult.intervention_issue_count -gt 0) {
                $operationalDegraded = $true
                foreach ($issue in @($orderResult.intervention_issues | Select-Object -First 12)) {
                    $syncWarnings.Add("补单数据待处理：订单 $($issue.order_no) 缺少 $(@($issue.missing_fields) -join '、')。系统未把未知金额当作0元。")
                }
            }
            foreach ($pendingRefund in @($orderResult.pending_refund_details)) {
                if (-not (Get-RefundReturnNoticeKey $pendingRefund)) {
                    $syncWarnings.Add("退款识别待核对：订单 $($pendingRefund.order_no)（售后 $($pendingRefund.record_id)）商品或数量无法唯一定位，成本保留，不能自动入库。")
                }
            }
            foreach ($case in @($orderResult.refund_finance_pending | Where-Object { $_ })) {
                $operationalDegraded = $true
                $syncWarnings.Add("退款识别待核对：订单 $($case.order_no)（售后 $($case.record_id)）平台已完成退款，商家实际冲回待核对；本次未按顾客退款金额新增扣款，系统会继续复查。")
            }
            $refundNoticeAcknowledgements = @()
            try { $refundNoticeAcknowledgements = @(Read-RefundNoticeAcknowledgements $stateRoot) }
            catch { $syncWarnings.Add('退款提醒回执暂时读取失败；平台退款继续复查，未按回执隐藏任何提醒。') }
            foreach ($refundObservation in @($orderResult.refund_observation_details)) {
                if (Test-ResolvedCancelledRefundObservation $refundObservation) { continue }
                if (Test-AcknowledgedRefundRejection $refundObservation $refundNoticeAcknowledgements) { continue }
                $dailyLabel = if ($refundObservation.daily_order_no) { "美团$($refundObservation.daily_order_no)号单" } else { "订单 $($refundObservation.order_no)" }
                $statusText = if ($refundObservation.status_text) { [string]$refundObservation.status_text } else { '平台未返回可识别状态文字' }
                if (Get-RefundRejectionNoticeKey $refundObservation) {
                    $replyHint = if ($Silent) { '直接回复「处理好了，没有退款」' } else { '带上完整订单号回复「处理好了，没有退款」' }
                    $syncWarnings.Add("退款驳回待确认：$dailyLabel（$($refundObservation.order_no)）平台显示商家已驳回，未发现已完成退款，账上不扣。如果已经和客户协商好、确实未退款，$replyHint。")
                } elseif ([string]$refundObservation.state -eq 'pending') {
                    $syncWarnings.Add("退款状态观察：$dailyLabel（$($refundObservation.order_no)）售后 $($refundObservation.record_id) 还在处理中，未按这条申请扣款；暂不用操作，系统会继续复查。平台状态：$statusText。")
                } else {
                    $operationalDegraded = $true
                    $syncWarnings.Add("退款识别待核对：$dailyLabel（$($refundObservation.order_no)）售后 $($refundObservation.record_id) 显示「$statusText」，证据不足，本次未按这条观察结果改账；系统将继续核对。")
                }
            }
        }
        if (-not $SkipInventory) {
            try {
                $stage = Invoke-WithRetry 'inventory_sync' { Invoke-JsonPowerShellScript $inventoryScript $inventoryArgs } 2
                $inventoryResult = $stage.value
                if ([int]$inventoryResult.new_kw_count -gt 0) {
                    $syncWarnings.Add("发现 $([int]$inventoryResult.new_kw_count) 个新KW，已加入SKU成本主表并标记为缺少成本，请补充单位成本。")
                }
                if ($inventoryResult.degraded) {
                    $nightRecoveryRequired = $true
                    $operationalDegraded = $true
                    $syncWarnings.Add("库存导出未取得新文件，已使用最近一次有效文件；补货清单可能不是零点实时库存。")
                }
            } catch {
                # 无法证明失败发生在任何写入之前，因此禁止带着可能的半成品继续提交日结。
                # 准确性优先于“勉强发出一份旧库存日结”。外层事务会恢复全部已写范围。
                throw
            }
        }
    } elseif ($FullRebuild) {
        Start-SyncFinanceTransaction
    }

    # Fees are independently rechecked for EVERY target-day natural order,
    # before the no-change shortcut; zero/previously read is never a skip key.
    if (-not $SkipSync -and -not $SkipOrders -and $null -ne $orderResult) {
        $ordersChangedBeforeDelivery = [bool]$orderResult.data_changed
        try {
            $stage = Invoke-WithRetry 'delivery_fee_sync' {
                Invoke-JsonPowerShellScript $deliveryFeeScript @{Date=$dateText;ProjectRoot=$projectRoot;Apply=(-not [bool]$DryRun)}
            } 1
            $deliveryFeeResult = $stage.value
            if ($deliveryFeeResult.providers.maiyatian.ok -ne $true -or $deliveryFeeResult.providers.cyanclouds.ok -ne $true) {
                $nightRecoveryRequired = $true
                $operationalDegraded = $true
            }
            foreach ($decision in @($deliveryFeeResult.decisions)) {
                if ($decision.state -eq 'conflict') {
                    $evidenceKey = if ($decision.PSObject.Properties['conflict_key'] -and $decision.conflict_key -match '^[0-9a-f]{64}$') { $decision.conflict_key } else { Get-TextFingerprint $decision.reason }
                    $deliveryConflicts.Add([pscustomobject]@{ key="$($decision.order_no):$evidenceKey"; text="配送费待核对：订单 $($decision.order_no)｜$($decision.reason)。账上金额未改；请核对配送平台的实际扣款，不要按派送次数补录。" })
                }
            }
            if (@($deliveryFeeResult.changed_order_nos).Count -gt 0 -and -not $DryRun) {
                $deliveryOnlyChange = -not $ordersChangedBeforeDelivery
                $orderResult.data_changed = $true
                $orderResult.writes_skipped = $false
                $orderResult.change_details.summary = $true
                $orderResult.changed_order_nos = @(@($orderResult.changed_order_nos)+@($deliveryFeeResult.changed_order_nos)|Sort-Object -Unique)
                $orderResult.affected_months = @(@($orderResult.affected_months)+@($deliveryFeeResult.affected_months)|Sort-Object -Unique)
            }
        } catch {
            # Read failures are isolated; any failure after a fee write must
            # roll back the shared transaction, never commit partial updates.
            if ($_.Exception.Message -match 'DELIVERY_WRITE_FAILED:') { throw }
            $nightRecoveryRequired = $true
            $operationalDegraded = $true
            $syncWarnings.Add((Get-DeliveryFeeFailureWarning $_.Exception.Message))
        }
    }

    if ($summaryOnlyNoSync) {
        $giftReconcileResult = @{ skipped=$true; updated_cells=0; matched_orders=@(); cancelled_orders=@(); overdue_orders=@(); ambiguous_orders=@() }
    } else {
        if ($Mode -eq 'night') {
            $null = Invoke-WithRetry 'intervention_reconciliation' { Assert-TargetDateInterventionCoverage } 1
        }
        $stage = Invoke-WithRetry 'pending_gift_reconciliation' {
            Invoke-JsonPowerShellScript $giftReconcileScript @{ ProjectRoot=$projectRoot; GraceHours=24; DryRun=[bool]$DryRun }
        } 3
        $giftReconcileResult = $stage.value
    }
    foreach ($orderNo in @($giftReconcileResult.cancelled_orders)) {
        $syncWarnings.Add("赠品对应订单已取消：$orderNo；赠品成本未计入，请确认礼物是否实际送出。")
    }
    foreach ($orderNo in @($giftReconcileResult.overdue_orders)) {
        $syncWarnings.Add("赠品等待订单同步已超过24小时：$orderNo；请核对订单编号。")
    }
    foreach ($orderNo in @($giftReconcileResult.ambiguous_orders)) {
        $syncWarnings.Add("赠品订单匹配不唯一：$orderNo；系统未自动绑定。")
    }
    $useNoChangeFastPath = Test-UseNoChangeFastPath $Mode $orderResult $giftReconcileResult ([bool]$SkipSync) ([bool]$SkipOrders) ([bool]$FullRebuild)
    $useIncrementalChangePath = Test-UseIncrementalChangePath $Mode $orderResult $giftReconcileResult ([bool]$SkipSync) ([bool]$SkipOrders) ([bool]$FullRebuild)
    $targetedOrderNumbers = @(Get-TargetedOrderNumbers $orderResult $giftReconcileResult)
    $targetedMonthKeys = @(Get-TargetedMonthKeys $orderResult $targetedOrderNumbers ($Mode -eq 'night'))
    if ($targetedMonthKeys.Count -eq 0) { $targetedMonthKeys = @($Date.ToString('yyyy-MM')) }
    $includeRetail = $MiniRetail -and -not ($DryRun -or $SkipSync -or $SkipOrders -or $FullRebuild)
    $retailDelta = $null
    if ($includeRetail -and $useNoChangeFastPath) {
        # Never retry after a source write: a replay could mistake uncommitted rows for a no-op.
        $stage = Invoke-WithRetry 'mini_retail' { Invoke-DailyLedgerSync -IncludeMiniRetail } 1
        $retailDelta = $stage.value.mini_retail
        if ($null -eq $retailDelta.count) { throw '小程序增量结果不完整' }
        if ($retailDelta.count) {
            $ledgerResult = $stage.value
            $targetedMonthKeys = @($retailDelta.affected_months)
            if ($Mode -eq 'night') { $targetedMonthKeys = @($targetedMonthKeys + $Date.ToString('yyyy-MM') | Sort-Object -Unique) }
            $useNoChangeFastPath = $false
        }
    }
    if ($FullRebuild) {
        $executionPath = 'full'
        $executionPathReason = '每周全历史审计发现系统性问题，或人工明确要求完整重建'
        $stage = Invoke-WithRetry 'cost_snapshot' { Invoke-CostSnapshotRebuild @() $false } 3
        $costResult = $stage.value
        $null = Invoke-WithRetry 'formula_verification' {
            Assert-FormulaRange '订单汇总' 'E2:E2001,K2:L2001'
            Assert-FormulaRange '订单商品' 'E2:E4001,K2:K4001,P2:P4001'
            Assert-FormulaRange '库存快照' 'H2:I2000,K2:K2000,M2:M2000'
            Assert-FormulaRange '补货记录' 'D2:E1001,G2:G1001,U2:U1001'
            Assert-FormulaRange '驾驶舱' 'C2:C19'
            return 'success'
        } 3
        $stage = Invoke-WithRetry 'daily_ledger' { Invoke-DailyLedgerSync @() } 3
        $ledgerResult = $stage.value
        $stage = Invoke-WithRetry 'integrity_audit' { Invoke-FinanceIntegrityAudit @() } 2
        $integrityAuditResult = $stage.value
    } elseif ($summaryOnlyNoSync) {
        $executionPath = 'summary_only'
        $executionPathReason = '仅重新读取并发送现有经营结果'
        foreach ($skippedStage in @('cost_snapshot','formula_verification','daily_ledger','integrity_audit')) {
            $stageTelemetry[$skippedStage] = [ordered]@{seconds=0.0;attempts=0;skipped=$true;reason='本次明确跳过同步'}
        }
    } elseif ($retailDelta.count) {
        $executionPath = 'targeted'
        $executionPathReason = '仅刷新小程序订单变化月份'
        $stage = Invoke-WithRetry 'integrity_audit' { Invoke-FinanceIntegrityAudit $targetedMonthKeys } 2
        $integrityAuditResult = $stage.value
    } elseif ($useNoChangeFastPath) {
        $executionPath = 'no_change'
        $executionPathReason = '订单与赠品数据无变化'
        foreach ($skippedStage in @('cost_snapshot','formula_verification','daily_ledger')) {
            $stageTelemetry[$skippedStage] = [ordered]@{seconds=0.0;attempts=0;skipped=$true;reason='订单与赠品数据无变化'}
        }
        if ($Mode -eq 'night') {
            # 每日只审计目标月份。发现派生账表不一致时，仅重建该月，不升级为全历史重建。
            try {
                $stage = Invoke-WithRetry 'integrity_audit' { Invoke-FinanceIntegrityAudit $targetedMonthKeys } 1
                $integrityAuditResult = $stage.value
            } catch {
                $syncWarnings.Add("本月账表审计发现不一致，已仅刷新 $($targetedMonthKeys -join '、') 后重新核对。")
                $stage = Invoke-WithRetry 'daily_ledger' { Invoke-DailyLedgerSync $targetedMonthKeys } 2
                $ledgerResult = $stage.value
                $stage = Invoke-WithRetry 'integrity_audit' { Invoke-FinanceIntegrityAudit $targetedMonthKeys } 2
                $integrityAuditResult = $stage.value
                $executionPath = 'targeted_repair'
                $executionPathReason = "日结只修复异常月份：$($targetedMonthKeys -join '、')"
                $useNoChangeFastPath = $false
            }
        } else {
            $stageTelemetry['integrity_audit'] = [ordered]@{seconds=0.0;attempts=0;skipped=$true;reason='白天无变化轻量同步'}
        }
    } elseif ($useIncrementalChangePath) {
        $executionPath = 'targeted'
        $executionPathReason = "只处理变化订单及相关月份：$($targetedMonthKeys -join '、')"
        if ($targetedOrderNumbers.Count -gt 0 -and -not ($deliveryOnlyChange -and [int]$giftReconcileResult.updated_cells -eq 0)) {
            $stage = Invoke-WithRetry 'cost_snapshot' { Invoke-CostSnapshotRebuild $targetedOrderNumbers $true } 3
            $costResult = $stage.value
        } else {
            $stageTelemetry['cost_snapshot'] = [ordered]@{seconds=0.0;attempts=0;skipped=$true;reason='变化不涉及订单成本'}
        }
        $null = Invoke-WithRetry 'formula_verification' {
            Assert-FormulaRange '订单汇总' 'E2:E2001,K2:L2001'
            Assert-FormulaRange '订单商品' 'E2:E4001,K2:K4001,P2:P4001'
            Assert-FormulaRange '库存快照' 'H2:I2000,K2:K2000,M2:M2000'
            Assert-FormulaRange '补货记录' 'D2:E1001,G2:G1001,U2:U1001'
            Assert-FormulaRange '驾驶舱' 'C2:C19'
            return 'success'
        } 3
        $attempts = if ($includeRetail) { 1 } else { 3 }
        $stage = Invoke-WithRetry 'daily_ledger' { Invoke-DailyLedgerSync $targetedMonthKeys -IncludeMiniRetail:$includeRetail } $attempts
        $ledgerResult = $stage.value
        if ($includeRetail) {
            $retailDelta = $ledgerResult.mini_retail
            if ($null -eq $retailDelta.count) { throw '小程序增量结果不完整' }
            $targetedMonthKeys = @($targetedMonthKeys + @($retailDelta.affected_months) | Sort-Object -Unique)
        }
        $stage = Invoke-WithRetry 'integrity_audit' { Invoke-FinanceIntegrityAudit $targetedMonthKeys } 2
        $integrityAuditResult = $stage.value
    } else {
        throw '同步检测到变化，但无法确定受影响订单或月份；已停止本次写入并保留原账，不自动升级为全历史重建'
    }
    # 当日利润与推广费是账目提交条件；通知卡片中的库存、临期和提醒信息不是。
    # 先完成关键财务回读，避免纯通知读取故障把已通过完整性审计的整套账目回滚。
    $stage = Invoke-WithRetry 'daily_profit_readback' { Get-DailyNetProfit } 3
    foreach($pendingExpense in @($stage.value.pending_expenses)) { $syncWarnings.Add("费用待核对，利润暂估：$pendingExpense") }
    $dailyProfit = $stage.value
    $dailyProfit | Add-Member -NotePropertyName promotion_pending -NotePropertyValue ([bool]$promotionCaptureError)
    $priorDayReports = [Collections.Generic.List[object]]::new()
    if (-not $DryRun -and -not $SkipSync) {
        $pastDates = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($day in @($retailDelta.affected_dates)) {
            if ($day -and [string]$day -lt $dateText) { $null = $pastDates.Add([string]$day) }
        }
        if ($null -ne $orderResult -and $null -ne $orderResult.PSObject.Properties['affected_dates']) {
            foreach ($day in @($orderResult.affected_dates)) {
                if ($day -and [string]$day -lt $dateText) { $null = $pastDates.Add([string]$day) }
            }
        }
        foreach ($change in @($deliveryFeeResult.changed_orders)) {
            if ($change -and $change.date -and [string]$change.date -lt $dateText) { $null = $pastDates.Add([string]$change.date) }
        }
        foreach ($day in @($pastDates | Sort-Object)) {
            $stage = Invoke-WithRetry 'prior_day_profit_readback' { Get-DailyNetProfit ([datetime]$day) } 2
            if ([datetime]$day -ge $promotionAutomationStartDate) {
                $dayCapture = Read-PromotionState (Join-Path $stateRoot "promotion_expense\$day.json") $day
                $stage.value | Add-Member -NotePropertyName promotion_pending -NotePropertyValue (-not $dayCapture.ok)
            }
            $priorDayReports.Add([pscustomobject]@{date=$day;profit=$stage.value})
        }
    }

    if ($null -ne $promotionCapture) {
        $capturedAmount = [math]::Round([double]$promotionCapture.amount, 2)
        if ([math]::Abs([double]$dailyProfit.promotion_expense - $capturedAmount) -gt 0.01) {
            throw "推广费账表与抓取结果不一致：抓取 ¥$capturedAmount，$($Date.Month)月支出合计 ¥$($dailyProfit.promotion_expense)；已停止日结"
        }
    }

    # 所有财务写入、公式校验、完整性审计和关键金额回读均成功后立即提交。
    # 后续摘要或通知失败只报告后置异常，不得反向破坏已提交账目。
    Complete-SyncFinanceTransaction
    $stage = Invoke-WithRetry 'summary_readback' { Build-Snapshot } 3
    $snapshot = $stage.value
    $snapshot | Add-Member -NotePropertyName today_order_profit -NotePropertyValue $dailyProfit.order_profit
    $snapshot | Add-Member -NotePropertyName today_expense_total -NotePropertyValue $dailyProfit.expense_total
    $snapshot | Add-Member -NotePropertyName today_promotion_expense -NotePropertyValue $dailyProfit.promotion_expense
    $snapshot | Add-Member -NotePropertyName today_net_profit -NotePropertyValue $dailyProfit.net_profit
    $snapshot | Add-Member -NotePropertyName daily_profit_details -NotePropertyValue $dailyProfit
    foreach ($change in @($deliveryFeeResult.changed_orders)) {
        if ($null -ne $change -and $change.order_no -and $change.date -and [string]$change.date -lt $dateText) {
            $syncWarnings.Add("配送费已补录：$($change.date)订单 $($change.order_no)｜配送费 ¥$('{0:N2}' -f [double]$change.amount)，已更新原月份收入与利润，原日结暂估值应以更新后的账表为准。")
        }
    }
    if ($summaryOnlyNoSync -and $ForceResend) {
        $syncWarnings.Add('本次重发读取现有账表，未重新同步平台订单或库存。')
    }
    if ($Mode -eq 'night' -and -not $DryRun) {
        try {
            . (Join-Path $projectRoot 'agent/replenishment_watch.ps1')
            $observe = -not $SkipSync -and -not $SkipInventory -and $inventoryResult -and -not $inventoryResult.degraded -and
                $Date.Date -eq [datetime]::Today.AddDays(-1)
            $watchText = Invoke-ReplenishmentWatch $projectRoot $dateText -Observe:$observe -NewIds @($inventoryResult.new_sku_ids)
            if ($watchText) { $syncWarnings.Add([string]$watchText) }
        } catch {
            $syncWarnings.Add('疑似漏记补货检查未完成，未推进库存基线。请核对库存快照、补货记录和待办事项，下一次新库存同步将重试。')
        }
    }
    if ($includeRetail -and !$ForceResend -and !$Silent -and (
        ($Mode -eq 'reminder' -and $Date.Date -eq [datetime]::Today) -or
        ($Mode -eq 'night' -and $Date.Date -eq [datetime]::Today.AddDays(-1)))) {
        try {
            . (Join-Path $projectRoot 'agent/stock_todos.ps1')
            $stockNotice=Invoke-StockTodos $projectRoot $dateText
        } catch {
            $stockNotice='⚠️ 待扣库存未完整核对，请对照线下订单和已提货记录；已处理的勿重复扣。'
        }
        if ($stockNotice) {
            if ($Mode -eq 'night') { $syncWarnings.Add($stockNotice) }
            else { $snapshot | Add-Member -NotePropertyName stock_todo_notice -NotePropertyValue $stockNotice }
        }
    }
    if ($includeRetail -and !$ForceResend -and $Date.Date -eq [datetime]::Today -and
        [datetime]::Now.Hour -ge 11 -and (($Mode -eq 'midday' -and $Silent) -or ($Mode -eq 'reminder' -and !$Silent))) {
        try { $billNotice=Get-TradeBillNotice }
        catch { $billNotice='⚠️ 微信交易账单核对未完成，请检查私有服务与本机回执。未自动改账。' }
        if ($billNotice) {
            if ($Mode -eq 'reminder') { $snapshot | Add-Member -NotePropertyName trade_bill_notice -NotePropertyValue $billNotice }
            else { $syncWarnings.Add($billNotice) }
        }
    }
    $snapshot | Add-Member -NotePropertyName sync_warnings -NotePropertyValue @($syncWarnings)
    $snapshot | Add-Member -NotePropertyName sync_degraded -NotePropertyValue ([bool]$operationalDegraded)
    $message = Build-Message $snapshot $true
    $card = if ($Mode -eq 'reminder') { $null } else { Build-Card $snapshot $true }
    $key = if ($ForceResend) {
        "petstar-$($Date.ToString('yyyyMMdd'))-$Mode-resend-$([datetime]::Now.ToString('yyyyMMddHHmmss'))"
    } elseif ($Mode -eq 'manual') {
        "petstar-$($Date.ToString('yyyyMMdd'))-manual-$([datetime]::Now.ToString('HHmmss'))"
    } else {
        "petstar-$($Date.ToString('yyyyMMdd'))-$Mode"
    }
    $giftAlertResult = $null
    $giftAlerts = @($syncWarnings | Where-Object { $_ -match '^赠品' })
    if ($Silent -and $giftAlerts.Count -gt 0) {
        $alertText = "🎁 赠品记录需要处理`n" + ($giftAlerts -join "`n")
        $alertKey = "petstar-gift-alert-$($Date.ToString('yyyyMMdd'))"
        $alertStage = Invoke-WithRetry 'pending_gift_alert' { Send-FeishuMessage $alertText $null $alertKey } 2
        $giftAlertResult = $alertStage.value
    }
    $refundAlertResult = $null
    $refundReturnAlerts = @()
    if ($null -ne $orderResult -and -not $DryRun) {
        $sentReturns = @{}
        foreach ($notice in @(Read-RefundReturnNotices $stateRoot)) { $sentReturns[$notice.key] = $true }
        $unambiguousReturns = @($orderResult.pending_refund_details | Where-Object { Get-RefundReturnNoticeKey $_ } |
            Group-Object { "$($_.order_no)|$($_.record_id)|$($_.goods_code)" } | Where-Object Count -eq 1 | ForEach-Object { $_.Group[0] })
        $refundReturnAlerts = @(foreach ($item in @($unambiguousReturns | Where-Object { -not $sentReturns.ContainsKey((Get-RefundReturnNoticeKey $_)) } | Select-Object -First 4)) {
            $returnKey = Get-RefundReturnNoticeKey $item
            $receivedText = if ($item.return_state -eq 'received') { '美团已显示商家收货。' } else { '' }
            $choicesText = if ($item.return_state -eq 'received') { '「可售入库」或「退回报损」' } else { '「可售入库」「退回报损」或「未退货」' }
            $note = "↩️ 退货处置｜订单 $($item.order_no)｜$($item.goods_code)×$($item.quantity)`n$receivedText 请回复$choicesText，回复后直接登记，不需要再确认。多笔时请引用本条，或加上处理码 AF-$returnKey。"
            $stage = Invoke-WithRetry 'refund_return_notice' { Send-FeishuMessage $note $null "petstar-return-$returnKey" } 2
            Save-RefundReturnNotice $stateRoot $item $stage.value
            [pscustomobject]@{key=$returnKey;order_no=$item.order_no;record_id=$item.record_id;sent=$stage.value.sent}
        })
    }
    $refundAlerts = @($syncWarnings | Where-Object { $_ -match '^退款(?:驳回待确认|状态观察|识别待核对|待确认)：' })
    if ($Silent -and $refundAlerts.Count -gt 0) {
        $receiptPath = Join-Path $stateRoot 'refund_observation_receipts.json'
        $seen = @()
        if (Test-Path -LiteralPath $receiptPath) { $seen = @((Get-Content -LiteralPath $receiptPath -Raw -Encoding UTF8 | ConvertFrom-Json).keys) }
        $newWarnings = @($refundAlerts | Select-Object -Unique | Where-Object { (Get-TextFingerprint $_) -notin $seen } | Select-Object -First 12)
        if ($newWarnings.Count) {
            $refundAlertText = "↩️ 退款状态更新`n" + ($newWarnings -join "`n")
            $refundAlertKey = "petstar-refund-$(Get-TextFingerprint ($newWarnings -join '|'))"
            $alertStage = Invoke-WithRetry 'refund_observation_alert' { Send-FeishuMessage $refundAlertText $null $refundAlertKey } 2
            $refundAlertResult = $alertStage.value
            if ($refundAlertResult.sent -and -not $refundAlertResult.dry_run) {
                $seen += @($newWarnings | ForEach-Object { Get-TextFingerprint $_ })
                Write-FinanceJournalAtomically $receiptPath (@{keys=$seen} | ConvertTo-Json -Compress)
            }
        }
    }
    $deliveryAlertResult = $null
    $deliveryConflictsToSend = @()
    $deliveryReceiptsError = $null
    if ($deliveryConflicts.Count -gt 0) {
        try {
            $deliveryReceipts = Read-DeliveryAlertReceipts $deliveryAlertReceiptsPath
            $deliveryConflictsToSend = @(Get-NewDeliveryConflicts $deliveryConflicts $deliveryReceipts | Sort-Object key | Select-Object -First 12)
        } catch { $deliveryReceiptsError = '无法读取配送费提醒去重记录，暂缓逐单提醒；未影响账目和后台复查' }
    }
    $deliveryAlerts = @($deliveryConflictsToSend | ForEach-Object { $_.text })
    if ($Silent -and $deliveryAlerts.Count -lt 12) {
        $deliveryAlerts += @($syncWarnings | Where-Object { $_ -match '^配送费已补录：' } | Select-Object -First (12 - $deliveryAlerts.Count))
    }
    if ($deliveryAlerts.Count -gt 0) {
        $deliveryAlertText = "🚚 配送费核对与补录`n" + ($deliveryAlerts -join "`n")
        $deliveryAlertKey = "petstar-delivery-alert-$(Get-TextFingerprint ((@($deliveryConflictsToSend | ForEach-Object { $_.key }) + $deliveryAlerts) -join '|'))"
        $alertStage = Invoke-WithRetry 'delivery_fee_alert' { Send-FeishuMessage $deliveryAlertText $null $deliveryAlertKey } 2
        $deliveryAlertResult = $alertStage.value
        if ($deliveryConflictsToSend.Count -gt 0) {
            try { Save-DeliveryAlertReceipts $deliveryAlertReceiptsPath $deliveryReceipts $deliveryConflictsToSend $deliveryAlertResult }
            catch { $deliveryReceiptsError = '配送费提醒已发送，但未保存去重记录；未影响账目' }
        }
    }
    $priorDayNotifications = @()
    foreach ($report in $priorDayReports) {
        $correctionText = Format-CrossDayCorrection $report.date $report.profit
        $correctionKey = "petstar-day-correction-$(Get-TextFingerprint $correctionText)"
        $correctionStage = Invoke-WithRetry 'prior_day_correction' { Send-FeishuMessage $correctionText $null $correctionKey } 2
        $priorDayNotifications += [pscustomobject]@{date=$report.date;profit=$report.profit;notification=$correctionStage.value}
    }
    $sendResult = if ($Silent) {
        [pscustomobject]@{ sent = $false; dry_run = [bool]$DryRun; format = 'silent' }
    } else {
        $stage = Invoke-WithRetry 'notification' { Send-FeishuMessage $message $card $key } 2
        $stage.value
    }
    $promotionFollowup = $null
    if ($Mode -eq 'midday' -and $Date.Date -eq [datetime]::Today -and -not $DryRun -and -not $SkipSync) {
        try { $promotionFollowup = Invoke-PromotionFollowup }
        catch { $promotionFollowup = [ordered]@{status='retry_required';error=$_.Exception.Message} }
    }
    $result = [ordered]@{
        ok = $true
        degraded = [bool]$operationalDegraded
        recovery_required = [bool]$nightRecoveryRequired
        sync_skipped = [bool]$SkipSync
        orders_skipped = [bool]$SkipOrders
        inventory_skipped = [bool]$SkipInventory
        prior_day_corrections = @($priorDayNotifications)
        promotion_followup = $promotionFollowup
        date = $dateText
        mode = $Mode
        fast_path = [ordered]@{
            used = [bool]$useNoChangeFastPath
            reason = if ($useNoChangeFastPath) { '订单与赠品数据无变化；白天直接结束，00:00 仅执行本月只读审计' } else { $null }
            skipped_stages = if ($useNoChangeFastPath) { @('cost_snapshot','formula_verification','daily_ledger') } else { @() }
        }
        execution_path = [ordered]@{
            type = $executionPath
            reason = $executionPathReason
            full_rebuild_requested = [bool]$FullRebuild
            ledger_scope = if ($FullRebuild) { 'all_months' } elseif ($null -ne $ledgerResult) { @($targetedMonthKeys) } else { 'skipped' }
        }
        sent = [bool]$sendResult.sent
        dry_run = [bool]$sendResult.dry_run
        preflight = $preflightResult
        order_sync = $orderResult
        delivery_fee_sync = $deliveryFeeResult
        delivery_fee_alert = $deliveryAlertResult
        delivery_fee_alert_receipt_error = $deliveryReceiptsError
        inventory_sync = $inventoryResult
        pending_gift_reconciliation = $giftReconcileResult
        pending_gift_alert = $giftAlertResult
        refund_observation_alert = $refundAlertResult
        refund_return_alerts = $refundReturnAlerts
        promotion_capture = if ($null -ne $promotionCapture) { [ordered]@{ok=$true;date=$promotionCapture.date;amount=$promotionCapture.amount} } elseif ($promotionCaptureError) { [ordered]@{ok=$false;date=$dateText;error=$promotionCaptureError;order_sync_continued=$true} } else { $null }
        cost_snapshot_rebuild = $costResult
        daily_ledger_sync = $ledgerResult
        integrity_audit = $integrityAuditResult
        today_orders = [ordered]@{ total=$snapshot.today_total; natural=$snapshot.today_natural; platform_natural=$snapshot.today_platform_natural; intervention=$snapshot.today_intervention; cancelled=$snapshot.today_cancelled; offline=$snapshot.today_offline }
        today_profit = [ordered]@{ order_profit=$snapshot.today_order_profit; expenses=$snapshot.today_expense_total; promotion_expense=$snapshot.today_promotion_expense; net_profit=$snapshot.today_net_profit }
        estimated_order_gross_profit = Convert-ToNumber $snapshot.metrics['本月经营毛利']
        urgent_restock_count = @($snapshot.urgent_restock).Count
        expiring_product_count = @($snapshot.expiring_products).Count
        expiry_cutoff = $snapshot.expiry_cutoff
        restore_inventory_count = @($snapshot.restore_inventory).Count
        pending_delivery_count = @($snapshot.pending_delivery).Count
        pending_cost_count = @($snapshot.pending_cost).Count
        formula_verification = if ($summaryOnlyNoSync) { 'skipped_summary' } elseif ($useNoChangeFastPath) { 'skipped_no_change' } else { 'success' }
        message_format = $sendResult.format
        card_error = $sendResult.card_error
        warnings = @($syncWarnings)
        stages = $stageTelemetry
        duration_seconds = [math]::Round(([datetime]::Now - $runStartedAt).TotalSeconds, 2)
        message_preview = if ($DryRun) { [ordered]@{ text = $message; card = $card } } else { $null }
        completed_at = [datetime]::Now.ToString('yyyy-MM-dd HH:mm:ss')
    }
    $safeResult = Convert-ToSafeState $result
    Save-RunState $safeResult
    if (-not $SkipSync) {
        try { $null = & node $webAccessCheck --mark-sync-success 2>$null } catch {}
    }
    try { $syncMutex.ReleaseMutex() } catch {}
    $syncMutex.Dispose()
    $safeResult | ConvertTo-Json -Depth 12
} catch {
    $failureReason = $_.Exception.Message
    $rollback = Rollback-SyncFinanceTransaction $failureReason
    $postCommitFailure = [bool]$script:financeDataCommitted
    if ($null -ne $rollback) {
        if ($rollback.ok) { $failureReason = "$failureReason；本次数据写入已全部回滚" }
        else { $failureReason = "$failureReason；自动回滚尚未完成，事务 $($rollback.transaction_id) 已阻止后续写入：$($rollback.error)" }
    } elseif ($postCommitFailure) {
        $failureReason = "$failureReason；经营数据此前已校验并提交，本次仅后续通知或状态记录失败"
    }
    if ($postCommitFailure) {
        # 账目已经提交时，绝不能再发“同步失败/未完成”误导店主重复操作。
        $failureMessage = "【宠速星经营助手｜账目已同步】`n时间：$([datetime]::Now.ToString('yyyy-MM-dd HH:mm'))`n账目状态：已校验并提交，无需重复录入。`n后续异常：$failureReason"
        $failureCard = $null
    } else {
        $failureMessage = Build-Message $null $false $failureReason
        $failureCard = Build-Card $null $false $failureReason
    }
    $failureSent = $false
    $failureNotificationSuppressed = $false
    try {
        $failureCategory = Get-FailureNotificationCategory $failureReason
        $failureKey = "petstar-failed-$($Date.ToString('yyyyMMdd'))-$Mode-$failureCategory"
        if ($summaryOnlyNoSync -and $ForceResend) {
            $failureKey = "petstar-resend-failed-$([datetime]::Now.ToString('yyyyMMddHHmmss'))"
            $failureMessage = "经营日结重发失败（$dateText），未重新同步或修改账表。原因：$failureReason"
            $failureCard = $null
        }
        $failureReceiptPath = Get-FailureNotificationReceiptPath $failureCategory
        if (-not $ForceResend -and (Test-FailureNotificationReceipt $failureReceiptPath $failureCategory)) {
            $failureNotificationSuppressed = $true
        } else {
            $failureSend = Send-FeishuMessage $failureMessage $failureCard $failureKey
            $failureSent = [bool]$failureSend.sent
            if ($failureSent -and -not $DryRun -and -not $summaryOnlyNoSync) {
                Save-FailureNotificationReceipt $failureReceiptPath $failureCategory $failureKey
            }
        }
    } catch {
        $notificationError = $_.Exception.Message
        $failureReason = "$failureReason；飞书失败通知也未送达：$notificationError"
    }
    $failure = [ordered]@{
        ok = $false
        sync_skipped = [bool]$SkipSync
        date = $dateText
        mode = $Mode
        sent = $failureSent
        notification_suppressed = $failureNotificationSuppressed
        data_committed = $postCommitFailure
        error = $failureReason
        runtime_context = Get-SafeRuntimeContext
        stages = $stageTelemetry
        duration_seconds = [math]::Round(([datetime]::Now - $runStartedAt).TotalSeconds, 2)
        completed_at = [datetime]::Now.ToString('yyyy-MM-dd HH:mm:ss')
    }
    $safeFailure = Convert-ToSafeState $failure
    Save-RunState $safeFailure
    try { $syncMutex.ReleaseMutex() } catch {}
    $syncMutex.Dispose()
    $safeFailure | ConvertTo-Json -Depth 8
    exit 1
}
