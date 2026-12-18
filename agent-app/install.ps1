# CMCG Agent: installation on an agent's Windows laptop (run once, no admin rights).
# Right-click > "Run with PowerShell", from the unzipped cmcg-agent folder.
# - Copies the app to %LOCALAPPDATA%\CMCG-Agent\app (the agent's data stays in
#   %LOCALAPPDATA%\CMCG-Agent\data and is never touched by a reinstall).
# - Starts it silently with Windows, so WhatsApp messages are captured even when
#   the window is closed, and adds a "CMCG Agent" shortcut on the desktop.
param([switch]$Update, [switch]$Auto) # -Auto: started by the .exe installer: no question asked # -Update: started by the app itself (Check for updates): no question, no new window
$ErrorActionPreference = "Stop"
$source = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not (Test-Path (Join-Path $source "desk.js"))) { $source = Split-Path -Parent $source } # run from inside agent-app
$target = Join-Path $env:LOCALAPPDATA "CMCG-Agent\app"

Write-Host "CMCG Agent - installation" -ForegroundColor Cyan

# 1. Node.js 22.13 or newer (it reads the Windows notification list).
$nodeOk = $false
try {
  $version = (& node --version) -replace "^v", ""
  $parts = $version.Split(".") | ForEach-Object { [int]$_ }
  $nodeOk = ($parts[0] -gt 22) -or ($parts[0] -eq 22 -and $parts[1] -ge 13)
} catch {}
if (-not $nodeOk) {
  Write-Host "Node.js (version 22.13 ou plus) est necessaire." -ForegroundColor Yellow
  if ($Update) { exit 1 } # the running app already has a good Node.js: never reached
  $answer = if ($Auto) { Write-Host "Installation de Node.js (une minute)..."; "O" } else { Read-Host "L'installer maintenant avec winget ? (O/N)" }
  if ($answer -match "^[oOyY]") {
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
  } else {
    Write-Host "Installez Node.js LTS depuis https://nodejs.org puis relancez ce script." -ForegroundColor Red
    exit 1
  }
}

# 2. Stop a running copy, then copy the files (data folder untouched).
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like "*CMCG-Agent*server.js*" -or $_.CommandLine -like "*agent-app*server.js*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
# Started at Windows logon, the server's command line is only "node server.js": also stop
# the node process that holds the app's port, or the old code keeps running after an update.
Get-NetTCPConnection -LocalPort 4820 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object {
  $old = Get-Process -Id $_ -ErrorAction SilentlyContinue
  if ($old -and $old.ProcessName -eq "node") { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
}
Start-Sleep -Milliseconds 500
New-Item -ItemType Directory -Force -Path $target | Out-Null
foreach ($item in @("desk.js", "leads.js")) { Copy-Item (Join-Path $source $item) (Join-Path $target $item) -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $target "public") | Out-Null
# Same list as pack.ps1: the colours (theme.js) and the logo too, or the app falls back to pink.
foreach ($item in @("desk-ar.js", "desk-ar-words.js", "desk-messages.js", "desk-ui.js", "desk.css", "styles.css", "theme.js", "cmcg-logo.png")) {
  $file = Join-Path $source "public\$item"
  if (Test-Path $file) { Copy-Item $file (Join-Path $target "public\$item") -Force }
}
Copy-Item (Join-Path $source "agent-app") $target -Recurse -Force
$app = Join-Path $target "agent-app"

# 3. Shortcuts: Windows startup (silent server) and desktop (open the window).
$shell = New-Object -ComObject WScript.Shell
$startup = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath("Startup")) "CMCG Agent.lnk"))
$startup.TargetPath = "$env:WINDIR\System32\wscript.exe"
$startup.Arguments = "`"$app\start-hidden.vbs`""
$startup.WorkingDirectory = $app
$startup.Save()
$desktop = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath("Desktop")) "CMCG Agent.lnk"))
$desktop.TargetPath = "$env:WINDIR\System32\wscript.exe"
$desktop.Arguments = "`"$app\open.vbs`""
$desktop.WorkingDirectory = $app
$desktop.IconLocation = "$env:WINDIR\System32\shell32.dll,160"
$desktop.Save()

# 3b. The agent's own zip holds her key (cmcg-agent-cle.txt): the app connects by
#     itself at first start, then deletes the file. A generic zip has none.
$keyFile = Join-Path $source "cmcg-agent-cle.txt"
if (Test-Path $keyFile) {
  $appHome = Join-Path $env:LOCALAPPDATA "CMCG-Agent"
  New-Item -ItemType Directory -Force -Path $appHome | Out-Null
  Copy-Item $keyFile (Join-Path $appHome "cmcg-agent-cle.txt") -Force
  Write-Host "Cle de l'agente trouvee : connexion automatique au CRM." -ForegroundColor Green
}

# 3c. A note on the desktop: where the app is and what to do next.
$crm = ""
if (Test-Path $keyFile) { $crm = (Get-Content $keyFile | Where-Object { $_ -match "^\s*CRM\s*=" } | Select-Object -First 1) -replace "^\s*CRM\s*=\s*", "" }
if (-not $Update) {
  $note = @(
    "CMCG Agent", "",
    "Ouvrir l'application : icone CMCG Agent sur le bureau",
    "Adresse de l'application (sur ce PC) : http://127.0.0.1:4820",
    $(if ($crm) { "Adresse du CRM : $crm" } else { "Adresse du CRM : donnee par l'administrateur" }), "",
    "1. La premiere fois : cliquez sur Creer mon acces (nom d'utilisateur + mot de passe).",
    "2. L'application demarre seule avec Windows.",
    "3. Mises a jour : roue des reglages > Check for updates."
  )
  Set-Content -Path (Join-Path ([Environment]::GetFolderPath("Desktop")) "CMCG Agent - Infos.txt") -Value $note -Encoding UTF8
}

# 4. Start now and open the window.
Start-Process "$env:WINDIR\System32\wscript.exe" -ArgumentList $(if ($Update) { "`"$app\start-hidden.vbs`"" } else { "`"$app\open.vbs`"" })
Write-Host "Installe. L'application s'ouvre : collez l'adresse du CRM et la cle de l'agent." -ForegroundColor Green
Write-Host "Donnees de l'agent : $env:LOCALAPPDATA\CMCG-Agent\data (sauvegardes dans ...\CMCG-Agent\backups)"
