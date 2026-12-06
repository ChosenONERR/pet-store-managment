Set-StrictMode -Version 2

function Get-RefundAdjustmentStatePath([string]$ProjectRoot) {
    return (Join-Path $ProjectRoot 'agent\state\refund_adjustments.json')
}

function New-RefundAdjustmentState {
    return [pscustomobject]@{
        version = 1
        updated_at = $null
        events = @()
    }
}

function Read-RefundAdjustmentState([string]$ProjectRoot) {
    $path = Get-RefundAdjustmentStatePath $ProjectRoot
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return (New-RefundAdjustmentState) }
    try {
        $state = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) | ConvertFrom-Json
    } catch {
        throw "退款补偿状态文件损坏，已停止算账：$path；$($_.Exception.Message)"
    }
    if ($null -eq $state -or [int]$state.version -ne 1) { throw "退款补偿状态版本无法识别：$path" }
    if ($null -eq $state.events) { $state | Add-Member -NotePropertyName events -NotePropertyValue @() -Force }
    return $state
}

function Write-RefundAdjustmentState([string]$ProjectRoot, $State) {
    $path = Get-RefundAdjustmentStatePath $ProjectRoot
    $directory = Split-Path $path -Parent
    if (-not (Test-Path -LiteralPath $directory)) { $null = New-Item -ItemType Directory -Path $directory }
    $State.updated_at = [datetime]::Now.ToString('o')
    $json = $State | ConvertTo-Json -Depth 30
    $temporary = "$path.$PID.tmp"
    try {
        [IO.File]::WriteAllText($temporary, $json, [Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath $temporary -Destination $path -Force
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
    }
}

function Convert-ToRefundNumber($Value) {
    if ($null -eq $Value -or [string]$Value -eq '') { return $null }
    $number = 0.0
    if ([double]::TryParse(([string]$Value).Replace(',',''), [Globalization.NumberStyles]::Any, [Globalization.CultureInfo]::InvariantCulture, [ref]$number)) { return $number }
    return $null
}

function Test-VerifiedRefundMerchantSettlement($Event) {
    return ($null -ne $Event.PSObject.Properties['income_adjustment_basis'] -and
        [string]$Event.income_adjustment_basis -ceq '美团财务订单查询：商家退款冲回已核对')
}

function Test-VoidedRefundEvent($Event) {
    return ($null -ne $Event -and (
        ($null -ne $Event.PSObject.Properties['verified_closure'] -and [string]$Event.verified_closure -ceq '顾客取消退货申请') -or
        ($null -ne $Event.PSObject.Properties['platform_cancelled'] -and $Event.platform_cancelled -eq $true)))
}

function Get-RefundFinanceCandidate($Order) {
    $complete = @($Order.refunds | Where-Object { $_ })
    $others = @($Order.refundObservations | Where-Object { $_ -and $_.state -ne 'closed' })
    if ($complete.Count -eq 1 -and $others.Count -eq 0 -and $complete[0].completed -and $complete[0].recordId) { return $complete[0] }
    if ($complete.Count -eq 0 -and $others.Count -eq 1 -and $others[0].state -eq 'pending' -and
        $others[0].returnState -eq 'received' -and $others[0].recordId -and $others[0].amount -gt 0 -and $others[0].requestedAt) { return $others[0] }
}

function Add-VerifiedFinanceToOrderRefund($Order, $Candidate, $Evidence) {
    if (-not $Candidate -or -not $Evidence -or [double]$Evidence.baseAmount -le 0 -or [double]$Evidence.merchantReversal -le 0 -or
        [double]$Evidence.merchantReversal -gt [double]$Evidence.baseAmount) { return $false }
    # The order cannot be correlated with an earlier refund on the same day.
    # Promote a received-only observation only when the ledger posting is after its request.
    if (-not $Candidate.completed) {
        $culture = [Globalization.CultureInfo]::InvariantCulture
        $baseDate = [datetime]::ParseExact([string]$Order.orderDate,'yyyy-MM-dd',$culture)
        $requestAt = [datetime]::MinValue
        $postedAt = [datetime]::MinValue
        $requestText = "$($baseDate.Year)-$($Candidate.requestedAt)"
        if (-not [datetime]::TryParseExact($requestText,[string[]]@('yyyy-MM-dd HH:mm','yyyy-M-d HH:mm'),$culture,[Globalization.DateTimeStyles]::None,[ref]$requestAt) -or
            -not [datetime]::TryParseExact([string]$Evidence.bookedAt,'yyyy-MM-dd HH:mm:ss',$culture,[Globalization.DateTimeStyles]::None,[ref]$postedAt)) { return $false }
        if ($baseDate.Month -eq 12 -and $requestAt.Month -eq 1) { $requestAt = $requestAt.AddYears(1) }
        if ($requestAt.Date -lt $baseDate -or $postedAt -lt $requestAt) { return $false }
        $Candidate.completed = $true
        $Candidate.state = 'completed'
        $Candidate.completedAt = [string]$Evidence.bookedAt
        $Order.refunds = @($Candidate)
        $Order.refundObservations = @($Order.refundObservations | Where-Object { [string]$_.recordId -cne [string]$Candidate.recordId })
    }
    $Candidate | Add-Member -NotePropertyName merchantFinance -NotePropertyValue $Evidence -Force
    return $true
}

function Set-RefundMerchantSettlement([string]$ProjectRoot, [string]$OrderNo, [string]$RecordId, [decimal]$MerchantReversal) {
    if ($OrderNo -notmatch '^\d{16,22}$' -or $RecordId -notmatch '^\d+$' -or $MerchantReversal -lt 0 -or
        [math]::Round($MerchantReversal, 2) -ne $MerchantReversal) {
        throw '商家退款冲回的订单、退款记录编号或金额无效'
    }
    $state = Read-RefundAdjustmentState $ProjectRoot
    $matches = @($state.events | Where-Object { -not (Test-VoidedRefundEvent $_) -and [string]$_.platform -ceq '美团' -and
        [string]$_.order_no -ceq $OrderNo -and [string]$_.record_id -ceq $RecordId })
    if ($matches.Count -ne 1) { throw '未唯一匹配现有美团退款记录，不写入商家冲回' }
    $event = $matches[0]
    $event.income_adjustment = [double]$MerchantReversal
    $event | Add-Member -NotePropertyName income_adjustment_basis -NotePropertyValue '美团财务订单查询：商家退款冲回已核对' -Force
    $event | Add-Member -NotePropertyName merchant_finance_pending -NotePropertyValue $false -Force
    Write-RefundAdjustmentState $ProjectRoot $state
    return $event
}

function Merge-RefundDiscoveries([string]$ProjectRoot, $Orders, [switch]$RequireMerchantSettlement) {
    $state = Read-RefundAdjustmentState $ProjectRoot
    $events = [Collections.Generic.List[object]]::new()
    foreach ($event in @($state.events)) { $events.Add($event) }
    $changed = $false
    $detected = [Collections.Generic.List[object]]::new()

    foreach ($order in @($Orders)) {
        if ($order.PSObject.Properties['refundObservations']) {
            foreach ($observation in @($order.refundObservations)) {
                if (-not $observation -or -not $observation.PSObject.Properties['closureKind'] -or
                    $observation.state -ne 'closed' -or $observation.closureKind -ne 'cancelled' -or -not $observation.recordId) { continue }
                if (@($order.refunds | Where-Object { $_.completed -and [string]$_.recordId -ceq [string]$observation.recordId }).Count) { continue }
                $id = "meituan:$($order.orderNo):$($observation.recordId)"
                $old = @($events | Where-Object { [string]$_.event_id -ceq $id })
                if ($old.Count -ne 1 -or (Test-VoidedRefundEvent $old[0]) -or
                    (Test-VerifiedRefundMerchantSettlement $old[0]) -or
                    ($old[0].PSObject.Properties['platform_refund_completion_verified'] -and $old[0].platform_refund_completion_verified) -or
                    @($old[0].items | Where-Object { $_.disposition -ne 'pending' }).Count) { continue }
                $old[0] | Add-Member -NotePropertyName platform_cancelled -NotePropertyValue $true -Force
                $old[0] | Add-Member -NotePropertyName closure_evidence -NotePropertyValue ([string]$observation.statusText) -Force
                $changed = $true
            }
        }
        foreach ($refund in @($order.refunds)) {
            if (-not $refund -or -not $refund.completed -or -not $refund.recordId) { continue }
            $returnState = if ($refund.PSObject.Properties['returnState']) { [string]$refund.returnState } else { 'unknown' }
            $eventId = "meituan:$($order.orderNo):$($refund.recordId)"
            $finance = if ($refund.PSObject.Properties['merchantFinance']) { $refund.merchantFinance } else { $null }
            $financeReady = ($null -ne $finance -and $finance.baseAmount -gt 0 -and
                $finance.merchantReversal -gt 0 -and $finance.merchantReversal -le $finance.baseAmount)
            $existing = @($events | Where-Object { [string]$_.event_id -eq $eventId } | Select-Object -First 1)
            if ($existing.Count -eq 0) {
                $priorOrderEvent = @($events | Where-Object { -not (Test-VoidedRefundEvent $_) -and [string]$_.order_no -eq [string]$order.orderNo } | Select-Object -First 1)
                $baseExpectedIncome = if ($priorOrderEvent.Count -and $null -ne $priorOrderEvent[0].base_expected_income) {
                    [double]$priorOrderEvent[0].base_expected_income
                } elseif ($null -ne $order.expectedIncome) {
                    [double]$order.expectedIncome
                } else {
                    $null
                }
                $items = @($refund.items | ForEach-Object {
                    [pscustomobject]@{
                        goods_code = ([string]$_.goodsCode).Trim().ToLowerInvariant()
                        product_id = [string]$_.productId
                        title = [string]$_.title
                        spec = [string]$_.spec
                        quantity = [double]$_.quantity
                        refund_amount = [double]$_.refundAmount
                        disposition = $(if ($returnState -eq 'no_return') { 'refund_no_return' } else { 'pending' })
                        disposition_note = $null
                        disposition_updated_at = $null
                    }
                })
                $newEvent = [pscustomobject]@{
                    event_id = $eventId
                    platform = '美团'
                    order_no = [string]$order.orderNo
                    order_date = [string]$order.orderDate
                    record_id = [string]$refund.recordId
                    refund_type = [string]$refund.refundType
                    return_state = $returnState
                    platform_refund_completion_verified = $true
                    completed_at = [string]$refund.completedAt
                    requested_at = [string]$refund.requestedAt
                    reason = [string]$refund.reason
                    customer_refund_amount = [double]$refund.amount
                    income_adjustment = $(if ($RequireMerchantSettlement) { $null } else { [double]$refund.amount })
                    income_adjustment_basis = $(if ($RequireMerchantSettlement) { '商家冲回待核对' } else { '美团已完成的顾客退款金额' })
                    merchant_finance_pending = [bool]$RequireMerchantSettlement
                    base_expected_income = $baseExpectedIncome
                    first_detected_at = [datetime]::Now.ToString('o')
                    last_seen_at = [datetime]::Now.ToString('o')
                    items = $items
                }
                if ($financeReady) { Set-RefundFinanceEvidence $newEvent $finance }
                $events.Add($newEvent)
                $detected.Add($newEvent)
                $changed = $true
                continue
            }

            $current = $existing[0]
            if (Test-VoidedRefundEvent $current) { continue }
            $current | Add-Member -NotePropertyName platform_refund_completion_verified -NotePropertyValue $true -Force
            if ($returnState -ne 'unknown' -or -not $current.PSObject.Properties['return_state']) {
                $current | Add-Member -NotePropertyName return_state -NotePropertyValue $returnState -Force
            }
            $current.last_seen_at = [datetime]::Now.ToString('o')
            if ($null -eq $current.PSObject.Properties['verified_completed_at']) {
                $current.completed_at = [string]$refund.completedAt
            }
            $current.requested_at = [string]$refund.requestedAt
            $current.reason = [string]$refund.reason
            $current.customer_refund_amount = [double]$refund.amount
            # An order-page customer refund is not a merchant ledger debit.
            if ($financeReady -and -not (Test-VerifiedRefundMerchantSettlement $current)) {
                Set-RefundFinanceEvidence $current $finance
            } elseif ($RequireMerchantSettlement -and -not (Test-VerifiedRefundMerchantSettlement $current)) {
                $current | Add-Member -NotePropertyName merchant_finance_pending -NotePropertyValue $true -Force
            } elseif (-not (Test-VerifiedRefundMerchantSettlement $current)) {
                $current.income_adjustment = [double]$refund.amount
            }
            $knownItems = @($current.items)
            $mergedItems = @()
            foreach ($item in @($refund.items)) {
                $code = ([string]$item.goodsCode).Trim().ToLowerInvariant()
                $known = @($knownItems | Where-Object { ([string]$_.goods_code).Trim().ToLowerInvariant() -eq $code } | Select-Object -First 1)
                $mergedItems += [pscustomobject]@{
                    goods_code = $code
                    product_id = [string]$item.productId
                    title = [string]$item.title
                    spec = [string]$item.spec
                    quantity = [double]$item.quantity
                    refund_amount = [double]$item.refundAmount
                    disposition = $(if ($known.Count) { [string]$known[0].disposition } else { 'pending' })
                    disposition_note = $(if ($known.Count) { [string]$known[0].disposition_note } else { $null })
                    disposition_updated_at = $(if ($known.Count) { [string]$known[0].disposition_updated_at } else { $null })
                }
            }
            # Missing item detail in a later scrape is not evidence of a different disposition.
            if ($mergedItems.Count -gt 0) { $current.items = $mergedItems }
            $changed = $true
        }
    }
    $state.events = @($events)
    if ($changed) { Write-RefundAdjustmentState $ProjectRoot $state }
    return [pscustomobject]@{ state=$state; newly_detected=@($detected); changed=$changed }
}

function Set-RefundFinanceEvidence($Event, $Evidence) {
    $Event.income_adjustment = [double]$Evidence.merchantReversal
    $Event.base_expected_income = [double]$Evidence.baseAmount
    $Event | Add-Member -NotePropertyName income_adjustment_basis -NotePropertyValue '美团财务订单查询：商家退款冲回已核对' -Force
    $Event | Add-Member -NotePropertyName merchant_finance_pending -NotePropertyValue $false -Force
    $Event | Add-Member -NotePropertyName merchant_finance_booked_at -NotePropertyValue ([string]$Evidence.bookedAt) -Force
    $Event | Add-Member -NotePropertyName merchant_finance_status -NotePropertyValue ([string]$Evidence.settlementStatus) -Force
}

function Get-RefundEvents([string]$ProjectRoot) {
    return @((Read-RefundAdjustmentState $ProjectRoot).events | Where-Object { -not (Test-VoidedRefundEvent $_) })
}

function Get-RefundEventsForOrder([string]$ProjectRoot, [string]$OrderNo) {
    return @(Get-RefundEvents $ProjectRoot | Where-Object { [string]$_.order_no -eq $OrderNo })
}

function Find-RefundDispositionTarget($Events, [string]$Code, [string]$RecordId) {
    $normalized = $Code.Trim().ToLowerInvariant()
    return @(foreach ($event in @($Events | Where-Object { $_ -and (-not $RecordId -or $_.record_id -ceq $RecordId) })) {
        foreach ($item in @($event.items)) {
            if ($item -and ([string]$item.goods_code).Trim().ToLowerInvariant() -ceq $normalized) {
                [pscustomobject]@{event=$event;item=$item}
            }
        }
    })
}

function Set-RefundItemDisposition(
    [string]$ProjectRoot,
    [string]$OrderNo,
    [string]$GoodsCode,
    [ValidateSet('returned_restocked','refund_no_return','returned_damaged')][string]$Disposition,
    [string]$Note,
    [string]$RecordId
) {
    $state = Read-RefundAdjustmentState $ProjectRoot
    $normalizedCode = ([string]$GoodsCode).Trim().ToLowerInvariant()
    $matched = [Collections.Generic.List[object]]::new()
    $active = @($state.events | Where-Object { [string]$_.order_no -eq $OrderNo -and -not (Test-VoidedRefundEvent $_) })
    if ($RecordId -and @(Find-RefundDispositionTarget $active $normalizedCode $RecordId).Count -ne 1) {
        throw '退款商品不能唯一匹配该售后记录'
    }
    foreach ($event in @($active | Where-Object { -not $RecordId -or $_.record_id -ceq $RecordId })) {
        foreach ($item in @($event.items)) {
            if ($normalizedCode -and ([string]$item.goods_code).Trim().ToLowerInvariant() -ne $normalizedCode) { continue }
            $item.disposition = $Disposition
            $item.disposition_note = $Note
            $item.disposition_updated_at = [datetime]::Now.ToString('o')
            $matched.Add([pscustomobject]@{event_id=$event.event_id;order_no=$OrderNo;goods_code=$item.goods_code;quantity=$item.quantity;disposition=$Disposition;title=$item.title})
        }
    }
    if ($matched.Count -eq 0) {
        $suffix = if ($normalizedCode) { "，商品 $normalizedCode" } else { '' }
        throw "退款记录中找不到订单 $OrderNo$suffix；请先同步美团订单"
    }
    Write-RefundAdjustmentState $ProjectRoot $state
    return @($matched)
}

function Get-RefundAccountingSummary([string]$ProjectRoot, [string]$OrderNo) {
    $events = @(Get-RefundEventsForOrder $ProjectRoot $OrderNo)
    $incomeAdjustment = 0.0
    $returned = @{}
    $pending = [Collections.Generic.List[object]]::new()
    $damaged = [Collections.Generic.List[object]]::new()
    foreach ($event in $events) {
        $incomeAdjustment += [double]$event.income_adjustment
        foreach ($item in @($event.items)) {
            $code = ([string]$item.goods_code).Trim().ToLowerInvariant()
            if ($item.disposition -eq 'returned_restocked') {
                if (-not $returned.ContainsKey($code)) { $returned[$code] = 0.0 }
                $returned[$code] += [double]$item.quantity
            } elseif ($item.disposition -eq 'pending') {
                $pending.Add($item)
            } elseif ($item.disposition -eq 'returned_damaged') {
                $damaged.Add($item)
            }
        }
    }
    return [pscustomobject]@{
        events = $events
        income_adjustment = [math]::Round($incomeAdjustment,2)
        returned_quantity_by_code = $returned
        pending_items = @($pending)
        damaged_items = @($damaged)
    }
}
