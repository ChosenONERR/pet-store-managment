Option Explicit
Dim shell, fso, root, identity, node, command
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
shell.CurrentDirectory = root
identity = shell.ExpandEnvironmentStrings("%USERPROFILE%\.ssh\ds160-assistant-prod")
node = "D:\nodejs\node.exe"
If Not fso.FileExists(node) Or Not fso.FileExists(identity) Then WScript.Quit 2
command = Quote(node) & " " & Quote(root & "\storefront\v2\store_bridge.mjs") & " --catalog-watch " & Quote(identity)
WScript.Quit shell.Run(command, 0, True)

Function Quote(value)
    Quote = Chr(34) & value & Chr(34)
End Function
