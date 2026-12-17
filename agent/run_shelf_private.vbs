Option Explicit
Dim shell, fso, root, node, runner, proc, command, batches, batch
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
shell.CurrentDirectory = root
node = "D:\nodejs\node.exe"
runner = root & "\storefront\v2\shelf_private.mjs"
If Not fso.FileExists(node) Or Not fso.FileExists(runner) Then WScript.Quit 2

' IgnoreNew guards scheduled starts; also guard a manually started watcher.
For Each proc In GetObject("winmgmts:\\.\root\cimv2").ExecQuery("SELECT CommandLine FROM Win32_Process WHERE Name='node.exe'")
    If Not IsNull(proc.CommandLine) Then
        If InStr(1, proc.CommandLine, "shelf_private.mjs", vbTextCompare) > 0 Then WScript.Quit 3
    End If
Next
' Never retry an ambiguous cloud write unattended.
Set batches = fso.GetFolder(root & "\outputs\xingban_shelf_private\batches")
For Each batch In batches.SubFolders
    If Not fso.FileExists(batch.Path & "\receipt.json") Then
        If fso.FileExists(batch.Path & "\upload.started") Or fso.FolderExists(batch.Path & "\functions") Then WScript.Quit 4
    End If
Next
command = Chr(34) & node & Chr(34) & " " & Chr(34) & runner & Chr(34) & " --watch"
WScript.Quit shell.Run(command, 0, True)
