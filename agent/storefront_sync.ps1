param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $OutputEncoding
$root = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root
. (Join-Path $PSScriptRoot 'runtime_paths.ps1')
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$runner = Join-Path $root 'storefront\v2\owner_sync.mjs'
$preview = Join-Path $root 'outputs\customer_storefront_preview'
$state = Join-Path $PSScriptRoot 'state'
$python = Join-Path (Get-PetstarUserProfile) '.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
if (!(Test-Path -LiteralPath $python -PathType Leaf)) { $python = Get-PetstarPython }
$env:PETSTAR_STOREFRONT_PYTHON = $python
foreach ($path in @($runner,$preview,$state,$python)) {
    if (!(Test-Path -LiteralPath $path)) { throw 'Missing storefront dependency' }
}
if ((Get-PSDrive -Name D).Free -lt 512MB) { throw 'Low disk space' }
& $python -B -X utf8 -c "import sys; sys.path.insert(0,'storefront/v2'); import trial_sync"
if ($LASTEXITCODE -ne 0) { throw 'Python preflight failed' }
if ($CheckOnly) {
    & $node --check $runner
    exit $LASTEXITCODE
}

$job = [Threading.Mutex]::new($false,'Local\PetstarStorefrontJob')
$export = [Threading.Mutex]::new($false,'Local\PetstarMeituanInventoryExport')
$running = $locked = $false
$code = 1
try {
    try { $running = $job.WaitOne(0) } catch [Threading.AbandonedMutexException] { $running = $true }
    if (!$running) { exit 3 }
    try { $locked = $export.WaitOne([TimeSpan]::FromMinutes(5)) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { exit 3 }
    $output = & $node $runner --daily | ForEach-Object {
        if ($_ -eq 'export-finished' -and $locked) {
            $export.ReleaseMutex()
            $locked = $false
        } else { $_ }
    }
    if ($LASTEXITCODE -ne 0) { throw 'No verified storefront result' }
    $summary = $output | ConvertFrom-Json
    if ($summary.day -notmatch '^\d{4}-\d{2}-\d{2}$' -or $summary.status -notin 'checked','review','failed') {
        throw 'Invalid storefront result'
    }
    $target = Join-Path $state "storefront_daily_$($summary.day).json"
    if (!(Test-Path -LiteralPath $target)) {
        $pending = "$target.$([guid]::NewGuid().ToString('N')).pending"
        [IO.File]::WriteAllText($pending, ($summary | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
        [IO.File]::Move($pending,$target)
    }
    $saved = Get-Content -LiteralPath $target -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($saved.day -ne $summary.day -or $saved.status -ne $summary.status -or $saved.digest -ne $summary.digest) {
        throw 'Daily receipt mismatch'
    }
    $code = switch ($summary.status) { 'checked' {0} 'review' {2} default {1} }
    $summary | Select-Object day,status,products,specs,cards,missing,unpriced,reason,stage,reused | ConvertTo-Json -Compress
} finally {
    if ($locked) { $export.ReleaseMutex() }
    if ($running) { $job.ReleaseMutex() }
    $export.Dispose()
    $job.Dispose()
}
exit $code
