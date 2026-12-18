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
foreach ($item in @("desk-ar.js", "desk-ar-words.js", "desk-messages.js", "desk-ui.js", "desk.css", "styles.css", "theme.js", "cmcg-logo.png")) { Copy-Item (Join-Path $root "public\$item") (Join-Path $stage "public") }
Copy-Item (Join-Path $root "agent-app") $stage -Recurse
Remove-Item (Join-Path $stage "agent-app\pack.ps1") -Force
Remove-Item (Join-Path $stage "agent-app\release.js") -Force
Remove-Item (Join-Path $stage "agent-app\pack-exe.ps1") -Force
Remove-Item (Join-Path $stage "agent-app\setup.cs") -Force
Copy-Item (Join-Path $root "agent-app\install.ps1") $stage
Copy-Item (Join-Path $root "agent-app\INSTALLATION.md") $stage
if ($KeyFile) { Copy-Item (Resolve-Path $KeyFile) (Join-Path $stage "cmcg-agent-cle.txt") }
# LISEZ-MOI.txt: the addresses, kept after install (the key file is erased once used).
$crmLine = ""
if ($KeyFile) { $crmLine = (Get-Content (Resolve-Path $KeyFile) | Where-Object { $_ -match "^\s*CRM\s*=" } | Select-Object -First 1) -replace "^\s*CRM\s*=\s*", "" }
$readme = @(
  "CMCG Agent" + $(if ($Agent) { " - $Agent" } else { "" }),
  "",
  "Application (sur ce PC) : http://127.0.0.1:4820",
  "  (ou l'icone CMCG Agent sur le bureau ; elle demarre seule avec Windows)",
  $(if ($crmLine) { "CRM (navigateur)        : $crmLine" } else { "CRM (navigateur)        : l'adresse donnee par l'administrateur" }),
  "",
  "Installer : clic droit sur install.ps1 > Executer avec PowerShell.",
  $(if ($KeyFile) { "La cle de l'agente est deja dans ce dossier : l'application se connecte seule au CRM." } else { "Puis collez l'adresse du CRM et la cle de l'agente dans la fenetre." }),
  "Ensuite : Creer mon acces (nom d'utilisateur + mot de passe).",
  "Guide complet : INSTALLATION.md"
)
Set-Content -Path (Join-Path $stage "LISEZ-MOI.txt") -Value $readme -Encoding UTF8
$zip = Join-Path $root "dist\$name.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zip
Write-Host "Created $zip"
