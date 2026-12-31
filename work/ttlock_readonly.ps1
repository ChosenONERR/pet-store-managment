# 仅供店主在本机交互查询，不接受命令行凭证，不写入文件。
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$VerbosePreference='SilentlyContinue'
$DebugPreference='SilentlyContinue'
Add-Type -AssemblyName System.Net.Http
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
function Invoke-Official([string]$route,[hashtable]$values) {
    if ($route -cnotin @('oauth2/token','v3/gateway/listByLock','v3/gateway/detail','v3/lock/queryOpenState')) {throw 'route'}
    $data=[Collections.Generic.Dictionary[string,string]]::new()
    foreach($key in $values.Keys){$data.Add($key,[string]$values[$key])}
    $body=[Net.Http.FormUrlEncodedContent]::new($data)
    $url='https://cnapi.ttlock.com/'+$route
    $resp=$null
    try {
        if ($route -ceq 'oauth2/token') {
            $resp=$http.PostAsync($url,$body).GetAwaiter().GetResult()
        } else {
            $qs=$body.ReadAsStringAsync().GetAwaiter().GetResult()
            $resp=$http.GetAsync($url+'?'+$qs).GetAwaiter().GetResult()
        }
        if (!$resp.IsSuccessStatusCode){throw ('HTTP '+[int]$resp.StatusCode)}
        $json=$resp.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
        if ($null -eq $json -or $json -is [array]) {throw 'invalid'}
        if ($null -ne $json.errcode -and [string]$json.errcode -cne '0'){
            if ([string]$json.errcode -match '^-?[0-9]{1,9}\z'){throw ('平台错误码 '+$json.errcode)}
            throw 'invalid'
        }
        return $json
    } finally {
        if($resp){$resp.Dispose()}
        $body.Dispose()
    }
}
function Test-StoreLock($app,$secret,$account,$pwd,$target){
    $log=[Collections.Generic.List[string]]::new()
    $stage='账号授权'
    try {
        if ($account -match '^1[3-9][0-9]{9}$'){$account='+86'+$account}
        $md=[Security.Cryptography.MD5]::Create()
        try {$digest=[BitConverter]::ToString($md.ComputeHash([Text.Encoding]::UTF8.GetBytes($pwd))).Replace('-','').ToLowerInvariant()} finally {$md.Dispose()}
        $pwd=$null
        $access=(Invoke-Official 'oauth2/token' @{clientId=$app;clientSecret=$secret;username=$account;password=$digest}).access_token
        $secret=$digest=$null
        if ([string]::IsNullOrWhiteSpace($access)){throw 'invalid'}
        $log.Add('应用与账号授权：成功')
        $stage='门锁关联网关'
        $links=Invoke-Official 'v3/gateway/listByLock' @{clientId=$app;accessToken=$access;lockId=$target;date=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
        if ($null -eq $links.list){throw 'invalid'}
        $gw=@($links.list)
        if ($gw.Count -ne 1 -or [string]$gw[0].gatewayId -notmatch '^[1-9][0-9]*$'){throw 'mismatch'}
        $log.Add('目标门锁：关联到一个网关')
        $stage='网关状态'
        $g=Invoke-Official 'v3/gateway/detail' @{clientId=$app;accessToken=$access;gatewayId=$gw[0].gatewayId;date=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
        if ([string]$g.gatewayId -cne [string]$gw[0].gatewayId -or [string]$g.gatewayVersion -cne '2'){throw 'mismatch'}
        switch ([string]$g.isOnline) {
            '1' {$log.Add('G2 网关：平台显示在线')}
            '0' {$log.Add('G2 网关：平台显示离线；未查询锁状态');return $log.ToArray()}
            default {throw 'invalid'}
        }
        $stage='门锁状态'
        $lock=Invoke-Official 'v3/lock/queryOpenState' @{clientId=$app;accessToken=$access;lockId=$target;date=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
        switch ([string]$lock.state) {
            '0' {$log.Add('门锁：已上锁')}
            '1' {$log.Add('门锁：已解锁')}
            '2' {$log.Add('门锁：平台返回未知，尚未验证实际锁状态')}
            default {throw 'invalid'}
        }
    } catch {
        $reason=switch -Regex ($_.Exception.Message){
            '^(HTTP [0-9]{3}|平台错误码 -?[0-9]{1,9})$' {$_.ToString(); break}
            '^mismatch$' {'未唯一匹配到G2 网关';break}
            '^invalid$' {'返回字段不完整或格式不符';break}
            default {'连接失败或超时，请检查网络及平台状态'}
        }
        $log.Add($stage+'：'+$reason)
    }
    return $log.ToArray()
}

Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
$f=[Windows.Forms.Form]::new()
$f.Text='宠速星 | 通通锁 · 一次性只读验证'
$f.Font=[Drawing.Font]::new('Microsoft YaHei UI',10)
$f.AutoScaleMode='Dpi'
$f.ClientSize=[Drawing.Size]::new(610,475)
$f.FormBorderStyle='FixedDialog'
$f.MaximizeBox=$false
$f.StartPosition='CenterScreen'
function Add-Label($title,$left,$top){
    $label=[Windows.Forms.Label]::new()
    $label.Text=$title
    $label.AutoSize=$true
    $label.Location=[Drawing.Point]::new($left,$top)
    $f.Controls.Add($label)
}
Add-Label '仅向 cnapi.ttlock.com 登录并查询店门锁与 G2 网关。' 20 16
Add-Label '不会开锁、闭锁或修改设置。所有字段遮挡，工具不保存凭证。' 20 46
$titles=@('应用 Client ID','应用 Client Secret','通通锁 App 账号','通通锁 App 登录密码','锁 ID（仅填数字）')
$boxes=foreach($idx in 0..4){
    $y=92+$idx*47
    Add-Label $titles[$idx] 20 ($y+3)
    $box=[Windows.Forms.TextBox]::new()
    $box.Location=[Drawing.Point]::new(206,$y)
    $box.Width=375
    $box.UseSystemPasswordChar=$true
    $box.TabIndex=$idx
    $f.Controls.Add($box)
    $box
}
Add-Label '大陆手机号直接填 11 位。请勿填写开发者密码或门锁密码。' 20 319
Add-Label '锁 ID：在通通锁 App → 锁设置 → 基本信息，取 MAC/ID 斜杠后的数字。' 20 348
Add-Label '平台签发的是账号令牌，并非只读授权；本次工具仅做查询。' 20 377
$go=[Windows.Forms.Button]::new()
$go.Text='只读查询'
$go.Size=[Drawing.Size]::new(135,38)
$go.Location=[Drawing.Point]::new(445,418)
$go.TabIndex=5
$go.DialogResult='OK'
$go.Enabled=$false
$f.Controls.Add($go)
$cancel=[Windows.Forms.Button]::new()
$cancel.Text='取消'
$cancel.Size=[Drawing.Size]::new(110,38)
$cancel.Location=[Drawing.Point]::new(315,418)
$cancel.DialogResult='Cancel'
$f.CancelButton=$cancel
$f.Controls.Add($cancel)
foreach($b in $boxes){$b.Add_TextChanged({
    $go.Enabled=($boxes.Where({[string]::IsNullOrWhiteSpace($_.Text)}).Count -eq 0 -and $boxes[4].Text.Trim() -match '^[1-9][0-9]{0,17}$')
})}
$timer=[Windows.Forms.Timer]::new()
$timer.Interval=900000
$timer.Add_Tick({$f.Close()})
$f.Add_Shown({$f.Activate();$boxes[0].Select();$timer.Start()})
$handler=[Net.Http.HttpClientHandler]::new()
$handler.AllowAutoRedirect=$false
$handler.UseProxy=$false
$handler.UseCookies=$false
$http=[Net.Http.HttpClient]::new($handler)
$http.Timeout=[TimeSpan]::FromSeconds(10)
$http.MaxResponseContentBufferSize=524288

$result=$null
try {
    if($f.ShowDialog() -eq 'OK'){
        $timer.Stop()
        Write-Host '正在向通通锁官方查询，请稍候（最长约 40 秒）...'
        $result=Test-StoreLock ($boxes[0].Text.Trim()) ($boxes[1].Text.Trim()) ($boxes[2].Text.Trim()) ($boxes[3].Text) ($boxes[4].Text.Trim())
    }
} catch {$result=@('查询中止，未获取有效结果。')}
finally {
    $timer.Dispose()
    foreach($b in $boxes){$b.Clear()}
    $f.Dispose()
    $http.Dispose()
    $Error.Clear()
}
if($result){
    [void][Windows.Forms.MessageBox]::Show(($result -join [Environment]::NewLine),'通通锁 | 只读查询结果','OK','Information')
}
