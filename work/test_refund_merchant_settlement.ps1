$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path $PSScriptRoot -Parent) 'agent/refund_adjustments.ps1')

# Exercise the real refund rules with an in-memory state store.
$script:fixtureState = New-RefundAdjustmentState
function Read-RefundAdjustmentState([string]$ProjectRoot) { return $script:fixtureState }
function Write-RefundAdjustmentState([string]$ProjectRoot, $State) { $script:fixtureState = $State }
function Assert([bool]$Pass, [string]$Message) { if (-not $Pass) { throw $Message } }
$order = [pscustomobject]@{
    orderNo='3000000000000000001'; orderDate='2026-11-22'; expectedIncome=72.38
    refunds=@([pscustomobject]@{
        recordId='99901'; completed=$true; refundType='refund'; completedAt='2026-11-24 12:00'; requestedAt='2026-11-24 10:00'; reason='test'
        amount=63; items=@([pscustomobject]@{goodsCode='kw9999';productId='123';title='test';spec='single';quantity=1;refundAmount=63})
    })
}
$result = Merge-RefundDiscoveries 'offline' @($order)
Assert ($result.newly_detected[0].income_adjustment -eq 63) 'Existing behavior changed without finance evidence'
$null = Set-RefundItemDisposition 'offline' $order.orderNo 'kw9999' returned_restocked 'confirmed return'
$refund = Set-RefundMerchantSettlement 'offline' $order.orderNo '99901' 72.38
Assert ((Test-VerifiedRefundMerchantSettlement $refund) -and $refund.customer_refund_amount -eq 63) 'Seller reversal overwritten into buyer refund'
$after = Merge-RefundDiscoveries 'offline' @($order)
$event = @($after.state.events)[0]
Assert ($event.income_adjustment -eq 72.38 -and $event.base_expected_income -eq 72.38) 'Later order sync overwrote verified merchant settlement'
Assert ($event.items[0].disposition -eq 'returned_restocked' -and $event.items[0].quantity -eq 1) 'Merchant settlement changed item disposition or quantity'
$summary = Get-RefundAccountingSummary 'offline' $order.orderNo
Assert ($summary.income_adjustment -eq 72.38 -and $summary.returned_quantity_by_code['kw9999'] -eq 1) 'Merchant adjustment or returns were counted twice'
$blocked = $false
try { $null = Set-RefundMerchantSettlement 'offline' $order.orderNo '99902' 72.38 } catch { $blocked = $true }
Assert $blocked 'Wrong refund identity was accepted'
$order.refunds[0].amount = 62
$next = Merge-RefundDiscoveries 'offline' @($order)
Assert ($next.state.events[0].income_adjustment -eq 72.38 -and $next.state.events[0].customer_refund_amount -eq 62) 'Amounts did not remain independent after resync'
$cancelledInput = $order.refunds[0].PSObject.Copy()
$cancelledInput.recordId = '99902'
$order.refunds += $cancelledInput
$oldRequest = (Merge-RefundDiscoveries 'offline' @($order)).newly_detected[0]
$oldRequest | Add-Member -NotePropertyName verified_closure -NotePropertyValue '顾客取消退货申请'
$event | Add-Member -NotePropertyName verified_completed_at -NotePropertyValue '2026-11-24 12:00:25'
$event.completed_at = $event.verified_completed_at
$afterClosure = Merge-RefundDiscoveries 'offline' @($order)
Assert ($afterClosure.state.events.Count -eq 2 -and $afterClosure.newly_detected.Count -eq 0) 'Voided request was lost or created again'
$summary = Get-RefundAccountingSummary 'offline' $order.orderNo
Assert ($summary.events.Count -eq 1 -and $summary.income_adjustment -eq 72.38 -and $summary.pending_items.Count -eq 0) 'Voided request still affects income or pending reminders'
Assert ($summary.events[0].completed_at -eq '2026-11-24 12:00:25') 'An approval timestamp overwrote verified completion'
$dispositions = @(Set-RefundItemDisposition 'offline' $order.orderNo 'kw9999' returned_restocked 'confirmed return')
Assert ($dispositions.Count -eq 1 -and $oldRequest.items[0].disposition -eq 'pending') 'A voided request was counted as another physical return'
$fresh = $order.PSObject.Copy()
$fresh.orderNo = '3000000000000000002'
$fresh.refunds = @($order.refunds[0].PSObject.Copy())
$fresh | Add-Member -NotePropertyName refundObservations -NotePropertyValue @()
$null = Merge-RefundDiscoveries 'offline' @($fresh) -RequireMerchantSettlement
$waiting = (Get-RefundEventsForOrder 'offline' $fresh.orderNo)[0]
Assert ($waiting.merchant_finance_pending -and $null -eq $waiting.income_adjustment) 'Buyer refund automatically became a merchant debit'
$evidence = [pscustomobject]@{baseAmount=72.38;merchantReversal=68.56;bookedAt='2026-11-24 12:00:25';settlementStatus='未结算'}
$receivedOrder = $fresh.PSObject.Copy()
$receivedOrder.orderNo = '3000000000000000003'
$received = $fresh.refunds[0].PSObject.Copy()
$received.requestedAt = '11-24 10:00'
$received.completed = $false
$received | Add-Member -NotePropertyName state -NotePropertyValue 'pending'
$received | Add-Member -NotePropertyName returnState -NotePropertyValue 'received'
$receivedOrder.refunds = @()
$receivedOrder.refundObservations = @($received, [pscustomobject]@{recordId='old';state='closed';closureKind='cancelled'})
$candidate = Get-RefundFinanceCandidate $receivedOrder
Assert ($candidate.recordId -ceq $received.recordId) 'Receipt-only case was never considered for finance lookup'
$wrongEvidence = $evidence.PSObject.Copy(); $wrongEvidence.bookedAt = '2026-11-24 09:00:00'
Assert (-not (Add-VerifiedFinanceToOrderRefund $receivedOrder $candidate $wrongEvidence)) 'Previous refund was attributed to a newer case'
Assert (Add-VerifiedFinanceToOrderRefund $receivedOrder $candidate $evidence) 'Receipt with unique later ledger debit did not complete'
$null = Merge-RefundDiscoveries 'offline' @($receivedOrder) -RequireMerchantSettlement
$summary = Get-RefundAccountingSummary 'offline' $receivedOrder.orderNo
Assert ($summary.income_adjustment -eq 68.56 -and $summary.pending_items.Count -eq 1 -and $summary.events[0].return_state -eq 'received') 'Receipt forced inventory or lost real merchant debit'
Assert ($summary.events[0].customer_refund_amount -eq 62 -and -not $summary.events[0].merchant_finance_pending) 'The proven amount overwrote buyer refund'
# Reproduce an earlier build that wrongly recorded an approved case.
$legacy = $waiting.PSObject.Copy()
$legacy.platform_refund_completion_verified = $false
$legacy.record_id = '99903'
$legacy.event_id = "meituan:$($fresh.orderNo):99903"
$script:fixtureState.events += $legacy
$fresh.refunds = @()
$fresh.refundObservations = @([pscustomobject]@{recordId='99903';state='closed';closureKind='cancelled';statusText='顾客取消退货申请'})
$null = Merge-RefundDiscoveries 'offline' @($fresh) -RequireMerchantSettlement
Assert ((Test-VoidedRefundEvent $legacy) -and (Get-RefundAccountingSummary 'offline' $fresh.orderNo).events.Count -eq 1) 'Closed erroneous approval did not exit the active ledger'
'{"ok":true,"cases":18,"external_writes":0}'
