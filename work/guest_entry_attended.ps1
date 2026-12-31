# Only launched by the local attended owner host using anonymous pipes.
$ErrorActionPreference='Stop'
if(-not [Console]::IsInputRedirected -or -not [Console]::IsOutputRedirected){exit 1}
if([Console]::ReadLine() -cne 'ATTENDED_LOCAL'){exit 1}
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
function New-Panel($title,$height){
    $form=[Windows.Forms.Form]::new()
    $form.Text=$title
    $form.Font=[Drawing.Font]::new('Microsoft YaHei UI',10)
    $form.AutoScaleMode='Dpi'
    $form.ClientSize=[Drawing.Size]::new(640,$height)
    $form.FormBorderStyle='FixedDialog'
    $form.MaximizeBox=$false
    $form.StartPosition='CenterScreen'
    return $form
}
function Add-Text($form,$text,$x,$y){
    $label=[Windows.Forms.Label]::new()
    $label.Text=$text
    $label.AutoSize=$true
    $label.Location=[Drawing.Point]::new($x,$y)
    $form.Controls.Add($label)
}
function Add-Button($form,$text,$x,$y,$width,$result){
    $btn=[Windows.Forms.Button]::new()
    $btn.Text=$text
    $btn.Location=[Drawing.Point]::new($x,$y)
    $btn.Size=[Drawing.Size]::new($width,46)
    $btn.DialogResult=$result
    $form.Controls.Add($btn)
    return $btn
}
function Show-Timed($form,$ms){
    $timer=[Windows.Forms.Timer]::new()
    $timer.Interval=$ms
    $timer.Add_Tick({$form.Close()})
    $timer.Start()
    try {return $form.ShowDialog()} finally {$timer.Dispose()}
}
$form=New-Panel '宠速星 | 店主现场核对 · 第 1 步' 456
Add-Text $form '本步只查目标锁、网关和锁状态。不会开锁。' 22 17
Add-Text $form '输入仅用于本机向通通锁官方验证，不存盘。请勿在聊天窗口发送。' 22 45
$titles=@('应用 Client ID','应用 Client Secret','通通锁 App 账号','通通锁 App 登录密码','锁 ID（仅数字）')
$fields=foreach($i in 0..4){
    $y=91+$i*46
    Add-Text $form $titles[$i] 22 ($y+3)
    $box=[Windows.Forms.TextBox]::new()
    $box.Location=[Drawing.Point]::new(218,$y)
    $box.Width=392
    $box.UseSystemPasswordChar=$true
    $box.TabIndex=$i
    $form.Controls.Add($box)
    $box
}
Add-Text $form '锁 ID：通通锁 → 设置 → 基本信息 → MAC/ID 斜杠后的数字。' 22 327
Add-Text $form '请站在店门旁，确认现场安全。查询后另有 15 秒的开锁确认窗口。' 22 357
$form.CancelButton=Add-Button $form '取消' 254 393 136 'Cancel'
$check=Add-Button $form '只读核对' 410 393 200 'OK'
$check.Enabled=$false
foreach($box in $fields){$box.Add_TextChanged({
    $check.Enabled=($fields.Where({[string]::IsNullOrWhiteSpace($_.Text)}).Count -eq 0 -and
      $fields[4].Text.Trim() -match '^[1-9][0-9]{0,13}$')
})}
$form.Add_Shown({$form.Activate();$fields[0].Focus() | Out-Null;[Console]::WriteLine('READY')})
try{
    if((Show-Timed $form 600000) -ne 'OK'){[Console]::WriteLine('CANCEL');exit}
    $values=foreach($i in 0..4){if($i -eq 3){$fields[$i].Text}else{$fields[$i].Text.Trim()}}
    [Console]::WriteLine((ConvertTo-Json -InputObject $values -Compress))
} finally {
    foreach($box in $fields){$box.Clear()}
    $values=$null
    $form.Dispose()
}
$status=[Console]::ReadLine()
if($status -ceq 'MATCH'){
    $form=New-Panel '宠速星 | 店主现场确认 · 最多一次' 285
    $form.TopMost=$true
    Add-Text $form '目标：本店已核验门锁。ID 与设备地址匹配，唯一 G2 在线，锁已上锁。' 22 22
    Add-Text $form '这是实际开锁，不是演练。请确保门旁无人受阻，测试后现场确认回锁。' 22 58
    Add-Text $form '最多 15 秒，超时退出。按 Esc 或取消不会开锁。' 22 92
    $safe=[Windows.Forms.CheckBox]::new()
    $safe.Text='我在本店门旁，已确认现场安全，同意现在真实开锁一次'
    $safe.AutoSize=$true
    $safe.Location=[Drawing.Point]::new(22,144)
    $form.Controls.Add($safe)
    $form.CancelButton=Add-Button $form '取消，不开锁' 192 211 178 'Cancel'
    $go=Add-Button $form '确认真实开锁一次' 388 211 225 'OK'
    $go.Enabled=$false
    $go.BackColor=[Drawing.Color]::Firebrick
    $go.ForeColor=[Drawing.Color]::White
    $safe.Add_CheckedChanged({$go.Enabled=$safe.Checked})
    $form.Add_Shown({$form.Activate();$form.CancelButton.Select()})
    try{
        if((Show-Timed $form 15000) -ne 'OK' -or -not $safe.Checked){[Console]::WriteLine('CANCEL');exit}
        [Console]::WriteLine('CONFIRM_ONCE')
    }finally{$form.Dispose()}
    $status=[Console]::ReadLine()
}
$msg=switch -CaseSensitive ($status){
    'AUTH' {'账号授权未通过或连接失败。未发开锁指令。'}
    'TARGET' {'设备身份未核对通过。未发开锁指令。'}
    'GATEWAY' {'未确认唯一在线 G2 网关。未发开锁指令。'}
    'STATE' {'未确认门锁当前已上锁。未发开锁指令。'}
    'blocked' {'核验未通过或已过期。未发开锁指令。'}
    'STOP' {'流程已中止。请现场核对，勿重复操作。'}
    'unlocked' {'平台已返回解锁成功。请现场检查能否开门，再关好门并确认已重新上锁。'}
    'failed' {'通通锁返回失败。未重发，请检查现场及 App 操作记录。'}
    default {'结果未确认。请勿重试，立即检查现场、门锁状态和 App 操作记录。'}
}
[void][Windows.Forms.MessageBox]::Show($msg,'宠速星 | 本次现场测试','OK','Information')
