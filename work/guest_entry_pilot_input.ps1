# Independent local pilot: submit only after checking the box.
$ErrorActionPreference='Stop'
if(-not [Console]::IsInputRedirected -or -not [Console]::IsOutputRedirected){exit 1}
$mode=[Console]::ReadLine()
$recover=$mode -ceq 'PILOT_RECONNECT_V2'
if(-not $recover -and $mode -cne 'PILOT_LOCAL_ONLY'){exit 1}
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
$form=New-Panel '宠速星 | 店主现场 · 限时实锁测试' 530
Add-Text $form '仅限现场验收，禁止离店使用。此窗口不会直接开锁。' 22 17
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
if($recover){
    Add-Text $form '接回原场，16:14:55 截止。仍需店主微信当面核对、顾客手动点击。' 22 357
}else{
    Add-Text $form '核验通过后 60 分钟内由店主微信现场确认，测试顾客手动点击，最多一次。' 22 357
}
$present=[Windows.Forms.CheckBox]::new()
$present.Text='我在本店门旁，确认安全并允许本场最多一次真实开锁。'
$present.Location=[Drawing.Point]::new(22,398)
$present.AutoSize=$true
$form.Controls.Add($present)
$form.CancelButton=Add-Button $form '取消' 254 458 136 'Cancel'
$check=Add-Button $form '核对并准备本场测试' 410 458 200 'OK'
$check.Enabled=$false
$update={
    $check.Enabled=($present.Checked -and $fields.Where({[string]::IsNullOrWhiteSpace($_.Text)}).Count -eq 0 -and
      $fields[4].Text.Trim() -match '^[1-9][0-9]{0,13}$')
}
foreach($box in $fields){$box.Add_TextChanged($update)}
$present.Add_CheckedChanged($update)
$form.Add_Shown({$form.Activate();$fields[0].Focus() | Out-Null;[Console]::WriteLine('READY')})
try{
    if((Show-Timed $form 600000) -ne 'OK' -or -not $present.Checked){exit}
    $values=foreach($i in 0..4){if($i -eq 3){$fields[$i].Text}else{$fields[$i].Text.Trim()}}
    [Console]::WriteLine((ConvertTo-Json -InputObject $values -Compress))
} finally {
    foreach($box in $fields){$box.Clear()}
    $values=$null
    $form.Dispose()
}
