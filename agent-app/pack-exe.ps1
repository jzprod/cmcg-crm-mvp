# Builds a one-file installer (double-click, one button) from a zip made by pack.ps1:
#   powershell -ExecutionPolicy Bypass -File agent-app\pack-exe.ps1               -> dist\CMCG-Agent-Setup.exe
#   powershell -ExecutionPolicy Bypass -File agent-app\pack-exe.ps1 -Agent souad  -> dist\CMCG-Agent-Setup-souad.exe (her key inside)
# Compiled with the C# compiler that ships with Windows (.NET Framework 4). The .exe is not
# code-signed: Windows may show "Windows protected your PC" once (More info > Run anyway).
param([string]$Agent = "")
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$name = if ($Agent) { "cmcg-agent-$Agent" } else { "cmcg-agent" }
$zip = Join-Path $root "dist\$name.zip"
if (-not (Test-Path $zip)) { throw "Run pack.ps1 first: $zip is missing." }
$target = Join-Path $root ("dist\CMCG-Agent-Setup" + $(if ($Agent) { "-$Agent" } else { "" }) + ".exe")
if (Test-Path $target) { Remove-Item $target -Force }
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
& $csc /nologo /codepage:65001 /target:winexe /optimize+ "/out:$target" "/resource:$zip,payload.zip" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll (Join-Path $here "setup.cs")
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $target)) { throw "The installer was not built." }
Write-Host "Created $target"
