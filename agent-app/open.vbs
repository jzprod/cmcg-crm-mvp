' Desktop shortcut: makes sure the server runs, then opens CMCG Agent in its own window
' (an app window: no tabs, no address bar). Chrome when it is installed, otherwise Edge,
' which Windows always has. WhatsApp links go to the WhatsApp Desktop app (whatsapp://).
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
folder = fso.GetParentFolderName(WScript.ScriptFullName)
shell.Run """" & folder & "\start-hidden.vbs""", 0, False
WScript.Sleep 1500
url = "http://127.0.0.1:4820/#view=desk"
chrome = ""
candidates = Array( _
  shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\Google\Chrome\Application\chrome.exe", _
  shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Google\Chrome\Application\chrome.exe", _
  shell.ExpandEnvironmentStrings("%LocalAppData%") & "\Google\Chrome\Application\chrome.exe")
For Each candidate In candidates
  If chrome = "" And fso.FileExists(candidate) Then chrome = candidate
Next
If chrome <> "" Then
  shell.Run """" & chrome & """ --app=" & url, 1, False
Else
  shell.Run "msedge --app=" & url, 1, False
End If
