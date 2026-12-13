$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
. (Join-Path $project 'agent\runtime_paths.ps1')
$main = Join-Path $project 'agent\rebuild_cost_snapshots.ps1'
$encodedMessage = [string]::Concat([char[]](0x7f3a,0x5c11,0x7ecf,0x8425,0x9a7e,0x9a76,0x8231,0x5143,0x6570,0x636e))
$neverCreated = Join-Path ([IO.Path]::GetTempPath()) ('petstar-missing-meta-' + [guid]::NewGuid().ToString('N'))
$exe = Get-PetstarWindowsPowerShell
$runner = [Diagnostics.ProcessStartInfo]::new()
$runner.FileName = $exe
$runner.Arguments = ('-NoProfile -ExecutionPolicy Bypass -File "{0}" -ProjectRoot "{1}"' -f $main,$neverCreated)
$runner.UseShellExecute = $false
$runner.CreateNoWindow = $true
$runner.RedirectStandardError = $true
$runner.StandardErrorEncoding = [Text.Encoding]::UTF8
$process = [Diagnostics.Process]::Start($runner)
try {
    $stderr = $process.StandardError.ReadToEnd()
    $process.WaitForExit()
    if ($process.ExitCode -ne 1 -or -not $stderr.Contains($encodedMessage) -or $stderr.Contains('Close-CostTransaction')) {
        throw "Preflight must report the original error and exit 1 without cleanup failures: $stderr"
    }
} finally { $process.Dispose() }
if (Test-Path -LiteralPath $neverCreated) { throw 'Preflight touched the nonexistent project.' }

$tokens = $null; $parseErrors = $null
$tree = [Management.Automation.Language.Parser]::ParseFile($main,[ref]$tokens,[ref]$parseErrors)
if ($parseErrors.Count) { throw 'Unable to parse cost snapshot script.' }
$def = $tree.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Close-CostTransaction'},$false)
. ([scriptblock]::Create($def.Extent.Text))
$script:financeTransaction = [pscustomobject]@{id='mock-only'}
$script:financeTransactionClosed = $false
$script:financeTransactionOwner = $true
$script:calls = [Collections.Generic.List[string]]::new()
function Complete-FinanceTransaction($Context) { $script:calls.Add('commit'); throw 'commit failure' }
function Invoke-FinanceTransactionRollback($Context,$WorkbookTokens,$LarkCli,$Reason) {
    $script:calls.Add("rollback:$Reason")
    throw 'rollback failure'
}
function Close-FinanceTransaction($Context) { $script:calls.Add('release') }

try { Close-CostTransaction $true; throw 'Expected mock commit failure.' }
catch { if ($_.Exception.Message -ne 'commit failure') { throw } }
if ($script:financeTransactionClosed -or ($script:calls -join ',') -ne 'commit') {
    throw 'A failed commit must remain open so the trap can roll back.'
}
try { Close-CostTransaction $false 'original'; throw 'Expected mock rollback failure.' }
catch { if ($_.Exception.Message -ne 'rollback failure') { throw } }
if (-not $script:financeTransactionClosed -or ($script:calls -join ',') -ne 'commit,rollback:original,release') {
    throw 'A failed rollback must release the owner lock and receive the original failure.'
}
$script:financeTransactionOwner = $false
$script:financeTransactionClosed = $false
$script:calls.Clear()
Close-CostTransaction $false 'original'
if (($script:calls -join ',') -ne 'release') { throw 'A child must leave the rollback to its parent.' }
'OK: cost snapshot failure handling'
