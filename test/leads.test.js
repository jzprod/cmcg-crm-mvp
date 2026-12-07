process.env.CRM_SHEET_SYNC = "0"; // test servers never call Google
process.env.CRM_INTEGRATIONS = "0";
process.env.CRM_PUSH = "0";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const http = require("node:http");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const Leads = require("../leads.js");

const Q1 = "التكوين__حضوري_فقط_فمدينة_طنجة._واش_تقدر_تحضر_للمركز_بانتظام؟";
const Q2 = "2️⃣_شنو_هو_المستوى_الدراسي_ديالك؟";
// The exact columns of the "CMCG Leads" sheet filled by Meta.
function sheetRow(overrides = {}) {
  return {
    id: "l:1618420296411633", created_time: "2026-10-08T11:28:02-05:00",
    ad_id: "ag:120001", ad_name: "image SHIFT 7 S", adset_id: "as:220001", adset_name: "Lead Souad",
    campaign_id: "c:320001", campaign_name: "CMCG Leads", form_id: "f:1517473647103779", form_name: "CMCG First Form",
    is_organic: "false", platform: "ig", [Q1]: "نعم", [Q2]: "باك", full_name: "Yassine Amrani", phone_number: "p:+212612345678", lead_status: "complate",
    ...overrides,
  };
}

function baseState() {
  return {
    agents: [{ id: "souad", name: "Souad" }, { id: "wiam", name: "Wiam" }, { id: "hassan", name: "Hassan", active: false }],
    campaigns: [{ id: "c1", name: "CMCG Leads", metaCampaignId: "320001", objective: "OUTCOME_LEADS" }, { id: "c2", name: "WhatsApp Sales", metaCampaignId: "320002", objective: "Sales" }],
    adSets: [{ id: "s1", name: "Lead Souad", metaAdSetId: "220001", campaignId: "c1", agentId: "souad" }],
    creatives: [{ id: "a1", name: "image SHIFT 7 S", metaAdId: "120001", adSetId: "s1" }],
    outcomes: [],
    crmLeads: [],
  };
}

test("a sheet row becomes a clean lead with its ad, answers and an international phone", () => {
  const lead = Leads.normalizeLeadRow(sheetRow());
  assert.equal(lead.externalId, "1618420296411633");
  assert.equal(lead.name, "Yassine Amrani");
  assert.equal(lead.phone, "212612345678");
  assert.equal(lead.meta.adId, "120001");
  assert.equal(lead.meta.formId, "1517473647103779");
  assert.equal(lead.createdAt, "2026-10-08T16:28:02.000Z");
  assert.deepEqual(Object.values(lead.answers), ["نعم", "باك"]);
  assert.equal(Leads.normalizePhone("0612345678"), "212612345678");
  assert.equal(Leads.normalizePhone("06 12 34 56 78"), "212612345678");
  assert.equal(Leads.normalizePhone("00212612345678"), "212612345678");
  assert.equal(Leads.normalizePhone("612345678"), "212612345678");
});

test("Meta test leads are skipped and re-sending the sheet never duplicates", () => {
  const state = baseState();
  const distribution = Leads.normalizeDistribution({});
  const test = { ...sheetRow(), full_name: "<test lead: dummy data for full_name>", phone_number: "p:<test lead: dummy data for phone_number>" };
  const first = Leads.ingestLeadRows(state, [test, sheetRow()], { distribution });
  assert.equal(first.test, 1);
  assert.equal(first.added, 1);
  const again = Leads.ingestLeadRows(state, [sheetRow(), sheetRow()], { distribution });
  assert.equal(again.added, 0);
  assert.equal(again.updated, 2);
  assert.equal(state.crmLeads.length, 1);
  const lead = state.crmLeads[0];
  assert.equal(lead.creativeId, "a1");
  assert.equal(lead.adSetId, "s1");
  assert.equal(lead.campaignId, "c1");
});

test("leads are spread evenly, by weight, by ad set, or left for manual assignment", () => {
  const rows = Array.from({ length: 6 }, (_, i) => sheetRow({ id: `l:${i}`, phone_number: `p:+21261111111${i}` }));
  const at = new Date("2026-10-08T12:00:00Z");
  const even = baseState();
  Leads.ingestLeadRows(even, rows, { distribution: Leads.normalizeDistribution({ mode: "balanced" }), at });
  const counts = (state) => state.crmLeads.reduce((acc, lead) => { acc[lead.agentId] = (acc[lead.agentId] || 0) + 1; return acc; }, {});
  assert.deepEqual(counts(even), { souad: 3, wiam: 3 }); // Hassan is inactive

  const weighted = baseState();
  Leads.ingestLeadRows(weighted, rows, { distribution: Leads.normalizeDistribution({ mode: "weighted", agents: { souad: { weight: 2 }, wiam: { weight: 1 } } }), at });
  assert.deepEqual(counts(weighted), { souad: 4, wiam: 2 });

  const byAdSet = baseState();
  Leads.ingestLeadRows(byAdSet, rows, { distribution: Leads.normalizeDistribution({ mode: "adset" }), at });
  assert.deepEqual(counts(byAdSet), { souad: 6 });

  const off = baseState();
  Leads.ingestLeadRows(off, rows.slice(0, 2), { distribution: Leads.normalizeDistribution({ mode: "balanced", agents: { souad: { active: false } } }), at });
  assert.deepEqual(counts(off), { wiam: 2 });

  const manual = baseState();
  Leads.ingestLeadRows(manual, rows.slice(0, 2), { distribution: Leads.normalizeDistribution({ mode: "manual" }), at });
  assert.deepEqual(counts(manual), { "": 2 });
});

test("status changes book CRM outcomes automatically on the lead's ad", () => {
  const state = baseState();
  Leads.ingestLeadRows(state, [sheetRow()], { distribution: Leads.normalizeDistribution({}) });
  const lead = state.crmLeads[0];
  Leads.updateLead(state, lead, { appointmentAt: "2026-10-10T11:00" });
  assert.equal(lead.status, "booked");
  assert.deepEqual(state.outcomes.map((o) => [o.type, o.assignmentLevel, o.creativeId, o.agentId]), [["booked", "ad", "a1", lead.agentId]]);
  Leads.updateLead(state, lead, { status: "visited" });
  assert.deepEqual(state.outcomes.map((o) => o.type).sort(), ["booked", "showed"]);
  Leads.updateLead(state, lead, { status: "registered" });
  assert.deepEqual(state.outcomes.map((o) => o.type).sort(), ["booked", "registered"]); // showed = visited without registering
  assert.equal(state.outcomes.find((o) => o.type === "registered").sourceDate, "2026-10-08");
  Leads.updateLead(state, lead, { status: "registered" });
  assert.equal(state.outcomes.length, 2);
  assert.throws(() => Leads.updateLead(state, lead, { status: "maybe" }), /نتيجة/);
  // The centre is open 11:00-20:00: the last RDV starts at 19:30.
  assert.throws(() => Leads.updateLead(state, lead, { appointmentAt: "2026-10-10T10:30" }), /11:00/);
  assert.throws(() => Leads.updateLead(state, lead, { appointmentAt: "2026-10-10T20:00" }), /19:30/);
  Leads.updateLead(state, lead, { appointmentAt: "2026-10-10T19:30" });
});

test("new call results close or schedule the lead; agents get daily stats", () => {
  const state = baseState();
  Leads.ingestLeadRows(state, [sheetRow({ id: "l:a", phone_number: "p:+212611111111" }), sheetRow({ id: "l:b", phone_number: "p:+212622222222" })], { distribution: Leads.normalizeDistribution({}) });
  const [a, b] = state.crmLeads;
  Leads.updateLead(state, a, { status: "callback", callbackAt: "2026-10-09T15:00", contacted: "call" });
  assert.equal(a.status, "callback");
  assert.equal(a.callbackAt, "2026-10-09T15:00");
  Leads.updateLead(state, b, { status: "other_city", contacted: "call" });
  assert.ok(Leads.CLOSED_STATUSES.has("other_city") && Leads.CLOSED_STATUSES.has("not_qualified"));
  const stats = Leads.leadStats(state);
  const total = stats.reduce((sum, row) => sum + row.actionsToday, 0);
  assert.equal(total, 2);
  assert.deepEqual(stats.map((row) => row.agentId).sort(), ["souad", "wiam"]);
  // Old French defaults are upgraded to the Arabic messages; custom text is kept.
  const upgraded = Leads.normalizeDistribution({ templates: { reminder: "Bonjour {name}, ici {agent} du centre CMCG Tanger. Je vous rappelle votre rendez-vous {day} à {time}. À bientôt !", first: "Salam {name}" } });
  assert.match(upgraded.templates.reminder, /كنفكروك|نفكروك/);
  assert.equal(upgraded.templates.first, "Salam {name}");
});

test("leads transfer between agents, keeping RDVs unless asked", () => {
  const state = baseState();
  state.agents.push({ id: "nora", name: "Nora" });
  const rows = Array.from({ length: 6 }, (_, i) => sheetRow({ id: `l:t${i}`, phone_number: `p:+21262222222${i}` }));
  Leads.ingestLeadRows(state, rows, { distribution: Leads.normalizeDistribution({ mode: "adset" }) }); // all to Souad
  Leads.updateLead(state, state.crmLeads[0], { appointmentAt: "2026-10-10T15:00" });
  Leads.updateLead(state, state.crmLeads[1], { status: "no_answer" });
  const preview = Leads.transferLeads(state, { from: ["souad"], statuses: ["new"], to: ["wiam", "nora"], dryRun: true });
  assert.deepEqual(preview, { moved: 4, plan: { wiam: 2, nora: 2 } });
  assert.ok(state.crmLeads.every((lead) => lead.agentId === "souad")); // dry run changes nothing
  Leads.transferLeads(state, { from: ["souad"], statuses: ["new", "no_answer"], to: ["wiam"], by: "Admin" });
  assert.equal(state.crmLeads[0].agentId, "souad"); // the RDV stays with the agent who booked it
  assert.equal(state.crmLeads.filter((lead) => lead.agentId === "wiam").length, 5);
  assert.equal(state.outcomes.find((o) => o.leadId === state.crmLeads[0].id).agentId, "souad");
  assert.throws(() => Leads.transferLeads(state, { from: ["wiam"], statuses: [], to: ["souad"] }), /حالة/);
  // Paused or hidden agents receive no new leads.
  const paused = baseState();
  Leads.ingestLeadRows(paused, rows.slice(0, 2), { distribution: Leads.normalizeDistribution({ agents: { souad: { hidden: true }, wiam: { active: true } } }) });
  assert.ok(paused.crmLeads.every((lead) => lead.agentId === "wiam"));
});

test("demo leads show the agents' screen without touching ad results", () => {
  const state = baseState();
  const created = Leads.createDemoLeads(state, ["souad", "wiam"], new Date("2026-10-08T12:00:00"));
  assert.equal(created.length, 4);
  assert.deepEqual(created.map((lead) => lead.agentId), ["souad", "souad", "wiam", "wiam"]);
  assert.equal(created.filter((lead) => lead.status === "new").length, 2);
  const rdv = created.find((lead) => lead.status === "booked");
  assert.equal(rdv.appointmentAt, "2026-10-08T13:30");
  assert.equal(rdv.remindedAt, "");
  Leads.updateLead(state, rdv, { status: "registered" });
  assert.equal(state.outcomes.length, 0); // never counted on the ads
  assert.equal(Leads.removeDemoLeads(state), 4);
  assert.equal(state.crmLeads.length, 0);
  // After closing time the demo RDV moves to tomorrow 15:00.
  assert.match(Leads.createDemoLeads(baseState(), ["souad"], new Date("2026-10-08T19:30:00"))[1].appointmentAt, /T15:00$/);
});

test("templates, contact cards and the WhatsApp vs form split", () => {
  const lead = { name: "Yassine Amrani", phone: "212612345678", appointmentAt: "2026-10-10T10:00:00", source: "form", createdAt: "2026-10-08T10:00:00Z" };
  const text = Leads.fillTemplate("Bonjour {name}, ici {agent}. RDV {day} à {time}.", lead, { agentName: "Souad" });
  assert.match(text, /^Bonjour Yassine, ici Souad\. RDV samedi 10 octobre à 10:00\.$/);
  const card = Leads.leadVcard(lead, { campaignName: "CMCG Leads" });
  assert.match(card, /FN:Yassine Amrani · CMCG CMCG Leads/);
  assert.match(card, /TEL;TYPE=CELL:\+212612345678/);
  const state = baseState();
  assert.equal(Leads.channelOfCampaign(state, state.campaigns[0]), "form");
  assert.equal(Leads.channelOfCampaign(state, state.campaigns[1]), "whatsapp");
  assert.equal(Leads.channelOfCampaign(state, state.campaigns[1], { c2: "form" }), "form");
});

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

test("Google Sheets pushes leads with a token; agents only see and change their own", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-leads-test-"));
  const dataFile = path.join(tempDir, "crm.json");
  fs.writeFileSync(dataFile, JSON.stringify({ ...baseState(), settings: { leadDistribution: { mode: "balanced" } } }));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: { ...process.env, PORT: String(port), CRM_DATA_FILE: dataFile, CRM_USER: "admin", CRM_PASSWORD: "pw", CRM_SALES_USER: "souad", CRM_SALES_PASSWORD: "spw", CRM_SALES_AGENT: "Souad", DB_HOST: "", DB_USER: "", DB_PASSWORD: "", DB_NAME: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => { child.kill(); fs.rmSync(tempDir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Server start timed out")), 5000);
    child.stdout.on("data", (chunk) => { if (String(chunk).includes("CMCG CRM running")) { clearTimeout(timer); resolve(); } });
  });
  const base = `http://127.0.0.1:${port}`;
  const admin = { Authorization: `Basic ${Buffer.from("admin:pw").toString("base64")}`, "Content-Type": "application/json" };
  const sales = { Authorization: `Basic ${Buffer.from("souad:spw").toString("base64")}`, "Content-Type": "application/json" };
  const call = async (route, { method = "GET", headers = admin, body } = {}) => {
    const response = await fetch(`${base}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = response.headers.get("content-type") || "";
    return { status: response.status, data: type.includes("json") ? await response.json() : await response.text(), headers: response.headers };
  };

  assert.equal((await call("/api/lead-intake?token=nope", { method: "POST", headers: { "Content-Type": "application/json" }, body: { rows: [sheetRow()] } })).status, 401);
  const { data: { token } } = await call("/api/lead-intake/token", { method: "POST", body: {} });
  assert.equal(token.length, 36);
  const rows = [sheetRow({ id: "l:1", phone_number: "p:+212611111111" }), sheetRow({ id: "l:2", phone_number: "p:+212622222222" })];
  const intake = await call(`/api/lead-intake?token=${token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: { rows } });
  assert.equal(intake.status, 200);
  assert.equal(intake.data.added, 2);

  const all = (await call("/api/state")).data.state.crmLeads;
  assert.equal(all.length, 2);
  const mine = (await call("/api/state", { headers: sales })).data.state.crmLeads;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].agentId, "souad");
  const other = all.find((lead) => lead.agentId !== "souad");
  assert.equal((await call(`/api/crm-leads/${other.id}`, { method: "PATCH", headers: sales, body: { status: "contacted" } })).status, 404);
  const booked = await call(`/api/crm-leads/${mine[0].id}`, { method: "PATCH", headers: sales, body: { appointmentAt: "2026-10-10T11:30" } });
  assert.equal(booked.data.status, "booked");
  assert.equal((await call(`/api/crm-leads/${mine[0].id}`, { method: "PATCH", headers: sales, body: { agentId: "wiam" } })).status, 403);
  assert.equal((await call("/api/crm-leads/import", { method: "POST", headers: sales, body: { csv: "a\nb" } })).status, 403);
  const card = await call(`/api/crm-leads/${mine[0].id}/vcard`, { headers: sales });
  assert.match(card.headers.get("content-type"), /text\/vcard/);
  assert.match(card.data, /TEL;TYPE=CELL:\+2126/);
  // Hand-added on the leads dashboard: lead-form campaign by default, WhatsApp only if chosen.
  const typed = await call("/api/crm-leads", { method: "POST", headers: sales, body: { name: "Nadia", phone: "0644444444" } });
  assert.equal(typed.data.source, "form");
  const whatsapp = await call("/api/crm-leads", { method: "POST", headers: sales, body: { name: "Karim", phone: "0633333333", source: "whatsapp" } });
  assert.equal(whatsapp.status, 201);
  assert.equal(whatsapp.data.source, "whatsapp");
  assert.equal(whatsapp.data.agentId, "souad");
  const outcomes = (await call("/api/state")).data.state.outcomes;
  assert.deepEqual(outcomes.map((o) => [o.type, o.leadId]), [["booked", mine[0].id]]);
});

test("each agent gets a personal link that only opens her leads", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-link-test-"));
  const dataFile = path.join(tempDir, "crm.json");
  const state = { ...baseState(), students: [{ id: "st1", name: "Secret", agentId: "souad", groupId: "g1" }], settings: { leadDistribution: { mode: "balanced" } } };
  fs.writeFileSync(dataFile, JSON.stringify(state));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: { ...process.env, PORT: String(port), CRM_DATA_FILE: dataFile, CRM_USER: "admin", CRM_PASSWORD: "pw", CRM_SALES_USER: "", CRM_SALES_PASSWORD: "", DB_HOST: "", DB_USER: "", DB_PASSWORD: "", DB_NAME: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => { child.kill(); fs.rmSync(tempDir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Server start timed out")), 5000);
    child.stdout.on("data", (chunk) => { if (String(chunk).includes("CMCG CRM running")) { clearTimeout(timer); resolve(); } });
  });
  const base = `http://127.0.0.1:${port}`;
  const admin = { Authorization: `Basic ${Buffer.from("admin:pw").toString("base64")}`, "Content-Type": "application/json" };
  const { token, path: linkPath } = await (await fetch(`${base}/api/agents/souad/access-link`, { method: "POST", headers: admin })).json();
  assert.match(token, /^[a-f0-9]{32}$/);
  assert.equal((await fetch(`${base}/a/${"0".repeat(32)}`, { redirect: "manual" })).status, 403);
  const login = await fetch(`${base}${linkPath}`, { redirect: "manual" });
  assert.equal(login.status, 302);
  assert.equal(login.headers.get("location"), "/#view=leads");
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.match(login.headers.get("set-cookie"), /HttpOnly/);
  const agent = { Cookie: cookie, "Content-Type": "application/json" };
  assert.equal((await fetch(`${base}/`, { headers: { Cookie: cookie } })).status, 200);
  const view = await (await fetch(`${base}/api/state`, { headers: agent })).json();
  assert.equal(view.currentUser.role, "sales");
  assert.equal(view.currentUser.agentId, "souad");
  assert.deepEqual(view.state.students, []);
  assert.ok(view.state.agents.every((item) => !item.accessToken));
  assert.equal((await fetch(`${base}/api/students`, { method: "POST", headers: agent, body: "{}" })).status, 403);
  assert.equal((await fetch(`${base}/api/crm-leads`, { method: "POST", headers: agent, body: JSON.stringify({ name: "Karim", phone: "0633333333" }) })).status, 201);
  const adminView = await (await fetch(`${base}/api/state`, { headers: admin })).json();
  assert.ok(adminView.leadStats.find((row) => row.agentId === "souad").lastSeenAt);
  // Opening the CRM renews the login, so the agent never types a password.
  const home = await fetch(`${base}/`, { headers: { Cookie: cookie } });
  assert.equal(home.status, 200);
  assert.match(home.headers.get("set-cookie") || "", /cmcg_agent=.*Max-Age=15552000/);
  assert.equal(home.headers.get("www-authenticate"), null);
  // /admin forgets the agent link in this browser, so the admin gets the full CRM back.
  const leave = await fetch(`${base}/admin`, { headers: { Cookie: cookie }, redirect: "manual" });
  assert.equal(leave.status, 302);
  assert.equal(leave.headers.get("location"), "/");
  assert.match(leave.headers.get("set-cookie"), /cmcg_agent=;.*Max-Age=0/);
  assert.equal((await fetch(`${base}/`)).status, 401);
  // A new link cuts the old one off with a friendly page, not a password box.
  await fetch(`${base}/api/agents/souad/access-link`, { method: "POST", headers: admin });
  assert.equal((await fetch(`${base}/api/state`, { headers: agent })).status, 401);
  const expired = await fetch(`${base}/`, { headers: { Cookie: cookie } });
  assert.equal(expired.status, 403);
  assert.equal(expired.headers.get("www-authenticate"), null);
  assert.match(await expired.text(), /تغيّر رابطك/);
});

test("form leads link to ads by Meta ids only, never by name", () => {
  const state = {
    agents: [{ id: "souad", name: "souad" }], crmLeads: [], outcomes: [], settings: {},
    campaigns: [{ id: "old", name: "WhatsApp Sept", metaCampaignId: "111" }],
    adSets: [{ id: "as_old", name: "LEADS ADSET", campaignId: "old" }],
    creatives: [{ id: "ad_old", name: "FREE Sesion Image", adSetId: "as_old" }],
  };
  const lead = { id: "l1", source: "form", externalId: "2368565583912478", status: "booked", bookedAt: "2026-10-08T10:00:00.000Z", createdAt: "2026-10-08T09:00:00.000Z", agentId: "souad",
    meta: { campaignId: "6922104145679", campaignName: "Leads Test Campaign", adSetId: "6922104145279", adSetName: "LEADS ADSET", adId: "6922106416679", adName: "FREE Sesion Image" },
    creativeId: "ad_old", adSetId: "as_old", campaignId: "old" }; // what the old matching did
  state.crmLeads.push(lead);
  assert.deepEqual(Leads.attributeLead(state, lead), { creativeId: "", adSetId: "", campaignId: "" });
  Leads.syncLeadOutcomes(state, lead);
  assert.equal(state.outcomes[0].campaignId, "old");
  assert.equal(Leads.reattributeLeads(state), 1);
  assert.equal(lead.campaignId, "");
  assert.equal(state.outcomes[0].campaignId, "");
  // Once the real campaign is imported, the lead links to it.
  state.campaigns.push({ id: "new", name: "Leads Test Campaign", metaCampaignId: "6922104145679" });
  state.adSets.push({ id: "as_new", name: "LEADS ADSET", campaignId: "new", metaAdSetId: "6922104145279" });
  state.creatives.push({ id: "ad_new", name: "FREE Sesion Image", adSetId: "as_new", metaAdId: "6922106416679" });
  assert.equal(Leads.reattributeLeads(state), 1);
  assert.deepEqual([lead.campaignId, lead.adSetId, lead.creativeId], ["new", "as_new", "ad_new"]);
  assert.equal(state.outcomes[0].creativeId, "ad_new");
});

test("an RDV cancelled before its time stops counting; a no-show still counts", () => {
  const state = { agents: [{ id: "souad", name: "souad" }], crmLeads: [], outcomes: [], campaigns: [], adSets: [], creatives: [], settings: {} };
  const lead = { id: "t1", source: "form", status: "booked", bookedAt: "2026-10-08T10:00:00.000Z", createdAt: "2026-10-08T09:00:00.000Z", agentId: "souad", meta: {} };
  state.crmLeads.push(lead);
  Leads.syncLeadOutcomes(state, lead);
  assert.equal(state.outcomes.filter((o) => o.type === "booked").length, 1);
  lead.appointmentAt = "2026-10-12T15:00";
  lead.status = "not_interested"; // changed before the appointment: it was only a test
  lead.statusAt = "2026-10-09T10:00:00.000Z";
  assert.equal(Leads.resyncLeadOutcomes(state), true);
  assert.equal(state.outcomes.filter((o) => o.type === "booked").length, 0);
  lead.statusAt = "2026-10-13T10:00:00.000Z"; // after the appointment: a no-show, still an RDV
  Leads.syncLeadOutcomes(state, lead);
  assert.equal(state.outcomes.filter((o) => o.type === "booked").length, 1);
  lead.status = "registered";
  Leads.syncLeadOutcomes(state, lead);
  assert.deepEqual(state.outcomes.map((o) => o.type).sort(), ["booked", "registered"]);
});

test("hand-added form leads keep the lead-form campaign after re-attribution", () => {
  const state = {
    agents: [{ id: "souad", name: "souad" }], crmLeads: [], outcomes: [], settings: {},
    campaigns: [{ id: "cmp", name: "Leads Test Campaign", metaCampaignId: "C1" }], adSets: [], creatives: [],
  };
  state.crmLeads.push({ id: "sheet", source: "form", externalId: "111", createdAt: "2026-10-08T10:00:00Z", meta: { campaignId: "C1" }, agentId: "souad", status: "new", history: [] });
  const typed = Leads.createManualLead(state, { name: "Typed", phone: "0655555555", status: "registered" }, { agentId: "souad" });
  assert.equal(typed.source, "form");
  assert.equal(typed.campaignId, "cmp");
  Leads.reattributeLeads(state);
  assert.equal(typed.campaignId, "cmp", "restart re-attribution must not wipe it");
  assert.ok(state.outcomes.some((o) => o.leadId === typed.id && o.type === "registered" && o.campaignId === "cmp"));
  // A hand-added lead that lost its campaign gets it back.
  typed.campaignId = "";
  Leads.reattributeLeads(state);
  assert.equal(typed.campaignId, "cmp");
});

test("balanced distribution rotates and never compensates after a pause", () => {
  const state = { agents: [{ id: "souad", name: "souad" }, { id: "wiam", name: "wiam" }], crmLeads: [], outcomes: [], campaigns: [], adSets: [], creatives: [], settings: {} };
  const row = (n) => ({ id: `l:${n}`, created_time: "2026-10-15T10:00:00Z", full_name: `Lead ${n}`, phone_number: `p:+2126000000${String(n).padStart(2, "0")}` });
  const ingest = (n, distribution) => Leads.ingestLeadRows(state, [row(n)], { distribution });
  const both = Leads.normalizeDistribution({ mode: "balanced" });
  const souadPaused = Leads.normalizeDistribution({ mode: "balanced", agents: { souad: { active: false } } });
  let n = 0;
  // Souad paused: Wiam gets 6 in a row.
  for (let i = 0; i < 6; i += 1) ingest(++n, souadPaused);
  // Souad back: they alternate, Souad does NOT receive 6 in a row.
  const after = [];
  for (let i = 0; i < 6; i += 1) { ingest(++n, both); after.push(state.crmLeads.at(-1).agentId); }
  assert.deepEqual(after, ["souad", "wiam", "souad", "wiam", "souad", "wiam"]);
});

test("slots: five-minute windows by the time the form was sent, never by when the sheet arrives", () => {
  Leads.clearShown();
  const slots = Leads.normalizeDistribution({ mode: "slots" });
  const state = baseState(); // Souad and Wiam active, Hassan inactive
  const owner = (at) => Leads.slotOwner(state, slots, at).agentId;
  // Same five-minute window = same agent; the next window = the other one.
  assert.equal(owner("2026-12-07T14:00:00Z"), owner("2026-12-07T14:04:59Z"));
  assert.notEqual(owner("2026-12-07T14:04:59Z"), owner("2026-12-07T14:05:00Z"));
  assert.equal(owner("2026-12-07T14:00:00Z"), owner("2026-12-07T14:10:00Z"));
  // The order moves by one each day: tomorrow the same window belongs to the other agent.
  assert.notEqual(owner("2026-12-07T14:30:00Z"), owner("2026-12-08T14:30:00Z"));
  // Meta writes created_time in the ad account's time zone: same instant, same agent.
  assert.equal(owner("2026-12-07T09:30:00-05:00"), owner("2026-12-07T14:30:00Z"));
  // Every hour is shared: six windows each, so both get leads from every hour, ad and audience.
  for (let h = 0; h < 24; h += 1) {
    const counts = { souad: 0, wiam: 0 };
    for (let m = 0; m < 60; m += 5) counts[owner(Date.UTC(2026, 11, 7, h, m, 30))] += 1;
    assert.deepEqual(counts, { souad: 6, wiam: 6 });
  }
  assert.deepEqual(Leads.slotOwner(state, slots, "2026-12-07T14:22:00Z"), { agentId: owner("2026-12-07T14:22:00Z"), slotStart: "2026-12-07T14:20:00.000Z", slotEnd: "2026-12-07T14:25:00.000Z" });

  // The sheet reaches the CRM later (here two days): each lead keeps the agent of its created_time.
  const rows = ["2026-12-07T09:05:10-05:00", "2026-12-07T09:10:10-05:00", "2026-12-07T09:12:00-05:00"]
    .map((created, i) => sheetRow({ id: `l:s${i}`, created_time: created, phone_number: `p:+21261000000${i}` }));
  Leads.ingestLeadRows(state, rows, { distribution: slots, at: new Date("2026-12-09T08:00:00Z") });
  assert.deepEqual(state.crmLeads.map((lead) => lead.agentId), rows.map((row) => owner(row.created_time)));
  assert.notEqual(state.crmLeads[0].agentId, state.crmLeads[1].agentId);
  assert.equal(state.crmLeads[1].agentId, state.crmLeads[2].agentId);

  // A paused agent leaves the rotation; with nobody active there is no owner (the website shows no number).
  const souadOff = Leads.normalizeDistribution({ mode: "slots", agents: { souad: { active: false } } });
  for (let w = 0; w < 12; w += 1) assert.equal(Leads.slotOwner(state, souadOff, Date.parse("2026-12-07T00:00:00Z") + w * 300000).agentId, "wiam");
  const nobody = Leads.normalizeDistribution({ mode: "slots", agents: { souad: { active: false }, wiam: { active: false } } });
  assert.equal(Leads.slotOwner(state, nobody, "2026-12-07T14:00:00Z").agentId, "");
});

test("slots: pausing, resuming or adding an agent only changes forms sent from that moment on", () => {
  Leads.clearShown();
  const state = baseState(); // Souad and Wiam active, Hassan inactive
  state.settings = { leadDistribution: Leads.normalizeDistribution({ mode: "slots" }) };
  const T0 = Date.parse("2026-12-07T08:00:00Z");
  assert.equal(Leads.recordPoolChange(state, T0), true);
  assert.equal(Leads.recordPoolChange(state, T0 + 1000), false); // same rotation: no new record
  const owner = (at) => Leads.slotOwner(state, state.settings.leadDistribution, at).agentId;
  let souadWindow = T0;
  while (owner(souadWindow) !== "souad") souadWindow += 300000;

  // Souad is paused 2 minutes into her window.
  state.settings.leadDistribution = Leads.normalizeDistribution({ mode: "slots", agents: { souad: { active: false } } });
  assert.equal(Leads.recordPoolChange(state, souadWindow + 2 * 60000), true);
  assert.equal(owner(souadWindow + 60000), "souad"); // sent before the pause: keeps the agent the page showed
  assert.equal(owner(souadWindow + 3 * 60000), "wiam"); // sent after: the other agent
  for (let w = 1; w <= 12; w += 1) assert.equal(owner(souadWindow + 3 * 60000 + w * 300000), "wiam");
  // The sheet arrives hours later: the lead sent before the pause still goes to Souad.
  const rows = [1, 3].map((minute, i) => sheetRow({ id: `l:p${i}`, created_time: new Date(souadWindow + minute * 60000).toISOString(), phone_number: `p:+21261100000${i}` }));
  Leads.ingestLeadRows(state, rows, { distribution: state.settings.leadDistribution, at: new Date(souadWindow + 3 * 3600000) });
  assert.deepEqual(state.crmLeads.map((lead) => lead.agentId), ["souad", "wiam"]);

  // Everybody paused now: a form sent before still has its owner, one sent after has none.
  state.settings.leadDistribution = Leads.normalizeDistribution({ mode: "slots", agents: { souad: { active: false }, wiam: { active: false } } });
  Leads.recordPoolChange(state, souadWindow + 2 * 3600000);
  assert.equal(Leads.pickAgent(state, { createdAt: new Date(souadWindow + 3 * 60000).toISOString() }, state.settings.leadDistribution), "wiam");
  assert.equal(Leads.pickAgent(state, { createdAt: new Date(souadWindow + 2 * 3600000 + 60000).toISOString() }, state.settings.leadDistribution), "");

  // A new agent joins and Souad is back: three-way rotation from that moment, history untouched.
  const joinAt = souadWindow + 5 * 3600000;
  state.agents.push({ id: "nadia", name: "Nadia" });
  state.settings.leadDistribution = Leads.normalizeDistribution({ mode: "slots" });
  Leads.recordPoolChange(state, joinAt);
  const owners = new Set();
  for (let w = 0; w < 6; w += 1) owners.add(owner(joinAt + 60000 + w * 300000));
  assert.deepEqual([...owners].sort(), ["nadia", "souad", "wiam"]);
  assert.equal(owner(souadWindow + 60000), "souad");
  assert.equal(owner(souadWindow + 3 * 60000), "wiam");
  assert.deepEqual(state.settings.leadPool.map((entry) => entry.ids.join("+")), ["souad+wiam", "wiam", "", "nadia+souad+wiam"]);

  // Deleted or deactivated since: she can't receive leads, her past slots go to the next agent of that rotation.
  state.agents.find((agent) => agent.id === "souad").active = false;
  assert.equal(owner(souadWindow + 60000), "wiam");
});

test("slots: a form sent at the end of a window goes to the agent the thank-you page showed", () => {
  Leads.clearShown();
  const slots = Leads.normalizeDistribution({ mode: "slots" });
  const state = baseState();
  const owner = (at) => Leads.slotOwner(state, slots, at).agentId;
  const pick = (sentMs) => Leads.pickAgent(state, { createdAt: new Date(sentMs).toISOString() }, slots);
  const boundary = Date.parse("2026-12-07T14:05:00Z");
  const sent = boundary - 2000; // 2 s before the switch
  const first = owner(sent);
  const second = owner(boundary + 1000);
  assert.notEqual(first, second);
  // No visit recorded (the lead did not open the page): the window owner.
  assert.equal(pick(sent), first);
  // The lead read the end screen a little longer: the page estimated 3 s after the switch and showed the next agent.
  Leads.rememberShown(boundary + 3000, second);
  assert.equal(pick(sent), second);
  // Another visit 8 s earlier that showed the first agent: each lead goes to the visit closest to its own send time.
  Leads.rememberShown(sent - 8000 + 2000, first);
  assert.equal(pick(sent - 8000), first);
  assert.equal(pick(sent), second);
  // Visits far from a send time are ignored.
  assert.equal(pick(boundary + 120000), owner(boundary + 120000));
  // The agent shown can no longer receive leads (deactivated): the window owner among those who can.
  state.agents.find((agent) => agent.id === second).active = false;
  assert.equal(pick(sent), first);
  Leads.clearShown();
});

test("the website's thank-you page reads the slot agent without a login, and only in slots mode", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-slots-test-"));
  const dataFile = path.join(tempDir, "crm.json");
  const initial = baseState();
  initial.agents[0].whatsapp = "+212 605-737846";
  initial.agents[0].aliases = ["Souade", "سعاد"];
  fs.writeFileSync(dataFile, JSON.stringify({ ...initial, settings: { leadDistribution: { mode: "balanced" } } }));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: { ...process.env, PORT: String(port), CRM_DATA_FILE: dataFile, CRM_USER: "admin", CRM_PASSWORD: "pw", DB_HOST: "", DB_USER: "", DB_PASSWORD: "", DB_NAME: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => { child.kill(); fs.rmSync(tempDir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Server start timed out")), 5000);
    child.stdout.on("data", (chunk) => { if (String(chunk).includes("CMCG CRM running")) { clearTimeout(timer); resolve(); } });
  });
  const base = `http://127.0.0.1:${port}`;
  const admin = { Authorization: `Basic ${Buffer.from("admin:pw").toString("base64")}`, "Content-Type": "application/json" };
  const ask = async (query = "") => {
    const response = await fetch(`${base}/api/public/lead-agent${query}`); // no login
    return { status: response.status, cache: response.headers.get("cache-control"), data: await response.json() };
  };

  // Rotation mode: no agent, so the page never shows a number the CRM might not pick.
  assert.deepEqual((await ask()).data, { ok: true, mode: "balanced", agent: null });

  assert.equal((await fetch(`${base}/api/settings/lead-distribution`, { method: "POST", headers: admin, body: JSON.stringify({ mode: "slots" }) })).status, 200);
  const at = new Date(Math.floor(Date.now() / 300000) * 300000 + 2 * 60000).toISOString(); // 2 min into this window
  const slots = Leads.normalizeDistribution({ mode: "slots" });
  const expected = Leads.slotOwner(baseState(), slots, at);
  const expectedNext = Leads.slotOwner(baseState(), slots, expected.slotEnd);
  const card = (id) => (id === "souad" ? { name: "Souad", nameAr: "سعاد", whatsapp: "212605737846" } : { name: "Wiam", nameAr: "", whatsapp: "" });
  const answer = await ask(`?at=${encodeURIComponent(at)}`);
  assert.equal(answer.status, 200);
  assert.equal(answer.cache, "no-store");
  assert.deepEqual(answer.data, { ok: true, mode: "slots", at, agent: card(expected.agentId), slotStart: expected.slotStart, slotEnd: expected.slotEnd, next: card(expectedNext.agentId) });
  assert.equal((await ask("?at=not-a-date")).status, 200); // falls back to now

  // The lead sent at that moment reaches the CRM later and lands on the same agent.
  const csv = `id,created_time,full_name,phone_number\nl:777,${at},Lead Merci,p:+212677777777`;
  assert.equal((await fetch(`${base}/api/crm-leads/import`, { method: "POST", headers: admin, body: JSON.stringify({ csv }) })).status, 200);
  const lead = (await (await fetch(`${base}/api/state`, { headers: admin })).json()).state.crmLeads.find((item) => item.externalId === "777");
  assert.equal(lead.agentId, expected.agentId);

  // The website signs a contact card only for a number an active agent card holds.
  assert.deepEqual((await ask("?number=0605737846")).data, { ok: true, agent: card("souad") });
  assert.deepEqual((await ask("?number=0600000000")).data, { ok: true, agent: null });

  // Pausing takes effect at once (no stale cache) for forms sent from now on; a form sent just
  // before the pause keeps the agent it was shown.
  const before = Date.now() - 1000;
  const ownerBefore = Leads.slotOwner(baseState(), slots, before).agentId;
  const other = ownerBefore === "souad" ? "wiam" : "souad";
  const pause = await fetch(`${base}/api/settings/lead-distribution`, { method: "POST", headers: admin, body: JSON.stringify({ mode: "slots", agents: { [ownerBefore]: { active: false, weight: 1 }, [other]: { active: true, weight: 1 } } }) });
  assert.equal(pause.status, 200);
  assert.equal((await ask(`?at=${Date.now()}`)).data.agent.name, card(other).name);
  assert.equal((await ask(`?at=${before}`)).data.agent.name, card(ownerBefore).name);

  // A changed number and a new agent need no website change: the agent cards are the source.
  const edit = await fetch(`${base}/api/agents/wiam`, { method: "PATCH", headers: admin, body: JSON.stringify({ name: "Wiam", whatsapp: "0705741382", aliases: "وئام", active: true }) });
  assert.equal(edit.status, 200);
  assert.deepEqual((await ask("?number=+212705741382")).data.agent, { name: "Wiam", nameAr: "وئام", whatsapp: "212705741382" });
  const created = await fetch(`${base}/api/agents`, { method: "POST", headers: admin, body: JSON.stringify({ name: "Nadia", whatsapp: "06 61 22 33 44" }) });
  assert.equal(created.status, 201);
  const names = new Set();
  for (let w = 0; w < 6; w += 1) names.add((await ask(`?at=${Date.now() + w * 300000}`)).data.agent?.name);
  assert.equal(names.has("Nadia"), true);
  assert.equal(names.has(card(ownerBefore).name), false); // still paused
  assert.deepEqual((await ask("?number=0661223344")).data.agent, { name: "Nadia", nameAr: "", whatsapp: "212661223344" });
});

test("the form's choices: city, level, when to call and how, recognised by emoji or words", () => {
  const answers = {
    "📍 فين ساكن(ة) دابا؟": "طنجة",
    "🎓 شنو هو آخر مستوى دراسي وصلتي ليه؟": "الثالثة إعدادي (التاسعة)",
    "⏰ المستشارات ديالنا متوفرات من الاثنين للجمعة 10:00 – 20:00 والسبت 10:00 – 12:00. إمتى يناسبك نتاصلو بيك؟": "🌙 المغرب (17:00 – 20:00)",
    "📞 كيفاش تفضل نتواصلو معاك أول مرة؟": "💬 صيفطو ليا ميساج فالواتساب أولاً",
  };
  assert.deepEqual(Leads.contactPreferences(answers), {
    window: { label: "🌙 المغرب (17:00 – 20:00)", start: "17:00", end: "20:00", days: "weekdays" },
    method: "whatsapp",
    level: "الثالثة إعدادي (التاسعة)",
    city: "طنجة",
  });
  // Old form (no such questions): nothing to show.
  assert.equal(Leads.contactPreferences({ "2️⃣ شنو هو المستوى الدراسي ديالك؟ x": "" }), null);
  assert.equal(Leads.parseCallWindow("📅 السبت الصباح (10:00 – 12:00)").days, "saturday");
  assert.deepEqual(Leads.parseCallWindow("de 14h à 17h"), { label: "de 14h à 17h", start: "14:00", end: "17:00", days: "weekdays" });
  assert.equal(Leads.parseCallWindow("⏳ أي وقت (10:00 – 20:00)").days, "any");
  assert.equal(Leads.parseCallWindow("ملي بغيتو").days, "any");
  assert.equal(Leads.parseContactMethod("📞 عيطو ليا مباشرة"), "call");
  assert.equal(Leads.parseContactMethod("Envoyez-moi un message WhatsApp"), "whatsapp");

  // Sheet columns as Meta writes them (spaces -> "_"): the lead keeps its choices and a due time.
  const row = sheetRow({
    id: "l:pref1", created_time: "2026-12-07T10:00:00Z", phone_number: "p:+212688000001",
    "⏰_إمتى_يناسبك_نتاصلو_بيك؟": "🌙_المغرب_(17:00_–_20:00)", "📞_كيفاش_تفضل_نتواصلو_معاك_أول_مرة؟": "📞_عيطو_ليا_مباشرة",
  });
  const state = baseState();
  Leads.ingestLeadRows(state, [row], { distribution: Leads.normalizeDistribution({ mode: "balanced" }) });
  const lead = state.crmLeads[0];
  assert.equal(lead.prefs.method, "call");
  assert.equal(lead.prefs.window.start, "17:00");
  const due = Leads.moroccoParts(Date.parse(lead.dueAt));
  assert.deepEqual([due.weekday, due.hour, due.minute], ["Mon", 17, 0]); // Monday's 17:00 in Morocco
});

test("when to contact: the start of the next window the lead chose, in Morocco time", () => {
  const evening = Leads.parseCallWindow("المغرب (17:00 – 20:00)");
  const morning = Leads.parseCallWindow("الصباح (10:00 – 12:00)");
  const saturday = Leads.parseCallWindow("السبت (10:00 – 12:00)");
  const at = (weekday, hour) => { // a Morocco wall-clock time in the week of 7 Dec 2026 (Monday)
    for (let ms = Date.parse("2026-12-06T00:00:00Z"); ms < Date.parse("2026-12-15T00:00:00Z"); ms += 15 * 60000) {
      const p = Leads.moroccoParts(ms);
      if (p.weekday === weekday && p.hour === hour && p.minute === 0) return ms;
    }
    throw new Error("no such time");
  };
  const local = (ms) => { const p = Leads.moroccoParts(ms); return `${p.weekday} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`; };
  assert.equal(local(Leads.callDueAt(at("Mon", 11), evening)), "Mon 17:00"); // sent before the window: wait for it
  assert.equal(Leads.callDueAt(at("Mon", 18), evening), at("Mon", 18)); // inside the window: now
  assert.equal(local(Leads.callDueAt(at("Fri", 21), morning)), "Mon 10:00"); // Friday night: next weekday morning
  assert.equal(local(Leads.callDueAt(at("Mon", 11), saturday)), "Sat 10:00");
  assert.equal(Leads.callDueAt(at("Mon", 11), Leads.parseCallWindow("أي وقت")), at("Mon", 11));
  assert.equal(Leads.callDueAt(at("Mon", 11), null), at("Mon", 11)); // no choice in the form
});

// A Morocco wall-clock time in the week of Monday 7 Dec 2026, and back to "Mon 17:00".
function moroccoAt(weekday, hour, minute = 0) {
  for (let ms = Date.parse("2026-12-06T00:00:00Z"); ms < Date.parse("2026-12-15T00:00:00Z"); ms += 5 * 60000) {
    const p = Leads.moroccoParts(ms);
    if (p.weekday === weekday && p.hour === hour && p.minute === minute) return ms;
  }
  throw new Error("no such time");
}
const moroccoLabel = (ms) => { const p = Leads.moroccoParts(ms); return `${p.weekday} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`; };
const isoAt = (ms) => new Date(ms).toISOString();

test("time-window warnings: the lead's time comes, is ending, was missed; a call or message stops them", () => {
  const evening = Leads.parseCallWindow("المغرب (17:00 – 20:00)");
  const span = ([start, end]) => `${moroccoLabel(start)}-${moroccoLabel(end)}`;
  // The chosen time on its next 3 days (weekdays), the first starting at the form time when sent inside it.
  assert.deepEqual(Leads.contactWindows(moroccoAt("Mon", 11), evening).map(span), ["Mon 17:00-Mon 20:00", "Tue 17:00-Tue 20:00", "Wed 17:00-Wed 20:00"]);
  assert.deepEqual(Leads.contactWindows(moroccoAt("Mon", 18), evening).map(span), ["Mon 18:00-Mon 20:00", "Tue 17:00-Tue 20:00", "Wed 17:00-Wed 20:00"]);
  assert.deepEqual(Leads.contactWindows(moroccoAt("Fri", 21), evening).map(span), ["Mon 17:00-Mon 20:00", "Tue 17:00-Tue 20:00", "Wed 17:00-Wed 20:00"]);
  assert.deepEqual(Leads.contactWindows(moroccoAt("Mon", 11), Leads.parseCallWindow("السبت (10:00 – 12:00)")).map(span), ["Sat 10:00-Sat 12:00"]);
  assert.deepEqual(Leads.contactWindows(moroccoAt("Mon", 11), Leads.parseCallWindow("أي وقت")), []);

  // A sheet row keeps its windows next to its due time.
  const state = baseState();
  Leads.ingestLeadRows(state, [sheetRow({ id: "l:win1", created_time: isoAt(moroccoAt("Mon", 11)), phone_number: "p:+212688000002", "⏰_إمتى_يناسبك_نتاصلو_بيك؟": "🌙_المغرب_(17:00_–_20:00)" })], { distribution: Leads.normalizeDistribution({ mode: "balanced" }) });
  const lead = state.crmLeads[0];
  assert.equal(lead.dueAt, lead.windows[0][0]);
  assert.deepEqual(lead.windows.map(([start, end]) => span([Date.parse(start), Date.parse(end)])), ["Mon 17:00-Mon 20:00", "Tue 17:00-Tue 20:00", "Wed 17:00-Wed 20:00"]);

  const at = (weekday, hour, minute) => Leads.windowAlert(lead, moroccoAt(weekday, hour, minute));
  assert.equal(at("Mon", 12).key, "later");
  assert.deepEqual([at("Mon", 17).key, at("Mon", 17).round], ["now", 0]); // the time has just come
  assert.equal(at("Mon", 19, 25).key, "now");
  assert.equal(at("Mon", 19, 30).key, "closing"); // 30 minutes left
  const missed = at("Mon", 20);
  assert.deepEqual([missed.key, missed.round, moroccoLabel(missed.next)], ["missed", 0, "Tue 17:00"]);
  assert.deepEqual([at("Tue", 17).key, at("Tue", 17).round], ["now", 1]); // back the next day at its time
  assert.deepEqual([at("Wed", 21).key, at("Wed", 21).next], ["missed", undefined]); // the last day: missed…
  assert.equal(at("Thu", 21), null); // …for 24 hours, then the usual "cold lead"

  // A call or WhatsApp message from 15 minutes before its time stops the warnings, an earlier one does not.
  assert.equal(Leads.windowAlert({ ...lead, lastWhatsappAt: isoAt(moroccoAt("Mon", 16, 50)) }, moroccoAt("Mon", 20)), null);
  assert.equal(Leads.windowAlert({ ...lead, lastTapAt: isoAt(moroccoAt("Mon", 21)) }, moroccoAt("Tue", 17)), null);
  assert.equal(Leads.windowAlert({ ...lead, status: "no_answer", lastCallAt: isoAt(moroccoAt("Mon", 12)) }, moroccoAt("Mon", 17)).key, "now");
  // Any other status (RDV, callback, not interested…) stops them too.
  assert.equal(Leads.windowAlert({ ...lead, status: "callback" }, moroccoAt("Mon", 20)), null);
  assert.equal(Leads.windowAlert({ ...lead, status: "booked" }, moroccoAt("Mon", 17)), null);

  // Leads saved before this change: their windows come from the form choice, and are saved once.
  const old = { id: "old", status: "new", createdAt: isoAt(moroccoAt("Mon", 11)), dueAt: isoAt(moroccoAt("Mon", 17)), prefs: { window: evening } };
  assert.equal(Leads.windowAlert(old, moroccoAt("Mon", 19, 45)).key, "closing");
  const saved = { crmLeads: [old, { id: "any", status: "new", createdAt: old.createdAt, prefs: { window: Leads.parseCallWindow("أي وقت") } }, { id: "none", status: "new", createdAt: old.createdAt }] };
  assert.equal(Leads.fillContactWindows(saved), 1);
  assert.equal(Leads.fillContactWindows(saved), 0);
  assert.equal(old.windows.length, 3);
  assert.equal(old.dueAt, isoAt(moroccoAt("Mon", 17)));

  // Alert texts in Morocco time.
  assert.equal(Leads.moroccoWhen(moroccoAt("Mon", 17), moroccoAt("Mon", 9)), "اليوم 17:00");
  assert.equal(Leads.moroccoWhen(moroccoAt("Tue", 17), moroccoAt("Mon", 20)), "غداً 17:00");
  assert.equal(Leads.moroccoWhen(moroccoAt("Wed", 17), moroccoAt("Mon", 20)), "الأربعاء 17:00");
  assert.equal(Leads.moroccoClock(moroccoAt("Mon", 9, 5)), "09:05");
});

// RFC 8291 decryption, as the phone does it.
function decryptPush(body, browserKeys, authSecret) {
  const salt = body.subarray(0, 16);
  const keyLength = body.readUInt8(20);
  const serverPublic = body.subarray(21, 21 + keyLength);
  const secret = browserKeys.computeSecret(serverPublic);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), browserKeys.getPublicKey(), serverPublic]);
  const ikm = Buffer.from(crypto.hkdfSync("sha256", secret, authSecret, info, 32));
  const cek = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const data = body.subarray(21 + keyLength);
  const decipher = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(data.subarray(-16));
  const plain = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]);
  return JSON.parse(plain.subarray(0, -1).toString());
}

test("the server rings the agent when a lead's time comes, is ending or was missed, once each", async (t) => {
  const Push = require("../push.js");
  // A fake push service: it decrypts what the CRM sends to each phone.
  const devices = {};
  const received = [];
  const pushService = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const owner = req.url.slice(1);
      received.push({ owner, ...decryptPush(Buffer.concat(chunks), devices[owner].ecdh, devices[owner].auth) });
      res.writeHead(201);
      res.end();
    });
  });
  await new Promise((resolve) => pushService.listen(0, "127.0.0.1", resolve));
  t.after(() => pushService.close());
  const subscriptions = ["souad", "admin"].map((owner) => {
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.generateKeys();
    devices[owner] = { ecdh, auth: crypto.randomBytes(16) };
    return { endpoint: `http://127.0.0.1:${pushService.address().port}/${owner}`, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: devices[owner].auth.toString("base64url") }, owner, createdAt: "2026-01-01T00:00:00Z" };
  });

  const now = Date.now();
  const min = 60000;
  const window = { label: "المغرب (17:00 – 20:00)", start: "17:00", end: "20:00", days: "weekdays" };
  const lead = (id, extra = {}) => ({
    id, source: "form", name: id, phone: "212600000001", agentId: "souad", status: "new", history: [],
    createdAt: isoAt(now - 1440 * min), assignedAt: isoAt(now - 1440 * min), prefs: { window, method: "call" },
    alerts: { count: 4 }, // the usual new-lead alerts are done
    ...extra,
  });
  const span = (from, to) => [isoAt(now + from * min), isoAt(now + to * min)];
  const initial = baseState();
  initial.crmLeads = [
    lead("Closing", { dueAt: isoAt(now - 40 * min), windows: [span(-40, 20)] }),
    lead("Missed", { dueAt: isoAt(now - 180 * min), windows: [span(-180, -60), span(1200, 1380)], prefs: { window, method: "whatsapp" } }),
    lead("CalledEarly", { status: "no_answer", lastCallAt: isoAt(now - 300 * min), dueAt: isoAt(now - 10 * min), windows: [span(-10, 120)] }),
    lead("TimeCame", { alerts: undefined, dueAt: isoAt(now - 2 * min), windows: [span(-2, 120)] }), // its 5-minute reminder is not due yet
    lead("Reached", { lastTapAt: isoAt(now - 120 * min), dueAt: isoAt(now - 180 * min), windows: [span(-180, -60)] }),
    lead("Booked", { status: "booked", dueAt: isoAt(now - 180 * min), windows: [span(-180, -60)] }),
    lead("OldForm", { createdAt: "2026-10-05T10:00:00Z", assignedAt: "2026-10-05T10:00:00Z", dueAt: "2026-10-05T16:00:00Z" }),
  ];
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-window-test-"));
  const dataFile = path.join(tempDir, "crm.json");
  fs.writeFileSync(dataFile, JSON.stringify({ ...initial, settings: { leadDistribution: { mode: "balanced" } }, push: { ...Push.generateVapidKeys(), since: "2026-01-01T00:00:00Z", subscriptions } }));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const start = async () => {
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
      env: { ...process.env, PORT: String(port), CRM_DATA_FILE: dataFile, CRM_PUSH: "1", CRM_USER: "admin", CRM_PASSWORD: "pw", NO_PROXY: "127.0.0.1,localhost", DB_HOST: "", DB_USER: "", DB_PASSWORD: "", DB_NAME: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    t.after(() => child.kill());
    let log = "";
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Server start timed out")), 5000);
      child.stdout.on("data", (chunk) => { log += chunk; if (log.includes("CMCG CRM running")) { clearTimeout(timer); resolve(); } });
    });
    return { child, log: () => log };
  };
  const waitFor = async (count, ms = 8000) => {
    const until = Date.now() + ms;
    while (received.length < count && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
    await new Promise((resolve) => setTimeout(resolve, 600)); // and nothing more
  };

  const first = await start();
  await waitFor(6);
  const titles = (owner) => received.filter((item) => item.owner === owner).map((item) => item.title).sort();
  assert.deepEqual(titles("souad"), [
    "⏰ حان وقت CalledEarly", // called before its time, no answer: its time has come
    "⏰ حان وقت الاتصال بـ TimeCame", // a new lead's time came: the usual first alert
    "⏳ وقت Closing ينتهي على " + Leads.moroccoClock(now + 20 * min),
    "⚠️ فات الوقت الذي اختاره Missed",
  ].sort());
  assert.deepEqual(titles("admin"), ["⚠️ Souad لم تتواصل مع Missed في وقته", "📥 رسالة جديدة لـ Souad"].sort());
  const missedPush = received.find((item) => item.owner === "souad" && item.window === "missed");
  assert.equal(missedPush.whatsapp, true);
  assert.match(missedPush.body, /^كان 17:00–20:00 ولم يتم التواصل معه\. أرسلي اعتذاراً قصيراً على واتساب، أو تواصلي في وقته التالي: /);
  assert.match(received.find((item) => item.window === "closing").body, /^بقيت (19|20) دقيقة على نهاية الوقت الذي اختاره \(17:00–20:00\)\. اتصلي الآن 📞$/);
  assert.equal(received.find((item) => item.title.includes("CalledEarly")).url, `/#view=leads&lead=CalledEarly`);

  // Saved: each moment rang once; the usual alerts kept their count; the old lead got its windows.
  const saved = JSON.parse(fs.readFileSync(dataFile, "utf8")).crmLeads;
  const byId = (id) => saved.find((item) => item.id === id);
  assert.deepEqual(byId("Closing").alerts, { count: 4, window: { closing: 0 } });
  assert.deepEqual(byId("Missed").alerts, { count: 4, window: { missed: 0 } });
  assert.deepEqual(byId("CalledEarly").alerts, { count: 4, window: { now: 0 } });
  assert.equal(byId("TimeCame").alerts.count, 1);
  assert.equal(byId("TimeCame").alerts.window, undefined);
  assert.equal(byId("OldForm").windows.length, 3);
  assert.match(first.log(), /Time windows added to 1 lead\(s\)/);

  // A restart never rings the same moment again.
  first.child.kill();
  const before = received.length;
  await start();
  await waitFor(before + 1, 2500);
  assert.deepEqual(received.slice(before), []);
});
