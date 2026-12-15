# Builds dist\cmcg-agent.zip from this repository: the files an agent laptop needs
# (the Sales Desk code shared with the CRM + agent-app). Run from the repo root:
#   powershell -ExecutionPolicy Bypass -File agent-app\pack.ps1
# One agent's own zip, with her key inside (installs and connects by itself):
#   powershell -ExecutionPolicy Bypass -File agent-app\pack.ps1 -Agent souad -KeyFile dist\keys\souad.txt
# The key file (CRM=..., CLE=..., optional ADMIN=salt:hash) stays out of Git (dist\ is ignored).
param([string]$Agent = "", [string]$KeyFile = "")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$name = if ($Agent) { "cmcg-agent-$Agent" } else { "cmcg-agent" }
$stage = Join-Path $root "dist\$name"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $stage "public") | Out-Null
Copy-Item (Join-Path $root "desk.js"), (Join-Path $root "leads.js") $stage
foreach ($item in @("desk-messages.js", "desk-ui.js", "desk.css", "styles.css", "qrcode.js", "theme.js", "cmcg-logo.png")) { Copy-Item (Join-Path $root "public\$item") (Join-Path $stage "public") }
Copy-Item (Join-Path $root "agent-app") $stage -Recurse
Remove-Item (Join-Path $stage "agent-app\pack.ps1") -Force
Copy-Item (Join-Path $root "agent-app\install.ps1") $stage
Copy-Item (Join-Path $root "agent-app\INSTALLATION.md") $stage
if ($KeyFile) { Copy-Item (Resolve-Path $KeyFile) (Join-Path $stage "cmcg-agent-cle.txt") }
$zip = Join-Path $root "dist\$name.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zip
Write-Host "Created $zip"
