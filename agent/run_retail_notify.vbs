Option Explicit
Dim shell, fso, root, node, runner
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
shell.CurrentDirectory = root
node = "D:\nodejs\node.exe"
runner = root & "\storefront\v2\checkout_retail_notify.mjs"
If Not fso.FileExists(node) Or Not fso.FileExists(runner) Then WScript.Quit 2
WScript.Quit shell.Run(Chr(34) & node & Chr(34) & " " & Chr(34) & runner & Chr(34) & " --watch", 0, True)
