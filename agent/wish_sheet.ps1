param([switch]$Init,[switch]$Append,[switch]$Sent)
$ErrorActionPreference='Stop'
$OutputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=$OutputEncoding
[Console]::InputEncoding=$OutputEncoding
. (Join-Path $PSScriptRoot 'todo_store.ps1')
. (Join-Path $PSScriptRoot 'finance_transaction.ps1')
$ctx=Get-TodoContext (Split-Path $PSScriptRoot -Parent)
$state=Join-Path $PSScriptRoot 'state'
$title='顾客心愿'
$headers=@('提交时间','顾客留言','私信状态','心愿编号')
$locator=@('--as','user','--spreadsheet-token',$ctx.token,'--format','json')
$sheet=$locator+@('--sheet-name',$title)
$tx=$null
$committed=$false
function Read-Cells($range,$include='value,formula'){
    $r=Invoke-TodoLark $ctx (@('sheets','+cells-get')+$sheet+@('--range',$range,'--include',$include,'--max-chars','4000000'))
    if($r.data.has_more -or $r.data.ranges.Count -ne 1 -or $r.data.ranges[0].truncated){throw '心愿回读不完整'}
    return $r.data.ranges[0]
}
function Verify-Range($range){
    $v=Invoke-TodoLark $ctx (@('sheets','+formula-verify')+$sheet+@('--range',$range,'--exit-on-error'))
    if($v.data.status -ne 'success'){throw '心愿页公式校验异常'}
}
function Assert-Values($range,$values){
    $back=Read-Cells $range
    for($i=0;$i -lt $values.Count;$i++){
        if($back.cells[0][$i].formula -or [string]$back.cells[0][$i].value -cne [string]$values[$i]){throw '心愿回读不符'}
    }
}
function Write-Values($range,$values,[bool]$overwrite=$false){
    Register-FinanceRangeBeforeImage $tx 'source' $ctx.token $title $range $ctx.cli
    $row=@($values | ForEach-Object { @{value=$_} })
    $json=ConvertTo-Json -InputObject (,$row) -Depth 6 -Compress
    $flags=@('sheets','+cells-set')+$sheet+@('--range',$range,'--cells','-')
    if(!$overwrite){$flags+='--allow-overwrite=false'}
    $null=Invoke-TodoLark $ctx $flags $json
    Verify-Range $range
    Assert-Values $range $values
}
try {
    if(([int]$Init.IsPresent+[int]$Append.IsPresent+[int]$Sent.IsPresent) -gt 1){throw '选择单一操作'}
    if($Append -or $Sent){
        $entry=[Console]::In.ReadToEnd() | ConvertFrom-Json
        if($entry.id -cnotmatch '^wish-[a-f0-9]{32}$' -or $entry.text -isnot [string] -or !$entry.text.Trim() -or $entry.text.Length -gt 200){throw '心愿格式错误'}
    }
    if($Init -or $Append -or $Sent){
        $tx=New-FinanceTransaction $state '独立顾客心愿' $null -AcquireLock -LockTimeoutSeconds 5
        $journal=Get-FinanceTransactionDirectory $state
        foreach($file in Get-ChildItem -LiteralPath $journal -Filter '*.json' -File){
            if($file.FullName -ne $tx.path -and (Get-FinanceTransactionStatusFast $file.FullName) -in @('active','rollback_pending')){throw '存在待处理事务，未写入'}
        }
    }
    $book=Invoke-TodoLark $ctx (@('sheets','+workbook-info')+$locator)
    if($book.data.title -ne '宠速星｜经营驾驶舱（简版）' -or $book.data.has_more){throw '工作簿不符'}
    $found=@($book.data.sheets | Where-Object sheet_name -eq $title)
    if($found.Count -gt 1){throw '心愿表不唯一'}
    if(!$found.Count){
        if(!$Init){
            if($tx){throw '请先初始化'}
            '{"exists":false}'
            return
        }
        $create=@('sheets','+sheet-create')+$locator+@('--title',$title,'--row-count','2001','--col-count','4')
        $cli=$ctx.cli
        $null=& $cli @create --dry-run
        if($LASTEXITCODE -ne 0){throw '心愿建表预检失败'}
        $null=Invoke-TodoLark $ctx $create
    }
    if($Init -and !$found.Count){
        Write-Values 'A1:D1' $headers
        $null=Invoke-TodoLark $ctx (@('sheets','+cells-set-style')+$sheet+@('--range','A1:D1','--background-color','#FFCD28','--font-color','#302112','--font-weight','bold'))
        $null=Invoke-TodoLark $ctx (@('sheets','+cols-resize')+$sheet+@('--widths','-')) '{"A":180,"B":490,"C":120,"D":310}'
        $null=Invoke-TodoLark $ctx (@('sheets','+dim-freeze')+$sheet+@('--rows','1'))
    }
    Assert-Values 'A1:D1' $headers
    $status='已就绪'
    if($Append -or $Sent){
        $ids=Read-Cells 'D1:D2001'
        $matchesFound=@()
        $last=1
        for($i=1;$i -lt $ids.cells.Count;$i++){
            $key=Get-TodoCell $ids.cells[$i] 0
            if(!$key){continue}
            $pos=if($ids.row_indices.Count -gt $i){[int]$ids.row_indices[$i]}else{$i+1}
            $last=[math]::Max($last,$pos)
            if($key -ceq $entry.id){$matchesFound+=$pos}
        }
        # A fixed text prefix also prevents formula interpretation.
        $body='留言：'+$entry.text
        if(!$matchesFound.Count -and $Append){
            $pos=$last+1
            if($pos -gt 2001){throw '心愿页已满，需扩容'}
            $stamp=[TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([datetime]::UtcNow,'China Standard Time').ToString('yyyy-MM-dd HH:mm:ss')
            if ($null -ne $entry.at) {
                $submitted=[DateTimeOffset]::FromUnixTimeMilliseconds([long]$entry.at)
                if ($submitted -gt [DateTimeOffset]::UtcNow.AddMinutes(5)) { throw '心愿时间异常' }
                $stamp=$submitted.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-dd HH:mm:ss')
            }
            Write-Values ("A{0}:D{0}" -f $pos) @($stamp,$body,'待发送',$entry.id)
            $status='待发送'
        }else{
            if($matchesFound.Count -ne 1){throw '心愿编号不唯一或已移除'}
            $pos=$matchesFound[0]
            $line=Read-Cells ("B{0}:D{0}" -f $pos)
            $status=Get-TodoCell $line.cells[0] 1
            if($line.cells[0][0].value -cne $body -or $line.cells[0][2].value -cne $entry.id -or $status -notin @('待发送','已发送')){throw '心愿内容冲突'}
            if($Sent -and $status -eq '待发送'){
                # Transaction snapshots require a start and end even for one cell.
                Write-Values ("C{0}:C{0}" -f $pos) @('已发送') $true
                $status='已发送'
            }
        }
    }else{Verify-Range 'A1:D1'}
    if($tx){Complete-FinanceTransaction $tx; $committed=$true}
    [pscustomobject]@{exists=$true;status=$status} | ConvertTo-Json -Compress
}catch{
    if($tx -and !$committed){
        $rollback=Invoke-FinanceTransactionRollback $tx @{source=$ctx.token} $ctx.cli '独立心愿写入失败'
        if(!$rollback.ok){throw '心愿写入未完成，停止并核验事务'}
    }
    throw '心愿页未核验通过，未确认送达'
}finally{if($tx){Close-FinanceTransaction $tx}}
