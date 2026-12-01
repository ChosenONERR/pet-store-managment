function Get-PromotionBusinessDate([datetime]$Now) {
    # StartWhenAvailable can launch last night's 23:55 task after midnight.
    if ($Now.TimeOfDay -lt [timespan]'23:55:00') { return $Now.Date.AddDays(-1) }
    return $Now.Date
}

function Read-PromotionState([string]$Path, [string]$DateText) {
    try {
        $value = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        if ([string]$value.date -eq $DateText) { return $value }
    } catch {}
    return $null
}

function Get-PromotionRecoveryWork([string]$Root, [datetime]$Now) {
    $dates = @($Now.Date.AddDays(-1).ToString('yyyy-MM-dd'))
    $dates += @(Get-ChildItem -LiteralPath $Root -Filter 'pending-*.json' -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^pending-(\d{4}-\d{2}-\d{2})\.json$' } |
        ForEach-Object { $_.BaseName.Substring(8) })
    foreach ($day in @($dates | Sort-Object -Unique)) {
        $businessDate = [datetime]::MinValue
        if (-not [datetime]::TryParseExact($day,'yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::None,[ref]$businessDate) -or
            $businessDate -ge $Now.Date -or $businessDate -lt $Now.Date.AddDays(-7)) { continue }
        $capture = Read-PromotionState (Join-Path $Root "$day.json") $day
        $pending = Read-PromotionState (Join-Path $Root "pending-$day.json") $day
        $receipt = Read-PromotionState (Join-Path $Root "reported-$day.json") $day
        if ($capture.ok -and $null -ne $capture.amount) {
            if ([double]$capture.amount -gt 0 -and $pending -and -not $receipt.ok) {
                [pscustomobject]@{ date=$day; action='notify'; retry_after=[datetime]::MinValue }
            }
            continue
        }
        $lastAttempt = [datetime]::MinValue
        $null = [datetime]::TryParse([string]$pending.failed_at, [ref]$lastAttempt)
        if ($lastAttempt -le $Now.AddMinutes(-55)) {
            [pscustomobject]@{date=$day; action='capture'; retry_after=$lastAttempt}
        }
    }
}

function Write-PromotionState([string]$Path, $Value) {
    $directory = Split-Path $Path -Parent
    if (-not (Test-Path -LiteralPath $directory)) { $null = New-Item -ItemType Directory -Path $directory -Force }
    $temporary = "$Path.tmp.$PID.$([guid]::NewGuid().ToString('N'))"
    [System.IO.File]::WriteAllText($temporary, ($Value | ConvertTo-Json -Depth 10), [System.Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporary -Destination $Path -Force
}

function Save-PromotionOwnerConfirmedZero([string]$Root, [datetime]$Date) {
    if ($Date.Date -ge [datetime]::Today) { throw 'Owner-confirmed zero must be for a closed business day' }
    $day = $Date.ToString('yyyy-MM-dd')
    $path = Join-Path $Root "$day.json"
    $existing = Read-PromotionState $path $day
    if ($existing.ok -and $null -ne $existing.amount) {
        if ([double]$existing.amount -ne 0) { throw 'Owner-confirmed zero conflicts with an existing verified amount' }
        return $existing
    }
    $result = [ordered]@{
        ok=$true; date=$day; amount=0; provisional=$false; recovery_capture=$false
        write_status='owner_confirmed_zero'; captured_at=[datetime]::Now.ToString('s')
        evidence=@('owner_confirmed_no_promotion')
    }
    Write-PromotionState $path $result
    return [pscustomobject]$result
}
