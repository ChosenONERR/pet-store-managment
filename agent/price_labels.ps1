# Only called for a new, private text message from the authorized owner.
function ConvertTo-LabelItems([string]$Text) {
    $s=$Text.Normalize([Text.NormalizationForm]::FormKC).Trim()
    if ($s.Length -gt 500 -or $s -notmatch '价签|价格标签|价格签') { return }
    $s=$s -replace '\s+',' '
    $s=$s -replace '^(?:请|麻烦)?(?:帮我|给我|我要|我想要|我需要|我想)?(?:生成|补打|打印|补印|做|发我|发|打|出|把)?(?:一下|一份)?\s*',''
    $s=$s -replace '[。!]+$',''
    $s=$s -replace '\s*(?:并)?(?:发给我|发我|给我)$',''
    $countPattern='(?:[1-9][0-9]?|[一二两三四五六七八九十])'
    $prefixCount=$null
    if ($s -match "^($countPattern)\s*张\s*") {
        $prefixCount=$Matches[1]
        $s=$s.Substring($Matches[0].Length)
    }
    $tag='(?:彩色(?:版)?的?)?(?:价签|价格标签|价格签)(?:\s*PDF)?'
    if ($s -match "^$tag\s*[: ]?\s*(.+)$") { $s=$Matches[1] }
    elseif ($s -match "^(.+?)\s*的?\s*$tag(.*)$") { $s=$Matches[1]+$Matches[2] }
    else { return }
    $parts=$s -split '\s*[,、;]\s*其中\s*'
    if ($parts.Count -gt 2) { return }
    $nums=@{'一'=1;'二'=2;'两'=2;'三'=3;'四'=4;'五'=5;'六'=6;'七'=7;'八'=8;'九'=9;'十'=10}
    $each=0
    $list=$parts[0].Trim()
    if ($list -match "\s*各(?:打印|打)?\s*($countPattern)\s*张$") {
        $each=$Matches[1]
        $list=$list.Substring(0,$list.Length-$Matches[0].Length)
    }
    $items=[ordered]@{}
    $explicit=@{}
    $pattern="^(?:货号)?(?:KW\s*)?([1-6][0-9]{3})(?:\s*(?:(?:打印|补打|打)?\s*($countPattern)\s*张|[x×*]\s*($countPattern)张?))?$"
    for ($i=0;$i -lt $parts.Count;$i++) {
        $group=if ($i -eq 0) { $list } else { $parts[$i] }
        foreach ($piece in ($group.Trim() -split '\s*[,、;和及]\s*|\s+(?=KW|[1-6][0-9]{3})')) {
            if ($piece -notmatch $pattern) { return }
            $kw=$Matches[1]
            $number=if($Matches[2]){$Matches[2]}else{$Matches[3]}
            if ($i -eq 0) {
                if ($items.Contains($kw) -or ($each -and $number)) { return }
            } elseif (!$items.Contains($kw) -or !$number -or $explicit[$kw]) { return }
            $explicit[$kw]=[bool]$number
            if (!$number) { $number=if($each){$each}else{'1'} }
            $items[$kw]=if($nums.ContainsKey($number)){$nums[$number]}else{[int]$number}
        }
    }
    if ($prefixCount) {
        if ($items.Count -ne 1 -or $each -or $explicit[$kw]) { return }
        $items[$kw]=if($nums.ContainsKey($prefixCount)){$nums[$prefixCount]}else{[int]$prefixCount}
    }
    if (!$items.Count -or ($items.Values | Measure-Object -Sum).Sum -gt 32) { return }
    return ($items.Keys | ForEach-Object { $_+'x'+$items[$_] }) -join ','
}

function New-LabelPdf([string]$Items,[long]$Epoch,[string]$Hash) {
    $shelfRoot='C:/Users/55496/.codex/worktrees/xingban-shelf/pet-store-managment'
    Push-Location -LiteralPath $shelfRoot -ErrorAction Stop
    try {
        $raw=& node 'storefront/v2/checkout_reprint.mjs' $Items $pythonExe $Epoch $Hash 2>$null | Out-String
        $result=$raw | ConvertFrom-Json -ErrorAction Stop
        if ($result.ok -eq $false -and $result.message) { return $result }
        if ($LASTEXITCODE -ne 0 -or $result.ok -ne $true) { throw 'render failed' }
        return $result
    } finally { Pop-Location }
}

function Send-LabelFile([string]$Owner,[string]$MessageId,[string]$Directory,$Result) {
    $key=New-AcknowledgementIdempotencyKey 'label-pdf' $MessageId
    Push-Location -LiteralPath $Directory -ErrorAction Stop
    try {
        if ((Get-FileHash -LiteralPath $Result.name -Algorithm SHA256).Hash -ne $Result.digest) { throw 'digest' }
        # File upload progress on stderr is not part of the CLI's JSON response.
        $raw=& $larkCli im +messages-send --as bot --user-id $Owner --file $Result.name --idempotency-key $key --format json 2>$null | Out-String
        if ($LASTEXITCODE -ne 0 -or ($raw | ConvertFrom-Json -ErrorAction Stop).ok -ne $true) { throw 'delivery' }
    } finally { Pop-Location }
}

function Invoke-PriceLabelCommand($Event,[string]$Owner) {
    if (!$Owner -or $Event.sender_id -cne $Owner -or $Event.sender_type -cne 'user' -or
        $Event.chat_type -cne 'p2p' -or $Event.message_type -cne 'text' -or
        $Event.content -isnot [string] -or $Event.message_id -cnotmatch '^om_[a-zA-Z0-9_-]+$' -or
        $Event.content -notmatch '价签|价格标签|价格签') { return $false }
    $id=[string]$Event.message_id
    $hash=Get-MessageHash $id
    $items=ConvertTo-LabelItems $Event.content
    $epoch=0L
    $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if (!$items) {
        $reply='未生成价签，也未执行其他操作。请单独发送「补打价签 KW1028 两张、KW1046 一张」。每条最多 32 张，货号不重复。'
    } elseif (![long]::TryParse([string]$Event.create_time,[ref]$epoch) -or $epoch -lt $now-600000 -or $epoch -gt $now+60000) {
        $reply='价签请求已过期或时间无法核实，请重新发送。'
    } else {
        try {
            $result=New-LabelPdf $items $epoch $hash
            if (!$result.ok) { $reply='补打暂停：'+$result.message }
            else {
                $day=[DateTimeOffset]::FromUnixTimeMilliseconds($epoch).ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-dd')
                if ($day -cne $result.day -or $result.name -cnotmatch '^[0-9]{6}(_KW[1-6][0-9]{3}){1,3}(_etc)?_[a-f0-9]{20}\.pdf$' -or
                    !$result.name.EndsWith('_'+$hash.Substring(0,20)+'.pdf')) { throw 'path' }
                $dir=Join-Path 'D:\PetstarData\价签打印' $day
                try {
                    $null=Send-LabelFile $Owner $id $dir $result
                    $reply="已发送彩色价签 $($result.count) 张，售价来自 $($result.source) 的商城快照。A4 按实际大小 100% 打印。"
                } catch {
                    $reply="未确认飞书附件送达。已保存 $($result.count) 张价签，售价批次 $($result.source)。电脑位置："+(Join-Path $dir $result.name)
                }
            }
        } catch { $reply='未能核验价签文件，请检查本机商城工作目录和 PDF 环境。' }
    }
    $null=Send-Acknowledgement $Owner $reply $id 'label-result'
    return $true
}
