# Sales Desk: release notes, deployment and rollback

The Sales Desk is a new tab in the CRM. It replaces the paper prospect sheet (N° | Téléphone | Nom | Niveau | Formation | Ville | Statut) for prospects that agents enter themselves: incoming calls, WhatsApp, walk-ins, referrals and paper sheets.

Meta Instant Form leads that arrive through Google Sheets stay on the existing **Leads** screen. The two flows are kept apart. Duplicate checks search everything, so a phone number already in either flow, or a phone number belonging to an existing student, is always flagged.

The existing CRM, the Leads screen and the paper fallback are unchanged and stay available.

## 1. What ships

| Area | Files |
|---|---|
| Server logic (pure functions) | `desk.js` (new) |
| HTTP routes, roles, reminder worker | `server.js` (modified) |
| Agent / manager / admin UI | `public/desk-ui.js`, `public/desk.css` (new); `public/index.html`, `public/app.js` (modified) |
| Isolation from the old flows | `integrations/index.js`, `leads.js`, `public/leads-ui.js`, `public/sw.js` (small guards) |
| Tests | `test/desk.test.js` (new, 22 tests); `test/sheet-feedback.test.js` (one fixed date replaced by a relative one) |

**Endpoints.** All routes are under `/api/desk/`:
- `GET data`
- `GET duplicates`
- `POST leads`
- `GET|PATCH leads/:id`
- `POST leads/:id/{action,interest,tap,assign,registration}`
- `POST tasks/:id`
- `POST appointments/:id`
- `POST import`
- `POST notices/read`
- `POST assign`
- `GET team` (manager and admin)
- `GET marketing` (admin)
- `POST config`

**Server-side protections:**
- Every write checks the user's role and lead ownership.
- Every write requires the `X-CMCG-Desk: 1` header and a same-origin `Origin` (CSRF).
- Writes are rate-limited: 240/min for writes, 90/min for duplicate lookups, 10/min for imports.
- Edits carry a revision number. A stale edit gets HTTP 409, so it can never silently overwrite another user's change.

## 2. Data and migration

**No SQL migration is needed, and nothing is destructive.**
- The CRM stores one JSON document in the existing `crm_state` table, or in the JSON file in development. The table is not altered.
- New keys are added to the document the first time the new code reads it. Defaults are filled in by `normalizeDesk`.

| New key | Content |
|---|---|
| `crmLeads[]` with `desk: true`, `source: "desk"` | Desk prospects, stored in the existing leads collection. No parallel table. Extra fields: `rev`, `history[]`, `interests[]`, `fit`, `attribution.provenance = "declared_by_agent"`, `registration`, `doNotContact`, `channel`. |
| `deskTasks[]` | Callbacks, follow-ups and RDV confirmations. Stored in UTC; displayed in Africa/Casablanca. |
| `deskAppointments[]` | RDV records with status history: fixé, à confirmer, confirmé, reporté, annulé, non présenté, visité. |
| `deskNotices[]` | In-app notifications, for example "inscription à vérifier" for managers. |
| `settings.desk` | Feature flag, rollout list, lists, hours, capacity, formation rules, goals, permissions. |
| `students[].crmLeadId` | Set only when a manager or admin verifies a registration and links a real student. |

Existing leads, students, payments, Meta mappings and sheet settings are not modified.

**City list (December 2026).** `settings.desk.cities` is now the centre's zone followed by "Autre ville" (default: `Tanger`, `Autre ville`). A stored list still equal to the first version's 13 suggestions is replaced by that default the next time the settings are read; a list the admin edited is kept, with "Autre ville" added at the end. **No existing lead is reclassified by this change**: a lead is only classified out of zone when an agent sets its city or clicks "Autre ville".

## 3. Environment variables

| Key | Required | Purpose |
|---|---|---|
| `CRM_MANAGER_USER` | Optional | Login for the sales manager (Responsable). Leave unset if you don't need a manager account yet. |
| `CRM_MANAGER_PASSWORD` | With the line above | A long, unique password. |
| `CRM_MANAGER_LABEL` | Optional | Display name; defaults to "Responsable commercial". |
| `SALES_DESK_DISABLED` | Optional | Set to `1` to switch the Desk off for everyone, including admin, without a code change. Remove it or set `0` to switch back on. |

The existing variables (`CRM_USER`, `CRM_PASSWORD`, `CRM_SALES_*`, `DB_*`, push and integrations keys) are unchanged.

Reminders reuse the existing push worker. They run when `CRM_PUSH` is not `0`, and push notifications are delivered only if VAPID keys are already configured.

**What each role can reach.** The manager account can open **only** the Sales Desk:
- It cannot open students, payments, integrations or reports.
- Apart from `/api/desk/*`, `GET /api/state` and push subscription, every API route returns 403 for it.

## 4. Deployment steps

Pushing to `main` on GitHub redeploys production on Hostinger automatically. Do it only after the backup in step 1.

1. **Back up first.**
   - In the CRM, open **Data & backup** → **Download backup** and keep the JSON file somewhere private.
   - Optionally, also download a Hostinger files backup.
2. **(Optional) Add the manager variables** in Hostinger → Node.js app → Environment variables.
3. **Push the commit to `main`** and wait for the Hostinger deployment to finish. The Desk ships **switched off** (`settings.desk.enabled = false`):
   - Agents see nothing new.
   - Admin sees a new "Sales Desk" tab.
4. **Check as admin:**
   - The old **Leads** screen still loads and still lists the form leads.
   - **Sales Desk → Réglages** opens.
   - The storage badge still says **MySQL database**.
5. **Pilot with one agent.**
   - In **Réglages → Activation**, tick "Activer le Sales Desk pour les agents" and tick only that agent.
   - Agents not ticked keep the old screen only.
6. **Check the pilot agent's view** (on their phone if possible):
   - They see the Desk on login, and the "Écran Leads" link takes them back to the old screen.
   - Enter one real prospect, set a callback and check it appears in **Aujourd'hui**.
7. **Widen the rollout** by ticking more agents. If no agent is ticked, the Desk is enabled for **all** agents.

## 5. Rollback

Use the lightest level that solves the problem. Data entered in the Desk is kept at every level.

| Level | How | Effect |
|---|---|---|
| 1. Hide from agents | Admin: **Réglages → Activation**, untick the switch. | Agents go back to the old Leads screen on their next refresh and stop receiving Desk push reminders. Admin and manager keep access to the data. |
| 2. Kill switch | Set `SALES_DESK_DISABLED=1` in Hostinger and restart the app. | The Desk is off for every role, all `/api/desk/*` calls are refused and the reminder worker stops. All isolation guards stay active. |
| 3. Code revert | `git revert <commit>` and push. | The Desk code is removed; its JSON keys stay in the document, unused. **Read the warning below first.** |

**Warning about level 3.** The guards that keep Desk prospects away from the old flows are part of this commit. After a revert, Desk prospects:
- appear on the old Leads screen as ordinary leads;
- trigger the old "new lead" alerts;
- **can be picked up by the direct Meta Conversions API queue**, if direct CAPI is enabled in **Integrations**.

So before a level-3 revert, either:
- keep the Desk switched off with level 1 or 2 instead; or
- turn direct CAPI off in **Integrations** first, and decide what to do with the Desk prospects.

The Google-Sheet feedback is not affected: Desk prospects are never sheet-eligible, because their `source` is not `form`.

## 6. Backups

- MySQL keeps the **last 25 versions** of the CRM document in `crm_state_backups`, and adds one before each write.
- The Desk saves every cell edit, so with several agents typing, 25 versions can cover only a few minutes of activity.
- **Download a JSON backup from Data & backup every day** during the rollout, and always before changing settings in bulk or importing paper sheets.
- A longer automatic history, for example one snapshot per hour kept for 48 hours, would need a change in `storage.js`. It is **not** part of this release.

## 7. Tests and verification

`npm test` runs **198 tests, all passing**: the 99 existing tests, the 33 Desk tests, the 9 WhatsApp-message tests (section 10), the 32 agent-app tests (section 9), the 3 theme tests the 16 tests of the ads score and of the RDV changes (section 11) and the 6 update and USB-phone tests (section 12). The Desk tests include an HTTP end-to-end run against a real server process, with:
- the admin, Wiam (basic auth), the manager and Souad (agent link) logins;
- a restart in the middle, to check that a callback persists.

| Spec test | How it is covered | Status |
|---|---|---|
| 1. New lead | Logic test + HTTP create | Passing |
| 2. Duplicate phone | Logic + HTTP `/duplicates`. The other agent sees the owner and a first name only, and nothing is created. | Passing |
| 3. Callback tomorrow 15:30 | Task in the agenda queue, notifications and the supervisor view | Passing |
| 4. Callback without a date | "Sans date" queue; no time is invented | Passing |
| 5. RDV | Appointment record, calendar, lead stage, opening hours, slot capacity and conflicts | Passing |
| 6. Missed RDV | History kept, follow-up created and reschedulable | Passing |
| 7. BV | Attempt logged; an existing RDV and the stage are untouched; nothing auto-scheduled | Passing |
| 8. Inscrit | Pending until a manager or admin links a real student; unpaid is never counted as revenue | Passing |
| 8b. Isolation | Desk prospects never enter the CAPI queue and are never sheet-eligible (real integrations module, fake network) | Passing |
| 9. Attribution | Meta identifiers preserved; placement never guessed; Desk prospects marked "déclaré par l'agent" | Passing |
| 10. Filter "RDV aujourd'hui" | Only that day, accurate count | Passing |
| 11. Permissions | Another agent's lead → 404; agent on `/team`, `/marketing` or `/config` → 403; manager on `/marketing`, integrations or students → 403; the manager's `/api/state` contains no ad data and no agent links | Passing |
| 12. Reliability | Callback task persists across a server restart and shows on next open | Passing (push delivery to a real phone **not verified**) |
| 13. Concurrent editing | Stale revision → 409; nothing overwritten | Passing |
| 14. Regression | Full existing suite passes; `/api/state` regression; old Leads screen checked in a browser | Passing locally (production MySQL **not verified**) |
| 15. Mobile | Scripted run on an emulated 390×844 phone in Edge: add a prospect, call and WhatsApp links, status sheet, "Demain" callback, no horizontal overflow | Passing (no physical phone tested) |

## 8. Known limitations

**By design:**
- **One pipeline per person.** A prospect interested in two formations is one lead with an interests list, not two pipelines.
- **The Desk does not show Google-Sheet / Meta form leads.** Those stay on the Leads screen, as requested.
- **Placement and creative are never guessed** for Desk prospects. Their attribution is what the agent declared, labelled as such.
- **No automatic messages from the CRM.** The Desk opens `tel:` and WhatsApp links only (`web.whatsapp.com/send`, `whatsapp://send` or `wa.me`). The server never sends WhatsApp, SMS or email. A tap on a link is logged as a tap, not as a conversation. One exception, asked for by the centre and limited to the laptop app: the confirmation of an RDV the agent has just booked is typed and sent by the app in the agent's own WhatsApp (section 10).

**Pending work:**
- **Undo** (Ctrl+Z / button) covers the agent's own field edits in the current session. Status actions are corrected by choosing a new status, and history keeps both.
- **CSRF header check** applies to the new `/api/desk/*` routes only. The older routes keep their existing protection, unchanged.
- **Storage** is the existing single JSON document. That is fine for thousands of prospects. If volume grows a lot, moving to dedicated MySQL tables would be the next step.

**Blocked on external data:**
- **Marketing costs** show as "indisponible" until Meta spend is in the CRM, by importing the daily report or syncing in **Integrations**. Costs are never shown as 0 when unknown.

**Not verified:**
- **Push notifications:** reminders are computed and persisted, and the code reuses the existing push sender. Delivery to real devices has not been tested in this release.

## 9. Agent laptop app (CMCG Agent) and the "Agent reports" page

### What it is

`agent-app/` is a small local app that runs on each agent's Windows laptop, at `http://127.0.0.1:4820`. It reuses `desk.js`, `leads.js` and the Desk UI, but stores its prospects **on the laptop** (`%LOCALAPPDATA%\CMCG-Agent`), with hourly and daily backups. It:
- **captures WhatsApp messages** by reading the Windows notification list (`wpndatabase.db`, read-only): the WhatsApp app for Windows (WhatsApp Web toasts from Edge/Chrome are read too, but WhatsApp Web is not the supported setup);
- **reads the WhatsApp chat list in one click** (built-in capture, `agent-app/capture.ps1`): it finds the WhatsApp window (WhatsApp Desktop, or a browser showing WhatsApp Web), captures it even behind other windows (`PrintWindow`) or minimized (shown without focus, then minimized again), crops it to the chat-list frame the agent drew once, and reads it with Windows OCR. Pasted screenshots (Win+Shift+S, Ctrl+V) still work as a fallback. Every number is checked against the agent's list (new / known / name only / to check). Images stay in a temporary folder and are deleted after reading;
- **calls** through `tel:` (Windows Phone Link) and WhatsApp (a separate **Appel WhatsApp** button). In the CRM it opens the chat and the agent clicks WhatsApp's call icon. In the laptop app it is one click: `POST /api/agent/wacall {leadId}` runs `agent-app/wacall.ps1`, which opens `whatsapp://send`, brings WhatsApp to the front (restored if minimized), OCRs the chat header and verifies the lead by one of: the number; the CRM name if it was not on screen before; for a contact saved under another name, a chat **different from the one shown before the link**, read twice (a number that is not on WhatsApp leaves the previous chat, so no click); or the chat name learned that way on an earlier call (`state.waNames[leadId]`, kept on the laptop, never reported nor sent to the page). The header is read again on the still screen just before the click. It finds the header icons by shape along that line (no fixed coordinates; layout checked: narrow menu + three same-size icons, even gaps), waits for a still screen, checks nothing covers the point, and clicks once. Any doubt: no click, the reason is returned and the agent clicks. The script prints flags, plus the chat name when a saved contact was recognised (for `waNames`); its screenshots go to a temp folder that Node deletes. `{leadId, test: true}` does everything but the click. `doNotContact` leads are refused (409). Test hooks: `CMCG_AGENT_FAKE_WACALL=<file>` (no WhatsApp, the number is appended to the file) and `CMCG_AGENT_WACALL_DRYRUN=1` (everything but the click). WhatsApp has no call deep link and its Windows app exposes no UI Automation content, so screen reading is the only route; a WhatsApp redesign can make it fall back to the manual click;
- **opens WhatsApp** in the WhatsApp app for Windows (`whatsapp://send?phone=…&text=…`): the chat opens in its one window. The app itself opens in its own window (`--app`, Chrome if installed, else Edge), not in a browser tab;
- **pre-fills WhatsApp messages and attaches the centre's files** (section 10). The files are read from a folder, by default `Documents\CMCG Médias` (can be a Drive/OneDrive folder, changed in ⚙). One click puts the template's files on the Windows clipboard (`Set-Clipboard -LiteralPath`, paths passed through an environment variable) while the chat opens; the agent presses Enter for the text, then Ctrl+V and Enter;
- **shows what the listener heard** ("Écoute WhatsApp", from the status pill): the last 30 messages since the app started, kept in memory only, with the outcome. A **saved contact** (name, no number in the notification) is listed, never created; the agent types its number and adds it. Counters (WhatsApp notifications since start, and how many were one person's message) help find a notification problem;
- **reports counts** to the CRM every 5 minutes and **copies every prospect** there every 10 minutes (detailed sync, below);
- **has logins**: each agent creates her own access, and the admin login opens every account of the PC (below).

Installation and daily use, in French: [agent-app/INSTALLATION.md](agent-app/INSTALLATION.md). The package is built with `powershell -ExecutionPolicy Bypass -File agent-app\pack.ps1`, which writes `dist\cmcg-agent.zip`.

### What reaches the CRM

**The counts report** (every 5 minutes, `POST /api/agent-app/report`, one per agent of the PC). Per Casablanca day and per ad code: new leads (auto / screenshot / manual), returning chats, people contacted and reached (each person once, on the first day), call attempts, call and WhatsApp taps, RDV booked, visits, no-shows, registrations declared by the agent, lost statuses, lost reasons, and the first-reply time in opening hours. It also sends a snapshot of the agent's current work and the listener's health.

The counts report never carries a phone number, name, message, note or id. `agent-reports.js` enforces this: it accepts only whitelisted keys, whole numbers, dates, known ad codes and configured reasons, and refuses everything else with a 400.

RDV, visits and declared registrations become **anonymous outcomes** (`source: "agent_app"`, no name, no phone):
- on the **ad** when the code is known, and on the **agent** otherwise;
- so they feed Performance, the ad quality score and the agent closing score.

The laptop always resends its last 120 days. The CRM then **replaces** that agent's app outcomes inside the window, so corrections apply and nothing is counted twice.

### Logins (December 2026)

The app opens on a login screen (`agent-app/lib/auth.js`).
- **Admin:** username `admin`, with the password chosen at the first connection of the PC (`config.adminLogin`, scrypt hash). An app connected before logins existed asks for it once (`POST /api/auth/admin-init`). The admin opens any account of the PC (`POST /api/auth/open`), gives a new password (`/api/auth/reset`, which ends that agent's sessions) and changes the admin password (`/api/auth/admin-password`). Only the admin can reconnect the PC to the CRM or download the full backup.
- **Agents** create their own access (`POST /api/auth/register`: name, username, password; Internet needed). The app asks the CRM (`POST /api/agent-app/agents`) to link the username to an agent, in this order: the agent who already has this username; the PC's key agent when she ticks « Je suis … » (once); an active agent with the same name and no username; otherwise a new agent (`createdVia: "laptop"`), set **inactive in the lead distribution**, so she gets no Meta leads and no thank-you-page slot until the admin turns her on. The username is how the CRM knows her.
- Each session sees only its agent's prospects (Desk visibility; the WhatsApp call, send and read routes check the owner). New WhatsApp prospects heard by the listener go to the agent who logged in last. One counts report is sent per agent of the PC.
- Sessions are random 32-byte tokens kept in memory, in an `HttpOnly; SameSite=Strict` cookie, ending after 12 h without activity. 5 wrong passwords for a username pause it for a minute; 30 in all within 10 minutes pause everyone.
- Logged out, the app answers only `GET /api/agent/status` (`configured`, `login`, `needAdmin`, `adminSet`, `version`, `build`: no data), `/api/auth/*` and the first connection.

### Detailed sync (December 2026)

Every 10 minutes (`syncEveryMinutes` in the CRM's app config) the laptop sends `POST /api/agent-app/sync`. It carries every Desk prospect changed since the last successful sync, with all its fields (history, notes, first message, qualification), its reminders and RDV, and the ids of prospects removed by an undone import (`agent-app/lib/sync.js`). Batches hold at most 150 prospects, 5000 rows and about 4 MB. Everything is sent again once a day. The watermark moves only after a success, so nothing is lost offline.

`applySync` (`agent-reports.js`) stores them in `crmLeads`, `deskTasks` and `deskAppointments` (no parallel table), with `origin: "laptop"`, `laptopId` and `syncedAt`:
- only for agents the key may act for (its own agent and agents with a username), and only with valid ids, phones and statuses, as plain JSON (no `__proto__`, short strings, small lists);
- never over a CRM record (another origin); reminders and RDV only for that laptop's own copies;
- never as a Meta lead: `source: "desk"`, Meta ids emptied, `meta` removed. CAPI, the sheet feedback, push alerts, redistribution and the WhatsApp webhook all skip them. They create no lead outcomes (`leads.js`), because the counts report already gives the ad results;
- a registration is never taken as decided from the laptop (verified or rejected becomes pending). One verified or rejected in the CRM is kept, with its student, on every later sync.

In the CRM the copies are **read-only**. Every Desk write returns `409` ("Ce prospect est suivi dans l'application CMCG Agent…"), except the registration check, and so do the old lead routes. They are left out of the call queue, the reminders, bulk reassignment and transfers. The Desk table shows a **PC** badge with the last sync time. The marketing report counts them in the "Sales Desk" group only, never in the Meta group.


### CRM changes

| Route | Who | What |
|---|---|---|
| `GET /api/agent-reports?from&to` | admin | Data for the **Agent reports** page |
| `POST /api/agent-app-keys` `{agentId}` | admin | Creates a laptop key, shown once (`cmcg_…`). Only its SHA-256 is stored. |
| `DELETE /api/agent-app-keys/:agentId` | admin | Revokes the key |
| `GET /api/agent-app/config` | laptop key (Bearer) | Agent name, ad codes, formations, hours, lost reasons |
| `POST /api/agent-app/report` | laptop key (Bearer) | The counts report (rate-limited to 60 per minute); `agentId` names an agent of the PC (default: the key's agent) |
| `POST /api/agent-app/agents` `{username, name, claim}` | laptop key (Bearer) | Links an access created on the laptop to a CRM agent (Logins, above) |
| `POST /api/agent-app/sync` | laptop key (Bearer) | The detailed sync (above) |

The laptop app's own routes, on `127.0.0.1` only (Host check, plus the `X-CMCG-Desk` header and a same-origin `Origin` for every write): `POST /api/capture/window` (capture and read, or the whole window once for drawing the frame), `POST /api/capture/area` (the frame, validated), `POST /api/agent/media?name` (raw upload copied into the media folder under its own name, never overwriting; mp4, mov, m4v, 3gp, jpg, png, webp, pdf, and audio: mp3, m4a, ogg, opus, wav, aac; 100 MB), `DELETE /api/agent/media/:id`, `POST /api/agent/media/clipboard` `{ids}` (up to 5 files), `POST /api/agent/media/open`, `POST /api/agent/media/folder` `{path}` (absolute path only), `POST /api/agent/heard/:id/add` `{phone}` (adds a saved contact the listener heard), `POST /api/agent/wacall` `{leadId}` (one-click WhatsApp call, see above), `POST /api/agent/wasend` `{leadId, template, text, fileIds}` (the RDV confirmation sent by the app, section 10; `test: true` verifies the chat and presses no key). `GET /api/agent/status` also returns `build` (server start + newest page-file date): an open window whose build differs reloads itself when no field is focused and no popover is open, so an update never runs old page code.

**State.** The CRM state gets two new keys, `agentReports` (per agent) and `agentSync` (per laptop: name, key agent, last sync, number of copies). Agents get `appKeyHash`, `appKeyCreatedAt` and `appKeyLastUsedAt`, and `username` (plus `createdVia: "laptop"` when the laptop created them). The laptops' copies are ordinary `crmLeads` / `deskTasks` / `deskAppointments` rows with `origin: "laptop"`, `laptopId` and `syncedAt`. No migration is needed. Key hashes are removed from the sales and manager views of `/api/state`.

**Agent reports page** (admin only), scoped by the reporting period:
- KPI tiles;
- daily chats in the app against Meta conversations from the ad sync, to show missed leads;
- a table by ad code, with spend, cost per lead and per RDV, and quality score;
- a table by agent, with laptop health, first reply, calls, RDV, visits, registrations, live to-do and closing score;
- lost reasons;
- laptop key management.

### Rollback

- **Stop one laptop:** revoke its key. Its data stays on the laptop; its copies stay in the CRM, read-only.
- **Remove the laptop copies:** delete the `crmLeads`, `deskTasks` and `deskAppointments` rows whose `origin` is `"laptop"`, and `agentSync`. They have no outcomes; only a student created by verifying one of their registrations points to them.
- **Remove the feature:** revert the commit. The `agent_app` outcomes already stored stay in `state.outcomes` and keep counting in Performance. To remove them, delete the outcomes whose `source` is `"agent_app"` (there is no button for this).

### Limits and what is not verified

- **What the listener misses.** It only sees what WhatsApp shows as a Windows notification. There is no notification when the laptop is off or asleep, for the chat open on screen, for muted chats, or without message previews. There is often none while the WhatsApp window is in front. That is why the guide asks for a screenshot sweep three times a day.
- **Why not WhatsApp Web.** web.whatsapp.com sends `Cross-Origin-Opener-Policy: same-origin-allow-popups`, which clears the tab name, so a link cannot reuse the WhatsApp Web tab: every click opens a new tab (checked in headless Chrome against a local page sending the same header: 3 clicks, 3 tabs; 1 tab without the header). The WhatsApp app for Windows opens chats in its one window.
- **Pasting files into WhatsApp** from the clipboard (files copied as a file list) was not tested with real WhatsApp. Fallback: open the media folder and drag the file into the chat.
- **Undocumented Windows format.** The Windows notification database is not a documented Microsoft API, and a Windows update could change it. If it does, the listener reports `error` and the Agent reports page shows it. The screenshot sweep keeps working.
- **Meta comparison.** Meta's "messaging conversations started" is not exactly the same thing as chats. The 85% and 60% thresholds are rules of thumb, and Meta data can lag by a day.
- **Declared registrations.** A registration in the report is the agent's declaration, not a payment.
- **The agent's own messages.** A chat the agent wrote to can rise to the top of WhatsApp's list. The sweep unticks known chats she opened from the app in the last 24 hours, but the sweep itself does not detect the messages she sends directly from WhatsApp (since 1.6.0 the follower does, for prospects of the list: "Last in touch on top").
- **The log file** (`%LOCALAPPDATA%\CMCG-Agent\agent.log`) is not rotated.
- **Logins live in the app's memory.** After a restart of the PC or the app, everyone logs in again. Accounts (scrypt hashes) are in the laptop's data file and its automatic backups; the downloaded backup leaves the hashes out, so after a restore the admin gives each agent a new password.
- **One-way sync.** The CRM never sends a change back to the laptop. A registration verified or rejected in the CRM stays in the CRM's copy; the laptop still shows it as requested.
- **Deletions.** The only deletion on the laptop (undoing an import) goes with the next sync, and the CRM removes only that laptop's own copies. A copy whose registration the CRM verified or rejected is kept.
- **Built-in capture.** It needs the WhatsApp window to exist (it may be behind other windows or minimized). A minimized window flashes on screen for about a second while it is captured. If WhatsApp moves to a screen with a different scaling, or changes size a lot, the agent redraws the frame (**Recadrer**). Media files are not in the backups.
- **Not verified on a real agent laptop.** These were not tested: real prospects messaging a real WhatsApp Desktop, and Phone Link calls. What was verified:
  - on this development PC: toasts generated with PowerShell, real Windows OCR on a synthetic chat-list image, the UI in Edge, and reports to a local CRM;
  - the built-in capture against a **fake** WhatsApp-like window (an Edge app window with its own title, at 150 % scaling): read while covered by another window and while minimized (and minimized again), cropped to the frame, 4 chats read, the number in the open conversation not read. It was not run against a real WhatsApp window;
  - the file buttons and template attachments with a fake clipboard (2 files, in order). The real `Set-Clipboard` call and pasting into WhatsApp were not run, so as not to overwrite the clipboard of this PC;
  - WhatsApp toasts with a synthetic notification database (WhatsApp Desktop handler, plus groups, summaries and other apps that must be ignored);
  - in the tests: a synthetic notification database, and an end-to-end run of the laptop app and the CRM as two server processes.

## 10. WhatsApp messages and centre location (CRM and laptop app)

**Screens (December 2026 restyle).** `public/desk.css` uses two accents sparingly, pink (main action, selection) and light blue (links, focus, table headings); status colours keep their meaning. The prospect's card is a centred window (`drawerHtml`: action tiles, then two columns). The status picker and its steps are one centred window (`.dk-pop.dk-win`, about 78% of the screen wide; a bottom sheet under 760 px) with one icon widget per status. A new RDV shows a short celebration (`celebrate`: confetti, the date, RDV fixed today, weekly goal from `stats.progress.weeklyRdv`); it is display only, counts nothing, is skipped for a reschedule and reduced when the system asks for less motion.

**What it does.** A prospect's window (a centred popup, opened by the pink **Options** button of the row), the **Aujourd'hui** cards and **PROSPECT SUIVANT** show a green **suggested message** for where the prospect is: first message (new), missed call (no answer since the last call), RDV confirmation (new RDV), RDV reminder (RDV today or tomorrow, 16 h after the last RDV message), missed RDV, follow-up (in discussion, callback or visited, nothing sent for 48 h). The drawer also has **Autres messages**, **📍 Localisation** (address, Maps link, access video link), **Copier le numéro** and, in the laptop app, the file buttons.

A click opens WhatsApp with the text **pre-filled**: `whatsapp://send?phone=…&text=…` in the laptop app (WhatsApp app for Windows), `https://wa.me/<phone>?text=…` in the CRM (it hands over to the WhatsApp app of the computer or phone). The agent reads it and presses Send, and the history says "Message « … » ouvert dans WhatsApp (envoi par l'agent, non confirmé)". **Nothing is sent automatically, with one exception in the laptop app: the RDV confirmation** (below).

**RDV confirmation sent by the laptop app.** The RDV popover has a checkbox, on by default and remembered per browser (`localStorage` `cmcg-desk-rdv-send`), that lists what will go. After a successful booking or reschedule, `sendRdvInfo` (`public/desk-ui.js`) renders the template whose situation is `rdv` (default `confirmation_rdv`) and:
- in the laptop app, calls `POST /api/agent/wasend`. The server takes the number from the local lead (404 unknown, 409 `doNotContact`), resolves up to 5 files in the media folder, and runs `wacall.ps1 -Send`: the same on-screen verification of the chat as the one-click call, then the text is put on the clipboard, pasted and sent with Enter, then the files (`Set-Clipboard -LiteralPath`), pasted, WhatsApp's preview awaited (its green Send button, bottom right) and Enter pressed. The text is never put in the `whatsapp://` link: an attempt stopped before verification must leave no draft. Before every key WhatsApp must be the foreground window; if another window took the front it is brought back (three times at most) and the chat header is read again, same chat or stop. A stop half-way is reported with its stage (`enter`: text typed, not sent; `files`: text sent, files on the clipboard; `send-files`: files waiting in the preview) and a message that says what is left to do;
- in the CRM in a browser, or when the app refuses to send, shows a small "RDV fixé ✓" step with the manual message button.

The tile **Infos du RDV** in the prospect window sends the same thing again on request. `logTap` stores `auto: {text, files, filesSeen}` (counts and booleans only, never the text) and the history reads "Message « … » envoyé dans WhatsApp par l'application (texte + n fichier(s))", with "à vérifier" when the send was not seen on screen. It means sent from this PC, never received or read. The report to the CRM is unchanged (counts only). Test hook: `CMCG_AGENT_FAKE_WASEND=<file>` appends `{phone, text, files}` as a JSON line and presses no key.

**Code.** `public/desk-messages.js` (shared by the browser and Node): the default templates, the variables (`{prenom} {nom} {agent} {formation} {rdv} {date} {heure} {centre} {adresse} {maps} {video}`; `{rdv}` = "demain, samedi 12 décembre à 15h00", `{date}` = "samedi 12 décembre", `{heure}` = "15h00"; a line whose date, time or link is empty is dropped), the attached-file patterns (`normalizeFiles`, `matchFiles`: start of the file name, accents and case ignored, 5 at most), the situation rules and the settings validation. `desk.js`:
- adds `center` and `messages` to the Desk config (admin, or a manager allowed to edit the settings);
- `logTap` records the template and sets `lead.lastMessage` = `{id, when, at}`; a WhatsApp call (`channel: "wacall"`) is logged as a call with `via: "whatsapp"`; a message sent by the laptop app adds `auto` (see above);
- the lead view gets `lastMessage` and `nextRdv`.

**Settings.** Sales Desk → Réglages → **Messages WhatsApp et centre**: centre name, address, Google Maps link, access video link (http/https only), up to 15 templates (label, "suggéré quand", attached files, text). The default confirmation, reminder and location templates attach `localisation`. The laptop app receives them with its config (every hour, or at once with "Envoyer maintenant").

**State.** `settings.desk.center`, `settings.desk.messages` and `lead.lastMessage`. If `messages` was never saved, the default templates apply. No migration is needed.

**Rollback.** Revert the commit. The stored keys are then ignored.

**Qualification, focus mode and last steps (December 2026).**
- *Who does not qualify.* Four reasons, each one enough: **Pas intéressé** (`not_interested`), **Autre ville** (`other_city`, qualification `hors_zone`), **Clic par erreur** (action `ad_mistake`: status `not_qualified`, qualification `clic_erreur`) and **Pas le niveau** (`not_qualified`, qualification `niveau`). Wrong number and "autre raison" stay under "Autres". No new lead status was added, so the Leads screen, the Meta feedback and the sheet mapping are untouched.
- *City.* Two choices on the sheet, Tanger or Autre ville. `fitFor` uses the formation's own rule when it has one (all cities, or its own list) and otherwise the zone in `settings.desk.cities`. Setting "Autre ville" on a lead still being worked (`new`, `no_answer`, `callback`, `contacted`, no active RDV) classifies it at once (`applyZone`); a lead with an RDV, a visit or a registration is never closed by its city. Putting the city back in the zone reopens it. A paper import keeps the status written on the sheet (`skipZone`).
- *Focus mode.* On by default in the table: leads with `lost: true` in the payload (the four lost statuses, or do-not-contact) are hidden, the three lists that only contain them disappear, and the counts follow. Turning it off is remembered in the browser for the current day only (`localStorage` key `cmcg-desk-focus-off`). A search that matches hidden leads says so. It is a display filter: nothing is deleted and the reports are unchanged.
- *Reopen.* Action `reopen` (tile "Rouvrir", or "Annuler" right after a closing) puts a lost lead back to the status it had before, from its history; a previous `booked` or `callback` becomes `contacted` because the closing cancelled the RDV or the reminder, and these are not recreated. It adds no call attempt.
- *Last steps, at the centre.* "Inscrit" is no longer a call result. The prospect's window has a part "Au centre": **Est venu au centre** (action `visited`: the active or missed RDV becomes `visite`; with no RDV the visit is logged as event `visit`, and no RDV is invented) and **S'est inscrit** (action `registered`, unchanged: pending until a manager links the student). The list "Venus, pas inscrits" is the old "Visités" filter (`visites`).
- *New leads.* A lead in the "Nouveaux" list shows a flame with the time since it arrived (animated under one hour). The table is sorted newest first.
- *WhatsApp intro.* Action `wa_intro` (widget "Intro WhatsApp", key W): the agent declares that she sent her introduction on WhatsApp (text or voice message) and is waiting for the answer. No new lead status: the lead becomes `no_answer` with `outcome.code = "wa_intro"`. Accepted only for a `new` or `no_answer` lead (400 otherwise, and the widget is not shown). It is a contact attempt: the person counts as contacted, never as reached, and the laptop report does not count it as a call. While the answer is awaited (24 h, `INTRO_WAIT` in `desk.js`) the lead leaves "À contacter" and PROSPECT SUIVANT, sits in the list "Intro WhatsApp" (flag `intro`) and its next action is "attendre"; after 24 h it returns as a follow-up ("Intro WhatsApp sans réponse … : appeler"). When the laptop listener hears a message from that number, `recordRecontact` records it whatever the delay, sets `introReplyAt` and creates the follow-up "A répondu à l'intro WhatsApp : appeler". The CRM sends nothing, and the history says the intro was declared by the agent. Limit: an answer is only detected by the laptop app, from the WhatsApp notification; on the web CRM alone the agent changes the status herself.
- *Status window after WhatsApp.* A click on the WhatsApp discussion button (or on the "first message" template) opens the status window 1.2 s later, so it is waiting when the agent comes back. It says "De retour de WhatsApp", marks "Intro WhatsApp" as suggested for a lead nobody has reached, and, like the status window everywhere since 1.4.0, has the "Rien n'a changé" exit (Esc), which closes it and notes nothing. With the phone on the USB cable the discussion opens on the phone (`POST /api/agent/usb/chat`), not in WhatsApp on the PC. The other templates (RDV confirmation, reminders, follow-ups) do not open it.
- *Marketing page.* "Adéquation" shows how many unfit leads said they clicked the ad by mistake (`fit.misclick`, part of `fit.unfit`). The laptop app's report to the CRM still sends one "not qualified" count: mistaken clicks are **not** separated per ad code there.

**Call from the agent's own phone by QR code: removed (CMCG Agent 1.3.0).** The "QR" button, its window and `public/qrcode.js` are gone; the phone on the USB cable replaces it (section 12). Old history lines (`via: "qr"`, "Numéro affiché en QR code") stay readable, and `logTap` still accepts the channel from a page loaded before the change.

**Old WhatsApp lists (December 2026, laptop app only).** An agent's WhatsApp Business labels ("RDV" = people who had an appointment, "Paid" = people who paid) can be imported without mixing them with the leads being worked. Button "Importer une liste" → choose the list → show the label in WhatsApp Business → "Lire l'écran" / "Lire la suite" (the same screen reading as the WhatsApp capture) → a contacts file (.vcf or Google/Outlook .csv) for chats WhatsApp shows by saved name only → "Vérifier" (dry run) → "Confirmer l'import". Rules (`importWhatsAppList`, `undoImport`, `importsFor` in `desk.js`):
- A new number becomes a lead with `archived: true`, `imported: {batchId, kind, label, at, lastAt}`, status `contacted` (no new status value) and next action "Ancien contact". It appears only in the cards "Anciens RDV" / "Anciens clients" (shown when not empty) and in search results after the working list. It is never in Tous / À contacter / PROSPECT SUIVANT, never counted as a new lead, a first response, an ad lead or an open lead in the laptop report.
- A number already in the Desk is never duplicated: it keeps its status and only gets an `importTags` mark ("+ ancien client « Paid »"). A person can be in both lists.
- Nothing is invented: an old RDV creates no appointment (date and attendance unknown); "Paid" is shown as "payé (déclaré)" and creates no payment or registration.
- The first real action (status, callback, RDV…) or a new message from the person brings the lead back to work (`reactivated` in the history). A note alone does not.
- Each import is a batch that can be undone ("Annuler cet import"): leads nobody has worked on since are removed, the others stay; marks on existing leads are removed (`import_undone`).
- The contacts file is read in memory by `agent-app/lib/contacts.js` (exact name first, then a unique prefix of 4+ characters because WhatsApp cuts long names with "…"; a name with several numbers is never guessed) and is not stored. Nothing of the import is sent to the CRM.
- Not yet tried on a real WhatsApp Business label list: the screen reading is the capture's, already used on the chat list.

**Two colour themes (December 2026).** The switch next to the bell in the Desk header offers "Rose" (the original rose and light blue, still the default) and "CMCG" (the logo's royal blue #27387F, green #0F8A44 and orange #E6883D, with the real logo in the header and in the agent app's bar; on a phone only the globe-and-arrow mark). The choice is kept in the browser (`localStorage` "cmcg-theme"); `public/theme.js`, loaded in `<head>`, puts `data-theme="cmcg"` on `<html>` before the page is drawn. All Desk and agent-app colours are tokens on `:root` in `desk.css` (the `--dk-pink*` names now mean "main accent"); `:root[data-theme="cmcg"]` only overrides existing tokens. Status colours keep their meaning in each theme; "new" is orange in the CMCG theme. `test/theme.test.js` checks that every token used is defined, that text pairs keep 4.5:1 contrast in both themes, and the saved choice. Two near-invisible fixes to the original theme came with it: hint grey #6e7391 → #686d8b and green tint #e8f6ec → #ebf7ee (they were 4.35:1 and 4.497:1).

**Courses and levels of studies (December 2026).** The course list comes from Groupes & paiements (programmes) plus Réglages → "Autres formations"; the centre's courses are Compta, Compta complète, RH, RH Executive and Cours de soutien. The default levels are now "Sans niveau", "2ème année collège", "3ème année collège", "Tronc commun", "1ère année bac", "2ème année bac", "Bac", "Bac+2", "Licence / Bac+3", "Master / Bac+5": from the 2nd year of collège up, anything below is "Sans niveau". A Desk list still equal to the first version's default is replaced by this one; a list changed by the centre is kept. "Sans niveau" never qualifies, whatever the formation (`fitFor`: non éligible). Like "Autre ville", writing it on a prospect still being worked (new, no answer, callback, contacted; no active RDV; not an old contact; not a paper sheet) closes it as not qualified (qualification `niveau`, reason "Sans niveau"); a level corrected later reopens a prospect closed only for that (`applyLevel`). "Pas le niveau" chosen by the agent is not reopened by a level change. Values already on leads (e.g. "Sans bac") are kept as they are.

**Ad code from "Ref:" (December 2026, laptop app).** The ads' welcome message carries "Ref: <code>": the first word after "Ref:" ("Réf :", any case, 2 to 12 letters or digits) is the lead's ad code, known by the CRM or not (`refCode` in `agent-app/lib/capture.js`; messages without "Ref:" are read as before). It is read by the listener (live, and on start what is still in the Windows notification list), by the WhatsApp capture (chat-list previews: a preview cut by WhatsApp, "Ref: A…", is not taken unless it is a known code) and in the listener log. A known prospect without a code gets the code of a later "Ref:" message (`setAdCode`: a code is never replaced; history "Code pub … (Ref)"). For a message that came while the PC was off, whose preview does not show the Ref, the prospect window has "Lire la Ref (code pub)": `wacall.ps1 -Read` opens the chat, checks on screen that it is this prospect (the checks of the one-click call), reads the chat with Windows OCR and prints its lines; nothing is clicked or typed, and only the code is kept (the text is neither stored nor logged). A code the CRM does not know yet stays on the laptop and is reported as "no code" until the CRM has it.

**Aujourd'hui: results of the day first (December 2026).** The tab opens on "Résultats du jour": new messages (prospects received today), people who wrote again today, people contacted today, RDV taken today, visits, registrations declared today. Then "Prospects du jour" (received or written again today), with one tab per situation (À contacter, À rappeler, Sans réponse / BV, Intro WhatsApp, RDV pris, Venus / inscrits, Perdus), the ones to contact first; then PROSPECT SUIVANT and the agenda as before. "Tous les prospects →" opens the full table. PROSPECT SUIVANT now serves today's new messages before the older new prospects (those stay oldest first: none is forgotten).

**Deliberately not built.**
- Automatic sending beyond the RDV confirmation above (one message to one prospect, triggered by the agent's own booking, in her own WhatsApp): no broadcasts, no marketing sends, no chatbots, no AI replies, nothing from the server. Bulk or unsolicited sending is a WhatsApp ban risk.
- A direct "WhatsApp call" link: WhatsApp has none. The chat opens and the agent clicks the call icon.
- Live location: not possible from a PC. A Google Maps link is used.

### Backups, restore, quick messages, waiting statuses (December 2026)

- **Daily files outside the app**: every hour the laptop rewrites the day's `cmcg-agent-YYYY-MM-DD.json` (restorable) and `cmcg-agent-prospects-YYYY-MM-DD.csv` (Excel, `;`, UTF-8 BOM, formula-safe cells) in `Documents\CMCG Agent - Sauvegardes` (OneDrive Documents first). 60 days kept. Code: `agent-app/lib/backup.js`, `Desk.prospectsCsv`.
- **Restore from the CRM**: `GET /api/agent-app/restore` (Bearer key) returns the laptop copies of the key's agent and of laptops connected with that key, with their tasks and RDV. A PC with no prospects calls it when it connects (new PC, replaced key). Admin buttons in ⚙: Récupérer depuis le CRM, Importer une sauvegarde, Sauvegarder maintenant, Ouvrir le dossier. `Backup.merge` only adds or replaces with a newer `updatedAt`; it never deletes and skips ids removed by an undone import.
- **CRM downloads**: `GET /api/agent-reports/data?agentId=…&format=csv|json` (admin) behind Prospects (Excel) / Backup (.json) on Agent reports.
- **Quick messages**: `state.quickMessages` on the laptop, per agent (`/api/agent/quick`, 50 per agent, 5 files each). Sent through the phone on the USB cable (`/api/agent/usb/message`) when it is on, else through `/api/agent/wasend`; the history logs `template: "perso"` with the message name. Not synced to the CRM (in the laptop backups).
- **Waiting statuses**: actions `location_wait` and `thinking` keep `status: "contacted"`, set `qualification.code = "qualifie"`, `lead.waiting = {code}` and one open follow-up two (open) days later. Any other action except a note clears `waiting`. No new status value, so the Meta CAPI, sheet feedback and sync status lists are unchanged.

## 11. Ads score and RDV changes (December 2026)

### The ads score

The centre's standard is **1 RDV for 10 prospects**. `Desk.adsReport(state, { agentId, from, to, agents })` computes the score from the prospects themselves, not from the counts report. It feeds two screens:
- **« Mes résultats »** in the Desk and in the laptop app (card « Score des pubs »): the agent's own prospects received in the last 30 days, in total and per ad code;
- **Agent reports** in the CRM (card "Ads score"): every Desk prospect received in the reporting period, that is the laptops' copies and the prospects entered in the CRM's own Desk, in total, per ad code and per agent.

Each prospect falls in one class (`adsClass`). Imported old lists are left out.

| Class | When | In the score |
|---|---|---|
| `rdv` | an RDV was booked and is not cancelled, or the person came, or a registration is pending or verified | yes |
| `lost` | not interested | yes |
| `junk` | off-target: other city, not qualified, wrong number | yes |
| `stale` | first contact 3 days ago or more, still no RDV | yes |
| `pending` | first contact less than 3 days ago, nothing decided | no |
| `fresh` | never contacted (opening a phone or WhatsApp link is not a contact) | no |

- `judged = rdv + lost + junk + stale` and `score = rdv / judged × 10`, so 1.0 is the standard.
- **Verdict.** `early` under 10 judged prospects. `good` when `rdv × 10 ≥ judged`. Below the standard it is `bad` only when bad luck is an unlikely explanation: the binomial probability of so few RDV, if the true rate were 1 in 10, is under 10 %. Otherwise it is `watch`. In practice 0 RDV is `watch` up to 21 judged prospects and `bad` from 22; 1 RDV is `bad` from 38.
- **Cause**, below the standard: `ad` when 40 % or more of the judged prospects are off-target (« Mauvaise pub », "Bad ad"), else `follow` (« Suivi à revoir », "Follow-up to review").
- Twenty new prospects nobody has contacted therefore give « Trop tôt », never a bad ad. They are counted apart. `freshLate` (still uncontacted 3 days after they arrived) is shown as a warning on both screens: without it, leaving prospects uncontacted would keep a score from ever turning bad.
- Per agent, CRM only: her off-target share against the other agents' (`junkOthers`). `junkFlag` is raised when she closes clearly more prospects as off-target than the others: 15 points more or above, 10 judged prospects or more on both sides, and a one-sided two-proportion z of 1.645 or more.

The thresholds are in `ADS_RULE` (`desk.js`): `per: 10, minJudged: 10, matureDays: 3, junkHigh: 0.4, sure: 0.1, windowDays: 30`.

### A booked RDV is never changed silently

`rdvChangeGuard` (`desk.js`, on the server) asks a non-supervisor for a written reason before any of the actions below. The reason is `rdvReason`: at least 6 letters or digits, with at least 3 different characters.

| What the agent does | `effect` |
|---|---|
| Cancels the RDV | `cancel` |
| Moves it, from the RDV card or by booking another RDV on a prospect who has one | `move` |
| Closes the prospect while the RDV is active: not interested, wrong number, not qualified, clicked by mistake, other city out of zone, or « Ne plus contacter » | `close` |
| Notes « Venu au centre » more than 2 hours before the RDV time | `early` |

Without a valid reason the route answers `400 { needReason: true, effect, appointment }` and writes nothing: `applyAction` snapshots the prospect and restores it when an action is refused. The Desk then opens a window that names the administrator (`config.adminName`, "Jawad" by default; set in the CRM's Desk settings and sent to the laptops with the rest of the config) and sends the request again with the reason. Moving an RDV to the slot it already has is refused.

The reason is stored on the event (`rdv_cancelled`, `rdv_rescheduled`, or `rdv_attended` with `early: true`) together with `asked`, `bookedAt` and `via`, and in the appointment's own history. Admins and managers of the CRM are not asked. On a laptop everybody is asked, the admin session included, so the admin's list shows every change.

### What the admin sees (Agent reports)

`GET /api/agent-reports` also returns `ads` and `rdvChanges` (`Desk.rdvChanges`). Both are computed from the Desk prospects the CRM holds: the laptops' copies (detailed sync, section 9) and the prospects of the CRM's own Desk.
- **Ads score**: the overall verdict, a table per ad code, and a table per agent with the off-target flag.
- **RDV changed after booking**: per agent, the RDV booked, still planned, day passed with no result, came, no-show, cancelled, moved and the show rate; then every change with its date, the agent, the prospect, the RDV as it was, what changed and the reason the agent wrote. A change made before this release has no reason and is shown that way.
- **Flags**, each one a reason to look and not a proof: `cancelled` (5 RDV booked or more and 30 % or more cancelled), `no_show` (5 RDV with a result or more and under 40 % came), `no_result` (3 RDV or more whose day passed over 24 hours ago with no result).

**RDV are counted per booking** (`rdvChains`). An RDV that is moved stays one booking; cancelling and booking again makes a second one; a cancelled booking is no longer counted in « RDV fixés » (Desk numbers and counts report). The format of the counts report is unchanged.

Also changed: « Ne plus contacter » on a prospect with an RDV now takes the prospect out of the « RDV » status when it cancels the RDV; the synced copy of a very long history keeps its first 100 and last 300 lines (it used to keep the first 400, losing the newest).

### Limits

- **"Came to the centre" and "no-show" stay the agent's word.** Compare the list with the centre's own register. A fake RDV later marked "no-show" only shows through a low show rate.
- **The reason is checked for length and variety, not for truth.** Someone has to read the list.
- **The laptop is not tamper-proof.** Its data is a plain JSON file and its times come from the PC clock. Someone technical with access to the PC could edit it, and each sync replaces the CRM's copy of that prospect. The CRM keeps no append-only log of RDV events.
- **A WhatsApp intro with no answer counts as a contact.** After 3 days without an RDV the prospect counts against the score.
- **The thresholds are choices, not measurements.** Review `ADS_RULE` and the three flags after a few weeks of real numbers.
- **What the CRM cards cover.** Sales Desk prospects only. A laptop that is off shows its last copy. Meta form leads worked in the old Leads screen are not Desk prospects: they are not in this score and keep the existing quality score (Performance).

## 12. Updates of the laptop app from GitHub (December 2026)

- **In the app**: ⚙ → **Check for updates** (`GET /api/agent/update`, `POST /api/agent/update/install`, `agent-app/lib/update.js`). It reads `cmcg-agent-latest.json` from the latest GitHub release of `jzprod/cmcg-crm-mvp`. Same version: nothing is offered. Newer: the zip of release `agent-vX.Y.Z` is downloaded, checked, unpacked in `%LOCALAPPDATA%\\CMCG-Agent\\updates`, and its own `install.ps1 -Update` replaces the program files and restarts the server. The data folder is untouched. Any logged-in account may start it. Nothing goes through the CRM server.
- **Trust**: the note is signed with Ed25519. The private key stays in `dist\\keys\\update-signing-key.pem` (ignored by Git); the public half is `agent-app/update-key.pub.pem`. The zip must have the signed size and SHA-256. A note signed by another key, changed after signing, or a different zip is refused (4 tests in `test/update.test.js`).
- **Publishing**: raise `version` in `agent-app/package.json`, commit, then `node agent-app/release.js --publish`. It refuses uncommitted changes, an already released version, and any file in the package that is not in Git. It pushes the tag only, never `main`, so the CRM is not redeployed by a release.
- **Limits**: the repository is public, so the package is too (it holds no key and no data). Losing the signing key means one manual reinstall per PC. A PC still on 1.0.0 has no update button: it needs the zip one last time. The real install step (the installer replacing a running app) was run on the development PC only.

### The phone on a USB cable (CMCG Agent 1.2.0, extended in 1.3.0)

Off by default; turned on per PC in ⚙ → **Calls through the phone (USB cable)** (`agent-app/lib/adb.js`). The app downloads Google's `adb` once from `dl.google.com` into `%LOCALAPPDATA%\CMCG-Agent\platform-tools`. Voice and microphone stay on the phone, so the headset is paired with the phone only. The phone needs USB debugging, "Always allow from this computer" and no lock code (the app wakes it and lifts a code-less lock screen; with a code it says the phone is locked).

The app drives WhatsApp like a finger: it reads the phone's screen (`uiautomator dump`), finds a button by its id or its label (English, French, Spanish, Arabic) and touches it (`input tap`). Things that sit in the conversation itself (an old call, a position already sent, a voice message being played) carry the same labels and are never touched. Phone actions run one at a time (a hang-up asked while a position is being sent waits for it). Nothing is reported as done unless the phone showed it.

| Action | Route | What the phone does | Believed when |
|---|---|---|---|
| **Appeler** | `POST /api/agent/usb/call` | dials (`am start -a android.intent.action.CALL`); refused while a call is already running | the command was accepted |
| **Appel WhatsApp** | `POST /api/agent/usb/call {whatsapp}` | opens the chat, touches Call → Voice call; refused while a call is already running | WhatsApp's call screen is up |
| **Raccrocher** | `POST /api/agent/usb/hangup` | SIM call: the end-call key. WhatsApp call: the red button of its call screen, or of the strip it shows above its other screens; behind another app, WhatsApp is brought back to the front first | the call is over (WhatsApp's call service has stopped); with no call nothing is pressed |
| **Localisation** | `POST /api/agent/usb/location` | opens the chat, paperclip → Location → Send your current location; works during a call; refused while a voice message is recording or paused | WhatsApp closed its map and came back to the chat |
| **Vocal** | `POST /api/agent/usb/voice {action}` | `start`: holds the microphone, slides it up to the padlock, then left, and releases (if the lock did not take, that slide is WhatsApp's "cancel", so nothing can leave by mistake); `pause`, `resume`, `send`, `cancel`: the matching button. Refused during a call | the phone records (start), stopped recording and shows its microphone again (send, cancel) |

A position or a voice message that left is written in the prospect's history (`tap`, `template: "position"` or `"vocal"`, `via: "phone"`), on the prospect the recording was started for. A question asked by Android (permission, GPS) is left to the agent.

How the app knows what the phone is doing, without trusting its own clicks: a SIM call is `mCallState` in `dumpsys telephony.registry`; a WhatsApp call is its call service in `dumpsys activity services` (`VoiceFGService`); a voice message being recorded is the last `rec start` / `rec stop` line of WhatsApp in `dumpsys audio` (a call also uses the microphone, as `src:VOICE_COMMUNICATION`, and does not count). While WhatsApp records, its screen cannot be read (`uiautomator` finds no idle state): pause, send and delete are touched where they are known to be (middle, where the microphone was, opposite side) and checked in that journal; paused, the screen is read again. The hold on the microphone needs `input motionevent` (Android 10 and later); on a phone without it the app says to start the recording on the phone.

**In the Desk** (`public/desk-ui.js`): the status window opens as soon as the phone is told to dial and shows a bar "Pendant l'appel": Raccrocher, Vocal (with Pause / Reprendre, Envoyer, delete and a running time; the controls stay at the bottom of the screen if the window is closed), Localisation, one button per quick message of the agent, and "Tous les messages". A quick message is built from components that are clicked or dragged into the text (`{prenom}`, `{nom}`, `{formation}`, `{rdv}`, `{date}`, `{heure}`, `{adresse}`, `{maps}`, `{video}`, `{centre}`, `{agent}`), plus `{position}` (the phone's current position, sent after the text, never written in it) and files of the media folder; a preview shows the result for the prospect. A message may be files only. Text and files still go through WhatsApp Desktop on the PC (`/api/agent/wasend`); only the position, the voice message and the calls go through the phone.

**Tested on a real phone** (one OPPO, Android 10, 720x1600, WhatsApp Business in English, test number only), at the level of `lib/adb.js` and once through the app's own buttons: Appeler; Appel WhatsApp (repeatedly); Raccrocher for a SIM call (1 s) and for a WhatsApp call on its call screen, behind a chat, with the screen asleep (about 5 s) and behind the home screen (about 11 s); the refusal of a second call; Localisation, alone and during a WhatsApp call (15 to 17 s, most of it WhatsApp's map finding the position); Vocal start (9 to 12 s), pause, resume, send and delete; Vocal refused during a call; Localisation refused during a voice message. **Not tested**: WhatsApp in French, Spanish or Arabic (the ids do not depend on the language, the labels are a fallback), the standard WhatsApp app (`com.whatsapp`), other phone models and Android versions, an answered call (the test number never picked up, so the call screen was only seen ringing), and a phone protected by a code.

That phone turns its screen off after 30 seconds and refuses the "stay awake while plugged in" setting from the PC: the app wakes it before each action, which costs a second or two. Developer options → **Stay awake** on the phone avoids it.

## 13. "Call now" and "call back" windows, ranking, messages through the phone, RDV message, no scrolling, the list first, two numbers, WhatsApp names, old discussions (CMCG Agent 1.4.0)

### The "call now" window for a new prospect

**What it does.** When the WhatsApp listener creates a new prospect and the agent is free, a window comes in front of every other program: who wrote, a clock running since the message arrived, a big animated **Appeler maintenant** button, and two smaller ones, **Dans 5 min** and **Fermer**. A click, or the **Space** key whatever program is in front, starts the WhatsApp call: through the phone on the USB cable when that is on (`Adb.openWhatsApp`), else through WhatsApp on the PC (`WaCall.callWhatsApp`). The page then opens that prospect's status window. Nothing is called without that click or that key.

**Code.** `agent-app/lib/alert.js` is the engine (queue, waits, counts, ranking texts). `agent-app/alert.ps1` is the window (WPF, Windows PowerShell 5.1, which Windows 10 and 11 both have); it gets its texts as base64 JSON in the environment variable `CMCG_ALERT`, takes Space with `RegisterHotKey`, and writes its answer on its first output line before it plays its "bravo" screen, so the call starts while the confetti falls. `agent-app/server.js` wires it (`alerts.offer(lead.id)` in the listener, `alertCall`, routes below).

**Rules.**
- Only for a prospect nobody has contacted (`neverContacted`: status `new`, not "do not contact", no result noted, no call and no WhatsApp opened from the app) that arrived less than 2 hours ago (`FRESH_MS`). It is checked again when the window is about to show.
- The agent is busy, so the window waits and looks again every 10 seconds, when: a call is running on the USB phone, a voice message is being recorded, or a window of the app is open (status, RDV, message; the page says so with `?busy=1` on its status poll, believed for 3 minutes at most so a forgotten window does not hold the alert for ever).
- One window at a time. After a call asked from the window, 20 seconds of quiet before the next one.
- **Dans 5 min** asks again 5 minutes later. **Fermer** (or Esc) drops it for that prospect. Left unanswered, the window closes after 45 seconds and comes back 5 minutes later, 3 times at most.
- Space only counts once the window has been there 1.2 seconds, and the window waits up to 6 seconds for a pause in typing before it shows, so a Space meant for another program does not start a call.
- The history says a call was started (`tap`, channel `wacall`) only when the phone or WhatsApp took it. Its result is still the agent's to note; the prospect stays `new` until she does.

**What makes "now" the answer worth giving.** The window shows the agent's **series** (her answers "Appeler maintenant" in a row; "Dans 5 min" and "Fermer" put it back to zero, an unanswered window does not), her share of the day, her best series, and after a call a short bravo screen (how fast she was, the new series, a record when it is one). These are counts of her answers to the window and nothing else: they are not call results, they are not written in any prospect's history and they change no report.

**Sound.** The app has its own two sounds (`agent-app/sounds/`, generated by `make-sounds.js`: a cash-register sound when the window appears, rising bells on bravo). ⚙ → "Sound of a new lead" links another file of that PC (wav, mp3, m4a, wma, aac; 5 MB at most) or turns the sound off. The file stays on the PC. No third-party sound is shipped in this public repository.

**Routes** (laptop, logged-in account): `POST /api/agent/alert {on}`, `POST /api/agent/alert/sound {pick | path | builtin | none}`, `POST /api/agent/alert/test` (shows the window with a made-up prospect: it calls nobody and counts nothing). `GET /api/agent/status` carries `alert: {on, waiting, showing, sound, stats, ranking}`. Events for the page: `alert-calling` (at once) and `alert-call` (the result).

**Test hooks.** `CMCG_AGENT_FAKE_ALERT=<file>` appends what the window would show as a JSON line and answers with the content of `<file>.answer`; `alert.ps1 -Shot <png> [-Won]` draws the window off screen.

### The day's ranking between agents

**Rule.** Agents are ranked by the **share** of their new prospects they called at once, never by the number, because they do not receive the same number of prospects: `now / (now + later + closed)`. One count per prospect, by the agent's **first** answer to its window (`now`, `later`, `closed`); a window nobody answered counts neither for nor against (`missed`). Equal shares: the one with more immediate calls is ahead; equal there too: same place. An agent with no answer yet today is not ranked. The counts start again each day (the PC's local date); the series and its record do not.

**What the agent sees.** A pill in the app's top bar ("Classement : 2e sur 3 · 83 %") that opens the full list; in the window, her place and what it takes: "Encore 2 appels immédiats pour prendre la 1re place" (`toFirst`: the fewest immediate calls in a row after which nobody is strictly ahead of her; when the leader is at 100 % that cannot be computed and the text says so), or the calls needed to gain one place (`toNext`); on the bravo screen, the place she just took or kept.

**Data flow.** Every 2 minutes, and right after an answer, each PC posts its own agents' counts to the CRM: `POST /api/agent-app/ranking` (Bearer app key), body `{version: 1, day, agents: [{agentId, now, later, closed, missed, streak, best}]}`. Numbers and a day only: nothing of the prospects. The CRM stores them in `state.agentReports[agentId].callNow` (`applyCallNow` in `agent-reports.js`; the route writes only when a count changed) and answers with the day's rows of every active agent, which the PC merges with its own fresh numbers (`rankingRows`, `Alert.rankingOf`). It is a separate route because the report route refuses unknown fields.

**In the CRM.** Agent reports has a card **"Call now" ranking · today** (`callNowCard` in `public/agent-reports-ui.js`): place, agent, called at once (bar, share, "n of m prospects"), put off, closed, unanswered windows, series, what it takes to reach first place, last update. The day is Casablanca's.

**Deployment order.** The ranking between PCs needs this version of the CRM. A PC whose CRM does not have the route yet gets a 404: it ranks the accounts of that PC only, says so in the list, and asks again every 30 minutes. Nothing else of the app depends on it.

**Limits.**
- The counts are what each PC says. The laptop is not tamper-proof (section 11).
- An agent who presses "Appeler maintenant" and hangs up at once keeps her share: the ranking measures the answer to the window, not the conversation. Read it next to the calls noted and the RDV.
- An agent who works on two PCs the same day has two sets of counts; the CRM keeps the last one sent.

### Location video

One video file of the PC, linked once by its path: ⚙ → **Location video** → "Choose video…" (Windows' own file window) or "Paste a path" (`POST /api/agent/location-video`, `state.locationVideo`, `Media.linkVideo`: an existing mp4, mov, m4v or 3gp file, 100 MB at most). In a quick message, the component **Vidéo de localisation** (`{video_localisation}`, under "À joindre") sends that file after the text and the other files, through the phone on the USB cable (`/api/agent/usb/message`) or, without it, through WhatsApp on the PC (`/api/agent/wasend`), both with `locationVideo: true`. Nothing is picked in the phone's gallery and the page never names a path. Not linked, moved or deleted: the message does not leave at all and says why (a text that announces a video without it is worse). The link is per PC and is not sent to the CRM.

### Order of the quick messages

In « Messages rapides », arrows move a message one place and a handle drags it; her own messages and the centre's are two lists, each with its own order. The status window's buttons follow it. Stored per agent on the laptop (`state.quickOrder`, `POST /api/agent/quick/order {ids}`), kept in the backups (`Backup.merge` keeps an order the PC already has), not sent to the CRM. A message she has not placed comes after the others.

### Messages through the phone (on whenever the phone is on)

**Rule.** When "Calls through the phone" is on (`usbCalls`), everything the Desk sends leaves through the phone as well, and WhatsApp on the PC is not opened: the message of an RDV, the quick messages, the centre's messages and files in the prospect's window, "Infos du RDV", the messages of the call bar, and "Discussion", which opens the chat on the phone's screen and types nothing (`POST /api/agent/usb/chat`, `Adb.openChat`). `byPhone()` in `public/desk-ui.js` decides. ⚙ → Calls through the phone → **Messages** sends them back to WhatsApp on the PC for that PC (`POST /api/agent/usb/messages {on}`, `config.usbMessages`, told to the screens as `usbMessages` in the status). One link to WhatsApp on the PC is left on purpose: "Ouvrir WhatsApp sur ce PC", in the window shown when the phone did not send.

**How a text leaves** (`Adb.sendMessage`). WhatsApp's own link (`wa.me/<number>?text=`) writes the text in the chat. The app touches « Send » only when it knows that what waits in the field is this text and nothing else:
- a plain text (Latin letters, digits, usual punctuation; `plainText`): the phone's screen dump shows it back, and it must be the same;
- any other text (emoji, Arabic, a backtick, a text without a letter): the dump shows an empty field, so the app opens the chat alone first, requires it **empty** (microphone shown, no « Send »), then opens the link and requires the same chat name. A draft the agent left in the chat is never sent: "Un texte est déjà écrit dans cette discussion…" (`stage: "draft"`).

Then it waits for the microphone to come back in place of « Send » (`textSeen`).

**How a file leaves.** The file stays on the PC: it is copied once to `/sdcard/CMCG-Agent/<hash>/<name>` (kept out of the gallery), and WhatsApp is asked to share that file to that chat (`ACTION_SEND` with the chat's `jid`). « Send » is touched only when WhatsApp proposes this chat alone. The file counts as sent only when WhatsApp is back in the same conversation **and** the end of the conversation has changed (`chatTail`, `newEnd`: read from the bottom, so the keyboard going down does not look like a new message). Back in the conversation without a new end, the answer is "WhatsApp est revenu à la discussion sans que le fichier y apparaisse…" and the file is not written in the history as sent. Photos in a row that all look the same cannot be told apart: the app then says to look at the phone, it does not say "sent".

**Not tried on a real phone yet.** This was written against what the earlier real-phone runs showed (a video reported as sent that was not in the chat; a text with emoji refused; a picture after which WhatsApp did not come back to the conversation). The new rules are tested with a pretend phone only (`test/phone-message.test.js`, `Adb.pretendPhone`). Until a run on a real phone to the test number, sending a file through the phone is unproven; when the app cannot confirm, it says so.

### The message of an RDV: chosen, changed, or none

In "Fixer un RDV", under the note, **Message envoyé une fois le RDV fixé** is a list: the confirmation first (the centre's message for the situation "RDV fixé"), then the centre's other messages, then the agent's own quick messages, then **Ne rien envoyer**. Under the list, the text as the prospect will read it, with the day and the hour chosen so far. **Modifier le texte** opens that text for this RDV only: the words in braces are still replaced, and the template itself does not change. Her choice is kept on that PC for the next RDV (`localStorage` key `cmcg-desk-rdv-msg`; the old checkbox's `cmcg-desk-rdv-send = "0"` is read as "nothing").

Code: `rdvChoices`, `rdvChosenKey`, `rdvPick`, `rdvSendHtml`, `sendRdvInfo(leadId, pick)` in `public/desk-ui.js`. The history names the message that left (`template` = its id, or `perso` with its name for one of hers). When the send fails, the window "RDV fixé" says why and offers **Réessayer par le téléphone** and **Ouvrir WhatsApp sur ce PC**. In the CRM in a browser nothing leaves by itself: the list chooses the text of the button that opens WhatsApp.

### The "time to call back" window

**What it does.** A callback the agent programmed in « À rappeler » (a delay, a day, a date and an hour) brings up the same big window as a new prospect when its hour comes: "C'EST L'HEURE DE RAPPELER", who, what was planned and a clock running since that hour, her note, a big **Rappeler maintenant** button (the Space key too), **Dans 5 min**, **Dans 10 min**, **Autre durée** (15 min, 30 min, 1 h, or her own number of minutes, 24 h at most) and **Fermer**.

**Rules** (`scanCallbacks`, `dueCallback` in `agent-app/server.js`; `remind`, `askCallback`, `callbackViewOf` in `agent-app/lib/alert.js`).
- Looked for every 15 seconds: an open callback task whose hour has come, at most 2 hours ago (`CALLBACK_FRESH_MS`; older ones stay in her list without a window), of a prospect she can see and who is not "do not contact". Nothing in the first 90 seconds after the app starts.
- Same manners as the other window: one at a time, it waits while she is on a call, records a voice message or has a window of the app open, and Space counts only after 1.2 seconds.
- **Rappeler maintenant** calls the way she last called this prospect (a SIM call only when the phone is on the cable and her last call was one; otherwise WhatsApp); with the phone on, a small button offers the other way. The call is written in the history only when the phone or WhatsApp took it; the callback task stays open until she notes a result.
- **Dans 5 / 10 min / Autre durée** moves the callback itself (`Desk.updateTask`, action `snooze`, note "Reporté de N min depuis la fenêtre de rappel"): the list « À rappeler », the reminders and the CRM copy all show the new hour, and the window comes back then.
- **Fermer** (or Esc): no window again for that hour; the callback stays in « À rappeler ». Left unanswered, the window closes after 45 seconds and comes back 5 minutes later, 3 times at most.
- A callback handled by the window is not also announced by the app's Windows reminder (`GET /api/agent/reminders`).
- These answers count nothing: no series, no ranking.

**Settings and routes.** ⚙ → 'Callback: "time to call back" window': on/off (`POST /api/agent/alert/callback {on}`, `config.callbackAlert`), and "Try it" (`POST /api/agent/alert/callback/test`: a made-up prospect, no call, nothing moved). Status: `alert.callback.on`. Events for the page: `alert-calling` / `alert-call` with `callback: true`, and `callback-later {minutes, time}`. What was shown for which hour is kept in `state.callbackAlerts` on the PC. Sound: `agent-app/sounds/rappel.wav` (generated by `make-sounds.js`).

### The status window: order, and "nothing changed"

From top to bottom: the results of the contact, **Ne se qualifie pas**, **Mes statuts** (the agent's own), then one line of small buttons that ends with **Rien n'a changé · Échap**, always in view. That button, Esc and the cross all close the window and note nothing: a prospect who was "Sans réponse" and still does not answer keeps her status without one more click. Every status is visible without scrolling at the laptop sizes below.

### Nothing to click hides under a scroll

**Rule.** In a window of the Desk, no button that the agent needs is below the fold. How (`public/desk.css`, block "Nothing to click hides under a scroll"): a window may use the whole height of the screen; its row of buttons (Enregistrer, Fixer le RDV, ← Autre statut) is stuck to the bottom of the window whatever is above; what is centred is never cut at the top; the RDV and callback steps are compact; the quick messages are one tile per message on a single screen (a click sends it), and changing them (rename, order, delete) is a separate screen behind **Modifier mes messages**.

**Measured** in headless Chrome, sandbox data, at 1536×793, 1366×697, 1280×649 and 1280×600: the status window, each of its steps, the RDV, the callback and the quick messages (13 messages) need no scroll. With the text of the RDV message opened, only the text box scrolls its own text, except at 1280×600 where the window scrolls by 26 px and "Fixer le RDV" stays in view. At 1093×545 (a 1366×768 laptop at 125 %) the RDV window scrolls by about 55 px and its button stays in view. Two screens scroll by nature: the prospect's own window (its actions and messages are at the top) and "Modifier mes messages". More than about 20 quick messages will scroll too.

### The list of prospects gets the screen

- **The app's own bar is hidden at work** (`agent-app/public/agent.js` `slim()`, `body.ag-slim`). What it held is behind one small ☰ button at the right of the Desk's bar: Capture WhatsApp, Importer une liste, Comptes, Réglages, Se déconnecter, and the state of the listener and of the CRM. The **ranking** stays in view in the Desk's bar. A coloured pill appears next to it only when something is wrong (listening stopped or paused, CRM refusing or out of reach). On the login, setup and settings screens the bar is shown as before.
- **The status cards are one row** (`public/desk.css`, "cards" block: equal columns of at least 71 px, label on two lines at most): 16 cards, always there and always at the same place. The secondary lists (past RDV with no result, the agent's own statuses, the lost ones when focus mode is off, the old WhatsApp lists) are small labels on a thin line under them (`.dk-fside`), shown when not empty. Measured with every list filled at 1280, 1366, 1440, 1536 and 1920 px, in French and in Arabic: one row, no label clipped, no word broken.
- The hint line under the search is shown only while the list has fewer than 3 prospects.
- Measured at 1366×697 with the same data: the table started at 409 px from the top before, 262 px now with two warning pills (the bar is then two lines); with only the ranking pill the bar is one line. The second case was computed from the widths, not captured.

### RDV: the formation first, and the message that goes with it

- The RDV window starts with **1 La formation** (the formations of the list, the prospect's one already selected), then the day, then the hour. Without a formation, "Fixer le RDV" is disabled and reads "Choisissez la formation". A formation chosen here is saved on the prospect before the RDV is booked.
- **Which message is proposed** (`rdvChosenKey` in `public/desk-ui.js`), first that applies: what the agent picks in this window; what she sent last time for this formation (kept on this PC, `cmcg-desk-rdv-msg:<formation>`); a message whose **name contains the formation's name** as whole words, hers before the centre's ("RDV RH" for RH; "RDV Compta complète" is not for Compta, and "RDV RH" is not for RH Executive); her last choice, unless it is the message of another formation; the confirmation.
- Changing the formation in the window proposes the message again. The text shown under the list uses the formation chosen.

### A WhatsApp name without a number

WhatsApp now lets someone write to a business under a user name, without showing a number; a contact saved in the phone also arrives as a name. WhatsApp gives no link that opens a chat from a name, so the app cannot call or write to such a person: it can only follow her until the agent has the number.

- **Data**: `lead.phone` is `""` and `lead.waName` holds the name (`Desk.createProspect` accepts `waName` in place of `phone`; the same name twice is refused). `leadView` adds `waName`, `waPhone`, `callPhone`.
- **Listener** (`agent-app/server.js` `onMessage`): a message with a name and no number, from nobody of that name in the list, creates the prospect under that name (before: it was only listed for the agent to add by hand). Her later messages find her by that name. No "call now" window and no callback window for someone without a number.
- **Page**: the name stands in the Téléphone cell (green, dashed) until a number is typed there; the row's call buttons are replaced by **N° à demander**, which puts the cursor in that cell. The first line of the table accepts a WhatsApp name in place of the number.
- **Every route that dials or writes answers 409 with "Pas encore de numéro…"** and tries nothing: `usb/call`, `usb/chat`, `usb/location`, `usb/voice`, `usb/message`, `wacall`, `wasend`.
- **The same person twice** (`joinNameOnly` in `desk.js`): when the number typed is the one of a prospect the agent already follows, the two files become one: the WhatsApp name, her message and the ad code go to the file that has the number, the name-only file is removed (and removed from the CRM at the next sync). Only when nothing was done on the name-only file (no result, no RDV, no reminder); otherwise the app says it is the same person and changes nothing. Never with another agent's prospect.
- **CRM sync** (`agent-reports.js` `applySync`): a prospect with `phone: ""` and a `waName` is accepted. **The CRM in production does not have this yet**: until it is deployed, it skips these prospects (they stay on the laptop and are copied as soon as they have a number).

### Two numbers, and what each serves

- `lead.phone2` is a second number; `lead.phoneUse = { wa: 1|2, call: 1|2 }` says which number serves WhatsApp (call, discussion, messages, location, voice message) and which serves a normal call. A use that is not assigned takes the first number there is. `Desk.phoneFor(lead, "wa" | "call")` is the only place that decides, and every route of the laptop app and every link of the page goes through it.
- **Window "Ses numéros"** (small round button in the Téléphone cell, or "+ 2ᵉ numéro" in the prospect's window): two lines, each with a number and two buttons, **WhatsApp** and **Appel normal**. A click gives that use to that number (and takes it from the other). One line under the two says what the app will do.
- A prospect is found by either number (duplicates, listener, old lists, search). The export has the columns "Téléphone 2" and "Nom WhatsApp".
- The CRM keeps a second number and its uses only when well formed; it shows them read-only for a laptop's prospect.

### Old discussions (the whole WhatsApp list)

- **Importer une liste → Anciennes discussions** (`old_chat`, next to the lists of the labels RDV and Paid): the screen reading of WhatsApp's chat list, with no label. These people go to the list **Anciennes discussions**: status "Ancienne discussion", no "Nouveau", no flame, not in PROSPECT SUIVANT, not in the day's numbers. Someone already followed does not change. Someone shown by a name, without a number, comes in under that name.
- **What is imported is the list of people** (name or number, date of the last message), not every message of every conversation.
- **Only a message received while the app listens makes a new prospect.** When an imported old discussion, untouched since, writes again, she becomes "Nouveau", received now, with the flame, the first-contact clock and the "call now" window (`recordRecontact` returns `fresh`). An old RDV, an old client, or an old discussion the agent worked on since comes back as "a réécrit". An old contact who writes always comes back, also within 24 hours of the import (before this version she stayed hidden that day).

### Téléphone or PC: the switch in the bar

The Desk's bar in the laptop app has a two-way switch, always in view (`modeSwitch` in `agent-app/public/agent.js`, kept per PC in `config.usbCalls`):

- **Téléphone**: calls and messages go through the phone on the USB cable; the sound is on the phone and its headset.
- **PC**: WhatsApp calls and messages go through WhatsApp for Windows on this PC; the sound is on the headset plugged into the PC. WhatsApp for Windows must be linked to the agent's WhatsApp account. A normal (SIM) call cannot have its sound on the PC through the cable; the "the phone rings" window is off in this mode (WhatsApp for Windows rings by itself).

In Téléphone mode the app looks at the phone every 4 s (`scanPhone`, `Adb.phone`): status `phone` is `ready`, `none`, `unauthorized` or `several`. When it is not ready, a red button "Téléphone débranché : reconnecter" shows next to the switch; a cable put back is found by itself, and the button restarts the phone tool (`POST /api/agent/usb/reconnect`, `Adb.reconnect`). A new connection to the CRM keeps the mode and the windows' on/off choices.

### The app in Arabic

One click on **عربي** / **Français** in the bar (also on the login page) changes the language of the whole laptop app: the Desk, the settings, and the windows of Windows. The screens stay written in French (settings in English); `public/desk-ar.js` replaces each text as it is shown, from the dictionary `public/desk-ar-words.js` (`{0}` is a value). A text that is missing there shows as it was written: **a new or changed text of the app needs its line in the dictionary**. Never translated: names, notes, what prospects write and the messages sent to them. The choice is kept in the browser and, for the windows, per account (`state.langs`, `POST /api/agent/lang`). The layout follows the reading direction (logical CSS properties). The CRM website does not load these files: it stays in French and English.

### Two keys, and hanging up with Space

In every window that calls, **Space is the WhatsApp call and Enter the normal (SIM) call**, whichever is the big button (`KEYS_WA`, `KEYS_SIM` in `agent-app/lib/alert.js`). Enter exists only with the phone on the cable.

While a call runs, `agent-app/callbar.ps1` shows a small window over the other programs and the page a red button. Space hangs up, unless she is typing in a text box (the key keeps its space; in doubt it counts as typing) and not in the first 2.5 s. On the phone it goes through `Adb.hangUp`; in PC mode the window touches the red button of WhatsApp's call window and says "hung up" only once that window is gone. A call whose window was closed without a result shows "⚠ appelé il y a … : résultat à noter" under the status for a day.

### Incoming calls (phone on the USB cable)

The laptop app looks at the plugged phone every two seconds (`scanRing` in `agent-app/server.js`, `incoming` in `agent-app/lib/adb.js`). It only reads what the phone says of itself:

- **A normal call** rings while the phone's telephony says state 1, with the caller's number (the number of a finished call stays written there: the state decides, not the number).
- **A WhatsApp call** rings while WhatsApp shows its call notification with two buttons; its title is the caller as WhatsApp names them (the name saved in the phone, or the number). The same notification with one button, or WhatsApp's call service alone, is a call that runs.

While it rings, a window comes over every other program (`incomingViewOf` in `agent-app/lib/alert.js`, theme "incoming" of `alert.ps1`): the prospect's name, number, status and formation when the caller is in the list (by either of the two numbers; a WhatsApp call from a saved contact, by name), **Répondre** (a click or Space) and **Refuser**. The cross or Esc only hides the window: the phone goes on ringing. A new-prospect or callback window that was on the screen leaves it for the call (two windows would share the Space key) and comes back 20 seconds later; none opens while the phone rings.

- **Répondre** presses the phone's call key for a normal call. For a WhatsApp call it touches WhatsApp's answer button as a finger would (slides it up on the full screen), and falls back to the key a headset presses. **Refuser** presses the end-call key, or touches WhatsApp's refuse button.
- **Taken** is never assumed from the click: it is written when the phone says the call runs (for WhatsApp, seen twice in a row). The history then says "Appel entrant décroché (vu sur le téléphone) : résultat à noter", the page opens the caller's status window, and the result stays hers to note. Picking up on the phone itself does the same.
- **Missed or refused**: written in the history, and the prospect goes to « À rappeler » (`Desk.logIncoming` → `scheduleCallback`): at once for a missed call, 10 minutes later for one she refused. The status only changes for a prospect still in Nouveau / Sans réponse / En discussion / À rappeler; an RDV or an inscription keeps its status and gets the callback.
- **A caller who is not in the list** becomes a prospect (channel "Appel entrant", or "WhatsApp" with the name when WhatsApp gives no number) when the call is taken, and also when it is missed: then a new prospect, with its "call now" window. Nothing is written while it rings. A prospect followed by another account of the same PC is shown by number only and nothing is written.
- The phone unplugged while it rings: the call is left as it is, nothing is written.
- ⚙ → *Incoming calls: "the phone rings" window* turns it off for this PC (`config.incomingAlert`) and shows a test window. It needs the calls through the phone to be on.

### Every status has its list

"Intéressé" had no card: the prospect was only in "Tous". Same hole for "Localisation", "Va réfléchir" and the agents' own statuses.

- `flagsFor` (`desk.js`) gives a prospect in discussion (`contacted`) one list per result: `localisation`, `reflexion`, `perso:<label>`, otherwise `interesses`. A test goes through every action of `ACTIONS`: a status added later without a list makes it fail.
- **Qualifiés** (`qualifies`): answered and not classed out, from "Intéressé" to "Inscrit", with "À rappeler" when somebody was reached. It is a work list. The **Qualifiés** column of the marketing page keeps its own rule (the one that matches what is sent to Meta) and did not change.
- The status reads "Intéressé" (`interestedAt`, set by the action, removed when the prospect is reopened) instead of "En discussion", also in the window of an incoming call. The stored status is still `contacted`.
- **A past RDV nobody gave a result to** (`rdv_a_noter`, "RDV passés : présence à noter", same 30-minute rule as the queue) was in none of the RDV cards. It is not counted as missed: nobody has said so.
- **"À rappeler"** also holds a prospect whose status says it after the reminder was ticked off.
- A second test moves the clock (a day, three days, a month) and checks that every prospect is always in a list other than "Tous" and "Qualifiés".
- **Aujourd'hui**: these prospects were counted under "À rappeler". They now have "Intéressés" and "En attente" (localisation, va réfléchir, own statuses).
- **"Inscrit" noted for somebody never called**: the status stays "new" until the centre checks the registration, so the prospect was still in "Nouveaux", in "PROSPECT SUIVANT" and in the "call now" window. `registering()` takes them out; a refused registration puts them back.
- In Arabic, the search also finds what is read on the screen (status, city, formation, level).

### Last in touch on top (CMCG Agent 1.6.0)

The list is sorted by `lead.last.at`, as WhatsApp sorts its own: whoever was last in touch is on top, an old prospect included, so that a status is changed without searching. `Desk.lastExchange(lead)` gives `{ at, kind }`, the latest of: `in` (a message received), `ring` (an incoming call), `call` (a call started), `wa` (seen in WhatsApp's own list), `chat` (the conversation opened), `status`, `new`, `old`. The line says it in words (`touchBit`). While the mouse is on its way to a row and the list moves, the click is refused ("La liste vient de bouger") rather than given to the wrong prospect.

**Unread messages.** `lead.inbox = { count, at, text }` is set by `Desk.noteMessage` and removed by `Desk.readInbox`: conversation opened, answered, read in WhatsApp, or "Marquer comme lu". It is a filter (`messages`), a reason in the next-prospect queue, and a red count on the row. The words stay on the laptop: `forCrm` (`agent-app/lib/sync.js`) sends the count and the hour. An answer can be typed in the status window; it leaves like every other message (phone or WhatsApp on the PC).

**"Conversation WhatsApp"** in the status window is a plain `whatsapp://send?phone=` link to WhatsApp Desktop, whatever the Téléphone / PC mode. The window stays open with what she has filled in.

**"Wrote again" window** (`agent-app/msgpop.ps1`, `lib/msgpop.js`): in the corner, for a prospect who comes back (a day without an exchange, an old discussion, an answer to the intro), never for each message of a conversation under way. It never takes the keyboard, waits while she is on a call or in a window of the app, shows the last to write first, and leaves after 25 s. `config.messageAlert`, `POST /api/agent/alert/message` (`/test`).

**What is done in WhatsApp itself, or on the phone** (`agent-app/wawatch.ps1`, `lib/wawatch.js`). WhatsApp Desktop draws its window with WebView2. Once asked as a screen reader asks (`WM_GETOBJECT`, object 1), it describes its page to UI Automation, ids included, in the **raw view** only. The script reads two parts: `pane-side` (the list of conversations: name or number, time, unread count, first words) and the header of `main` (who the open conversation is with). It never reads the messages of the open conversation, clicks, types or opens anything, and writes no file; a test refuses the calls that would. It looks every 1.5 s while WhatsApp is in front, every 4 s otherwise.

- The phone and WhatsApp Desktop show the same conversations, so a message or a WhatsApp call made on the phone is seen there too. The phone's own screen is never read.
- `changes()` compares each row with what the app knows of that prospect. A later minute is an exchange: `Desk.noteChat(lead, { at, exchange: true })`. An unread mark that no notification announced for 15 s counts as a message. A mark that is gone for 4 s is a message read. A conversation that stays open in front for 4 s is `Desk.noteChat(lead)`.
- Nothing of this goes in the history, changes a status, counts as an attempt or bumps `rev`: an exchange seen there does not say what was said, nor who called whom.
- A row is matched by number. By name only on good evidence, because a contact saved as "Sara" may be a friend: the name WhatsApp itself shows for the prospect (`waName`, `state.waNames`, `state.chatNames`) or a full name, never a first name alone; not when two prospects share it, nor when the same list shows that prospect by the number. `state.chatNames` is learned when the app opens a conversation by number on this PC ("Conversation WhatsApp", "Répondre") and the agent stays on the name shown next: believed at once when it shares a word with the prospect's name, otherwise when seen twice. The notifications use it too (no second prospect for a contact saved under another name); a call started by the app never relies on it. Rows that are nobody's are dropped in memory; the log holds states only.
- WhatsApp draws only the rows near the visible part of its list: while it is scrolled far down, changes at its top are seen when it comes back up.
- `config.followChats`, `POST /api/agent/follow { on }`; `/api/agent/status` → `follow: { on, state, count }` with `none` (WhatsApp closed), `wait`, `nolist` (starting, or logged out), `ok`.
- It depends on the structure of WhatsApp's page (`pane-side`, `main`, the grid's rows). If WhatsApp changes it, the state stays `nolist` or the rows come out empty: the list is then sorted by what the app itself knows, and nothing else breaks.

**A normal call dialled on the phone itself**: when a SIM call that nobody asked from the app ends, `Adb.lastCall` reads the last line of the phone's call list. If it is a prospect of the list, the call is written as started (`via: "dialled"`, no result) and the status window waits.

**The call bar** (`agent-app/callbar.ps1`) gives way: not drawn over the app's page (which has the same button), short and above the bottom of the chat list over WhatsApp's conversations (Space is never taken there), at the top of the screen when WhatsApp's call window is in front. It stays where she drags it. If it covers the red button it has to touch, it steps aside for that moment.

### Tests never reach this PC

Two older tests started the app without a pretend "call now" window. Since that window exists, running the tests could show a real window for a made-up prospect on the screen of whoever works on the PC; their Space key answered it and the app under test then drove the real WhatsApp of that PC. `startProcess` in `test/agent-app.test.js` now gives every app started by a test a pretend window, a pretend WhatsApp (call, send, read) and a pretend clipboard unless the test names its own.

### Updates: a connection that fails is tried again

"Check for updates" tries the update site three times before it gives up, and then says why (`agent-app/lib/update.js`).

### Tested, and not

- **Last in touch on top (1.6.0)**: the reader was run against the real WhatsApp Desktop 2.2648, **logged out** (closed, opened, "no list", closed: as expected), and against a page rebuilt from WhatsApp Web's public code (names, numbers, emoji, Arabic, times, unread counts, the open conversation's name; none of its messages). **Not tried yet**: real conversations in a WhatsApp Desktop that is logged in, the button that opens it, a call dialled on a real phone.
- **Languages, keys and lists (1.5.0)**: 243 tests pass. In the real page (headless Chrome, sandbox data, pretend phone), every screen was looked at in Arabic and in French; Space hung up the pretend phone's call, and typed a space in a field. **Not tried on a real phone or with the real WhatsApp**: Enter for a SIM call, Space to hang up, and the red button of WhatsApp's call window on the PC.

- **Tests**: 230 pass (`npm test`). Incoming calls: what the phone says read as ringing / running / nothing (two SIM cards, a message's notification, the phone's list of past notifications), the right button found (never the « Répondre » of a message), the window taking the place of another and giving it back, and one run of the app with a pretend phone: taken on the phone, missed, answered from the laptop, refused, an unknown caller, switched off, a call she makes herself.
- **Earlier**: 227 pass. New: two numbers and their uses, a WhatsApp name without a number (created, refused by every route that dials, number typed, the same person joined), old discussions (imported apart, one who writes becomes new, with her window), the CRM's sync of these fields. `test/alert.test.js` covers the engine (one window at a time, busy and 5 minutes, closed and unanswered, quiet after a call, series, first-answer counting, ranking arithmetic, sounds, the callback window's answers) and the real window's answer through Windows PowerShell; `test/agent-app.test.js` covers the routes, the CRM's counts, a round trip between a real CRM process and a laptop process, and a callback from its hour to the moved task; `test/phone-message.test.js` covers the text and file rules of a message through the phone, on a pretend phone.
- **In the real page** (headless Chrome, sandbox data, pretend phone): an RDV fixed with the confirmation, with another message of the centre, with a changed text, with one of her own messages and with nothing; each left through the phone with the right text and history, and WhatsApp on the PC was never asked. The phone not sending: the window offers to try again.
- **On this development PC (Windows 11, 150 % display)**: the real window came in front of the other programs, took Space while another program had the keyboard, answered at once and closed after its bravo screen.
- **On a real phone** (one OPPO, Android 10, WhatsApp Business, test number only), twice: a WhatsApp message heard → window 4.5 to 4.8 s later → Space → the phone rang the number 10 to 15 s later (it was asleep; later calls take about 7 s) → status window open → hang-up from the laptop.
- **In the real page, for this part** (headless Chrome, sandbox data, pretend phone): the RDV cannot be fixed without a formation, the message named after the formation is proposed and is the one that leaves, a formation whose name contains another's gets its own; the window "Ses numéros" moves a use to the other number and saves it; a WhatsApp name shows in the Téléphone cell and "N° à demander" puts the cursor there; 15 cards hold on one row. The status, RDV, callback and quick-message windows still need no scroll at 1536×793, 1366×697, 1280×649 and 1280×600.
- **Not tested with the real WhatsApp**: a real message from someone who writes under a user name (what the notification's title holds for such a person is assumed to be her name, as for a saved contact), and the reading of a long chat list for "Anciennes discussions".
- **Not tested on a real phone**: messages through the phone as rewritten here (text the careful way, files confirmed by the conversation), the RDV message through the phone, "Discussion" on the phone. The phone was unplugged when they were finished.
- **Not tested**: a Windows 10 PC (the window uses only what Windows 10 has, but it was not run there); the two built-in sounds were generated and played by the code but nobody has listened to them yet; the ranking against the real CRM (it is not deployed there yet) and with several real PCs; an answered call.
