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

`npm test` runs **121 tests, all passing**: the 99 existing tests plus the 22 Desk tests. The Desk tests include an HTTP end-to-end run against a real server process, with:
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
- **No automatic messages.** The Desk opens `tel:` and `wa.me` links only. It never sends WhatsApp, SMS or email itself. A tap on a link is logged as a tap, not as a conversation.

**Pending work:**
- **Undo** (Ctrl+Z / button) covers the agent's own field edits in the current session. Status actions are corrected by choosing a new status, and history keeps both.
- **CSRF header check** applies to the new `/api/desk/*` routes only. The older routes keep their existing protection, unchanged.
- **Storage** is the existing single JSON document. That is fine for thousands of prospects. If volume grows a lot, moving to dedicated MySQL tables would be the next step.

**Blocked on external data:**
- **Marketing costs** show as "indisponible" until Meta spend is in the CRM, by importing the daily report or syncing in **Integrations**. Costs are never shown as 0 when unknown.

**Not verified:**
- **Push notifications:** reminders are computed and persisted, and the code reuses the existing push sender. Delivery to real devices has not been tested in this release.
