# CMCG CRM

Production-oriented attribution CRM for CMCG click-to-WhatsApp campaigns. It synchronizes a daily Meta Ads CSV with appointments, center visits, registrations, and sales-agent performance.

## What it does

- Imports the complete ad-level Meta Ads CSV and safely updates repeated reporting dates.
- Assigns spend to the actual report date from Meta's reporting columns, or from the filename when those columns are missing.
- Creates new accounts, campaigns, ad sets, and ads automatically using stable Meta IDs.
- Stores every imported column while hiding secondary metrics and IDs by default.
- Lets users reveal optional columns from the Performance screen.
- Assigns ad sets to independently created agents when the full agent name appears in the ad-set name, case-insensitively.
- Lets users rename or delete agents; renames immediately rematch imported ad sets.
- Preserves separate split-test rows when an ad name is reused under another ad set, agent, campaign, or objective.
- Records three manual outcomes: booked appointment, showed without registering, and registered student.
- Attributes each outcome to the exact ad through a Campaign -> Ad set -> Ad picker, or to an ad set, campaign, or agent when the ad is unknown.
- Counts registered students as visits while keeping "showed" exclusive to visitors who did not register.
- Defaults reporting to the last 7 days, with Today, Yesterday, This week, This month, This year, Lifetime, and Custom date ranges.
- Adds a large Overview trend graph controlled by the KPI cards, including an inverted cost-per-registration line where up means cheaper.
- Adds a secure **Groupes & paiements** operations section at `/groups` for trainings, scheduled class groups, capacity, student registrations, installments, and remaining balances.
- Includes a weekly planning assistant with all days visible, colored empty/busy slots, and a day drill-down for exact available hours before creating a formation/group.
- Supports **nidam shift** groups where the same group can have a main morning/evening slot plus an alternate shift slot.
- Registers flexible student payment agreements: paid full/cash discount, monthly installments using the normal price, or any custom split with notes and a next-payment date.
- Shows remaining balances and payment alerts so sales can follow who owes money, who is overdue, and who is scheduled next.
- Adds a language selector with right-to-left Arabic mode for the full platform, including dialogs, forms, placeholders, alerts, toasts, and generated planner text.
- Supports separate admin and sales logins: admin sees ads, spend, cost/lead, cost/register, imports, backups, and all operations; sales sees only the student operations area and their own student records.
- Can load the readable trainings/groups from the provided Excel screenshot into editable CRM records.
- Keeps every student traceable with registration, edits, and payment timeline events.
- Compares ads, ad sets, campaigns, and agents using spend, messages, outcomes, cost per visit, cost per registration, lag-aware business quality, and confidence.
- Learns scoring benchmarks automatically from gathered Meta spend and manual outcomes, so no manual Performance scoring setup is required.
- Separates business quality from agent closing quality so ads and sales follow-up can be judged fairly.
- Sorts every performance level by quality, spend, outcome totals, messages, rates, or lowest cost per outcome.
- Assigns every imported ad a permanent case-insensitive 2-3 character tracking code.
- Estimates revenue from an editable average revenue per registered student (default 3,000 DH) and a USD→DH rate, showing estimated revenue, profit after ads, and ROAS on the Overview and in Ads Manager → Analyze (edit it with the break-even **Edit** button).
- Ads Manager → Analyze has a **Decision coach**: every day, from the latest imported results, it says which ad sets and ads to pause, scale, hold, fix or leave alone, taking into account how many days each has been running, with a date to check again. A **Watch list** filters ads that spent without a student, are close to the limit, or are past it, from campaign level down to single ads.
- **Leads** tab: Meta lead-form leads arrive from the "CMCG Leads" Google Sheet (Apps Script push, or CSV import), are matched to their ad and shared between agents (evenly, by percentage, by the agent in the ad set, every 5 minutes, or manually). "Every 5 minutes" gives each lead to the agent who owns the five-minute window the form was sent in (alternating, twelve switches an hour, shifted daily); the website's thank-you page reads the same owner from `GET /api/public/lead-agent` and shows the WhatsApp of her agent card and a contact card, so the lead saves the right agent's number. Pausing, resuming or adding an agent applies to forms sent from that moment on, never to leads already shown a number. When the form asks when to contact (⏰) and call or WhatsApp first (📞), agents see those choices on the lead and its alerts wait for the chosen time. Agents call, WhatsApp (prefilled first message or RDV reminder) or save the contact in one tap, set RDVs, and see today's RDVs, new leads, call-backs and tomorrow's RDVs. Status changes book RDV / visit / registration results on the ad automatically. A WhatsApp vs lead-form split test compares cost per contact, RDV and student.
- Adds an **Export & AI** tab: a detailed data extractor for yesterday, last 7 days, last week, last month, or any custom range. One report covers totals, the same-length previous period, daily/weekly/weekday breakdowns, every campaign/ad set/ad (Meta IDs, delivery, CTR, CPM, frequency, cost per message/RDV/visit/registration, margin, break-even verdict, quality score, trend, daily series), every agent (closing rates, rankings, students, collected money, ROI, overdue payments), outcomes, trainings, students, payments, and rule-based decisions. Download it as Markdown for Claude/ChatGPT (with an analyst prompt and Meta IDs for an AI that can change the ad account), CSV for Excel, or JSON, or copy it to the clipboard. Names and phones are excluded unless requested.
- Downloads and restores full JSON backups.
- Provides a confirmed clean-start reset for removing old imports, spend, ads, outcomes, leads, and used creative codes.
- Uses Hostinger MySQL in production and automatically snapshots the previous database state before every write.

## Run Locally

```bash
npm install
npm start
```

Open `http://localhost:3000`. Local development uses `data/crm.json` and keeps the latest 20 automatic file backups under `data/backups/`. Both are ignored by Git.

Run regression tests:

```bash
npm test
```

## Production Environment Variables

```text
CRM_USER=your_private_admin_username
CRM_PASSWORD=your_long_unique_password
CRM_SALES_USER=sales_agent_login
CRM_SALES_PASSWORD=sales_agent_private_password
CRM_SALES_AGENT=exact_agent_name_in_the_CRM
DB_HOST=localhost
DB_PORT=3306
DB_USER=your_hostinger_database_user
DB_PASSWORD=your_hostinger_database_password
DB_NAME=your_hostinger_database_name
```

When all database variables are present, the app creates its MySQL tables automatically. The **Data & backup** screen must show **MySQL database** before real CRM data is entered.

Student, group, and payment tools are intentionally locked unless login variables are configured.

- Admin login: set `CRM_USER` and `CRM_PASSWORD`.
- Sales-agent login: set `CRM_SALES_USER`, `CRM_SALES_PASSWORD`, and `CRM_SALES_AGENT`.

`CRM_SALES_AGENT` must exactly match the sales agent name created inside the CRM, for example `Souad`. The sales login can open `/groups`, register students, and record payments, but it cannot see advertising spend, cost per lead, cost per registration, imports, backups, or reset tools.

See [HOSTINGER_DEPLOYMENT.md](HOSTINGER_DEPLOYMENT.md) for deployment, verification, and recovery steps.

The Sales Desk (agent prospect sheet, agenda, RDV calendar) is documented in [SALES_DESK.md](SALES_DESK.md): environment variables, rollout, rollback and backups. The French guide for agents is [SALES_DESK_GUIDE_AGENTS.md](SALES_DESK_GUIDE_AGENTS.md). The agents' laptop app (WhatsApp capture, counts-only reports to the **Agent reports** page) is described in [SALES_DESK.md](SALES_DESK.md#9-agent-laptop-app-cmcg-agent-and-the-agent-reports-page), with its French installation guide in [agent-app/INSTALLATION.md](agent-app/INSTALLATION.md). Pre-filled WhatsApp messages, the centre location button and file shortcuts are in [SALES_DESK.md](SALES_DESK.md#10-whatsapp-messages-and-centre-location-crm-and-laptop-app).

## Daily Workflow

1. Export the saved ad-level report from Meta Ads Manager for the reporting date.
2. Open **Import & data**, choose the CSV, and select **Import and sync**.
3. Use the reporting period picker. The CRM opens on **Last 7 days** by default, but you can switch to Today, Yesterday, This week, This month, This year, Lifetime, or Custom.
4. Click Overview KPI cards to add or remove metrics from the trend graph. Cost per registration is inverted in the graph, so a rising line means the cost is improving.
5. Add only the outcomes Meta cannot know: booked, showed without registration, or registered.
6. When assigning an outcome to an ad, choose **Campaign -> Ad set -> Ad** so duplicate ad names stay separated.
7. Use **Performance** to group and compare Ads, Ad sets, Campaigns, or Agents.
8. Open `/groups` or use **Groupes & paiements** to create trainings, inspect the weekly planning calendar, click any empty slot, drill into a day for exact hours/conflicts, schedule fixed or nidam-shift groups, register students, choose the exact payment agreement, record payments, and watch group capacity.
9. To import the readable old Excel schedule from the screenshot, open **Groupes & paiements** and click **Charger planning image** once. Repeating it does not duplicate the seeded records.

Business quality learns from gathered data. It rewards low cost per registered student, low cost per total visit, low cost per booked appointment, strong outcome volume, and healthy visit-to-registration close rate. Rows stay **Awaiting** inside the closing window, tiny mature spends stay **Not enough**, and a row only turns **Weak** after enough time and spend have passed to judge it fairly.

To start over with real production data, open **Import & data**, download a backup if needed, then use **Reset CRM data**. This clears advertising data plus trainings, groups, students, and payments.

Repeated imports update the same ad/reporting-date rows instead of duplicating spend. Keep the Meta ID columns in the export even though they are hidden in the normal CRM view.

## Tracking Message

Each creative receives a short code such as `A7`. Codes are normalized to uppercase, so lowercase and uppercase entries match the same creative. A used code is never assigned again.

## Privacy

Never commit `.env`, `data/crm.json`, database credentials, real phone numbers, leads, exports, or downloaded backups. JSON and CSV backups contain private CRM data and must be stored securely.
