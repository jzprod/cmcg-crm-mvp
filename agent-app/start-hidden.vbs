' Starts the CMCG Agent server without a console window (used at Windows startup).
Set shell = CreateObject("WScript.Shell")
folder = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = folder
shell.Run "cmd /c node --no-warnings server.js >> """ & shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\CMCG-Agent\agent.log"" 2>&1", 0, False
