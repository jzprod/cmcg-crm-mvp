// CMCG Sales Desk: the 15 acceptance tests of the build brief, on the pure logic
// (desk.js) and end to end through the real HTTP server (permissions, CSRF,
// persistence across a restart, concurrent edits).
process.env.CRM_SHEET_SYNC = "0";
process.env.CRM_INTEGRATIONS = "0";
process.env.CRM_PUSH = "0";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const Desk = require("../desk");
const Leads = require("../leads");
const { createStorage } = require("../storage");
const { createIntegrations } = require("../integrations");
const SheetMap = require("../integrations/sheet-mapping");

const HOUR = 3600 * 1000;
const wiam = { role: "sales", agentId: "ag_w", by: "Wiam" };
const souad = { role: "sales", agentId: "ag_s", by: "Souad" };
const manager = { role: "manager", agentId: "", by: "Responsable" };
const admin = { role: "admin", agentId: "", by: "Admin" };

function makeState(extra = {}) {
  const state = {
    agents: [{ id: "ag_w", name: "Wiam", active: true }, { id: "ag_s", name: "Souad", active: true }],
    programs: [{ id: "prg_c", name: "Comptabilité pratique" }, { id: "prg_rh", name: "Executive RH" }],
    crmLeads: [], students: [], payments: [], outcomes: [], campaigns: [], adSets: [], creatives: [], dailyLogs: [],
    settings: { desk: { enabled: true } },
    ...extra,
  };
  return Desk.normalizeDesk(state);
}
const tomorrow = () => Desk.addDays(Desk.casaDay(Date.now()), 1);
function expectDeskError(fn, status) {
  try { fn(); } catch (error) {
    assert.ok(error instanceof Desk.DeskError, `expected DeskError, got ${error.message}`);
    assert.equal(error.status, status, error.message);
    return error;
  }
  assert.fail(`expected a ${status} DeskError`);
}

// ---------------------------------------------------------------- time
test("Casablanca time: local <-> UTC round trip, invalid dates rejected", () => {
  const iso = Desk.casaToUtc("2026-12-11T15:30");
  assert.equal(Desk.casaLocal(iso), "2026-12-11T15:30");
  assert.equal(Desk.casaToUtc("2026-02-30T10:00"), "", "no 30 February");
  assert.equal(Desk.casaToUtc("2026-12-11 15:30"), "", "strict format");
  // Summer: Morocco is UTC+1 most of the year (and UTC+0 during Ramadan): the
  // conversion follows the tz database instead of a fixed offset.
  const summer = Desk.casaToUtc("2026-07-01T12:00");
  assert.equal(Desk.casaLocal(summer), "2026-07-01T12:00");
});

// ---------------------------------------------------------------- 1. new lead
test("1. New lead: one lead saved with the agent, timestamps, phone kept as text", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "06 12 34 56 78", name: "Sara", level: "Bac", formation: "comptabilité pratique", city: "Tanger", channel: "Appel entrant" }, wiam);
  assert.equal(state.crmLeads.length, 1);
  assert.equal(lead.desk, true);
  assert.equal(lead.agentId, "ag_w");
  assert.equal(lead.phone, "212612345678", "normalized for duplicate matching");
  assert.equal(typeof lead.phone, "string");
  assert.equal(lead.phoneRaw, "06 12 34 56 78", "original input retained");
  assert.equal(Desk.phoneDisplay(lead.phone), "06 12 34 56 78", "leading zero preserved for display");
  assert.equal(lead.formationId, "prg_c", "formation matched to the real programme");
  assert.equal(lead.level, "Bac");
  assert.equal(lead.city, "Tanger");
  assert.ok(Date.parse(lead.createdAt) && Date.parse(lead.assignedAt));
  assert.equal(lead.history[0].type, "created");
  assert.equal(lead.status, "new");
  assert.equal(lead.campaignId, "", "no campaign invented for a hand-typed prospect");
  // A bad number is refused, a foreign one only warned.
  expectDeskError(() => Desk.createProspect(state, { phone: "0612" }, wiam), 400);
  const foreign = Desk.createProspect(state, { phone: "+33 6 12 34 56 78" }, wiam);
  assert.match(foreign.warning, /étranger/);
});

test("Double submit with the same clientRef returns the first lead (no duplicate)", () => {
  const state = makeState();
  const first = Desk.createProspect(state, { phone: "0612345670", clientRef: "ref-1" }, wiam);
  const again = Desk.createProspect(state, { phone: "0612345670", clientRef: "ref-1" }, wiam);
  assert.equal(again.replay, true);
  assert.equal(again.lead.id, first.lead.id);
  assert.equal(state.crmLeads.length, 1);
});

// ---------------------------------------------------------------- 2. duplicate
test("2. Duplicate phone: another agent is shown the existing record and owner, nothing created", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345678", name: "Sara Alami", formation: "Comptabilité pratique" }, wiam);
  const error = expectDeskError(() => Desk.createProspect(state, { phone: "+212 612-345678", name: "Sara" }, souad), 409);
  const [dupe] = error.extra.duplicates;
  assert.equal(dupe.id, lead.id);
  assert.equal(dupe.ownerName, "Wiam");
  assert.equal(dupe.mine, false);
  assert.equal(dupe.canOpen, false, "Souad cannot open Wiam's lead");
  assert.equal(dupe.formation, "", "no details of another agent's record");
  assert.equal(dupe.name, "Sara", "first name only");
  assert.equal(state.crmLeads.length, 1);
  // A Meta form lead with the same number is found too.
  state.crmLeads.push({ id: "lea_form", source: "form", externalId: "999", phone: "212600000009", agentId: "ag_s", status: "new", createdAt: new Date().toISOString() });
  const formDupe = expectDeskError(() => Desk.createProspect(state, { phone: "0600000009" }, wiam), 409);
  assert.equal(formDupe.extra.duplicates[0].source, "Formulaire Meta");
  // Same person, a second course: one contact, two interests.
  Desk.addInterest(state, lead, { formation: "Executive RH" }, wiam);
  assert.deepEqual(lead.interests.map((item) => item.formation), ["Comptabilité pratique", "Executive RH"]);
  assert.equal(state.crmLeads.filter((item) => item.desk).length, 1);
  // Editing a phone into an existing number is refused as well.
  const other = Desk.createProspect(state, { phone: "0612000000" }, wiam).lead;
  expectDeskError(() => Desk.editProspect(state, other, { phone: "0612345678", rev: other.rev }, wiam), 409);
});

// ---------------------------------------------------------------- 3. callback
test("3. Callback tomorrow 15:30: task in the agenda, notifications and supervisor view", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345678", name: "Sara" }, wiam);
  const at = `${tomorrow()}T15:30`;
  const { task } = Desk.applyAction(state, lead, { action: "callback", preset: "custom", at, rev: lead.rev }, wiam);
  assert.equal(task.dueAt, Desk.casaToUtc(at), "stored in UTC");
  assert.equal(task.status, "open");
  assert.equal(lead.status, "callback");
  assert.equal(lead.callbackAt, at, "local mirror for the rest of the CRM");
  assert.equal(lead.outcome.code, "callback_requested");
  const due = Date.parse(task.dueAt);
  assert.ok(Desk.flagsFor(state, lead, due).includes("a_rappeler"));
  const queue = Desk.buildQueue(state, wiam, due);
  assert.equal(queue[0].leadId, lead.id);
  assert.equal(queue[0].group, 2, "callback due now");
  const payload = Desk.deskPayload(state, manager, due);
  assert.ok(payload.tasks.some((item) => item.id === task.id), "supervisor sees it");
  const jobs = Desk.collectReminders(state, due + 60 * 1000);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].agentId, "ag_w");
  assert.doesNotMatch(jobs[0].title + jobs[0].body, /612345678/, "no phone number on the lock screen");
  assert.equal(Desk.collectReminders(state, due + 2 * 60 * 1000).length, 0, "never pushed twice");
  const overdue = Desk.collectReminders(state, due + 31 * 60 * 1000);
  assert.equal(overdue[0].kind, "overdue");
});

// ---------------------------------------------------------------- 4. no date
test("4. Callback without a date: unscheduled queue, no invented time", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345678" }, wiam);
  const { task } = Desk.applyAction(state, lead, { action: "callback", preset: "unscheduled" }, wiam);
  assert.equal(task.dueAt, "");
  assert.equal(lead.callbackAt, "");
  const queue = Desk.buildQueue(state, wiam);
  assert.equal(queue.find((item) => item.leadId === lead.id).group, 6);
  assert.equal(Desk.collectReminders(state, Date.now() + 48 * HOUR).length, 0, "nothing scheduled, nothing pushed");
});

// ---------------------------------------------------------------- 5. appointment
test("5. RDV: appointment record, calendar, lead stage synchronised; hours and conflicts enforced", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345678" }, wiam);
  const at = `${tomorrow()}T15:00`;
  const { appointment } = Desk.applyAction(state, lead, { action: "rdv", at, note: "avec sa sœur" }, wiam);
  assert.equal(state.deskAppointments.length, 1);
  assert.equal(appointment.status, "fixe");
  assert.equal(appointment.startAt, Desk.casaToUtc(at));
  assert.equal(appointment.agentId, "ag_w");
  assert.equal(lead.status, "booked");
  assert.equal(lead.appointmentAt, at);
  assert.ok(lead.bookedAt);
  assert.ok(Desk.flagsFor(state, lead).includes("rdv_a_venir"));
  // Confirmation task the day before, when that moment is still ahead.
  const later = Desk.createProspect(state, { phone: "0612000099" }, wiam).lead;
  const far = Desk.applyAction(state, later, { action: "rdv", at: `${Desk.addDays(tomorrow(), 3)}T15:00` }, wiam).appointment;
  const confirm = state.deskTasks.find((task) => task.type === "confirm_rdv" && task.appointmentId === far.id);
  assert.ok(confirm, "confirmation task the day before");
  assert.equal(Desk.casaLocal(confirm.dueAt), `${Desk.addDays(tomorrow(), 2)}T17:00`);
  assert.ok(lead.history.some((item) => item.type === "rdv_booked"));
  // Outside opening hours, or in the past: refused.
  const other = Desk.createProspect(state, { phone: "0612000001" }, wiam).lead;
  expectDeskError(() => Desk.applyAction(state, other, { action: "rdv", at: `${tomorrow()}T09:00` }, wiam), 400);
  expectDeskError(() => Desk.applyAction(state, other, { action: "rdv", at: "2020-01-01T12:00" }, wiam), 400);
  // Same agent, same slot: conflict until explicitly confirmed.
  const clash = expectDeskError(() => Desk.applyAction(state, other, { action: "rdv", at }, wiam), 409);
  assert.equal(clash.extra.canForce, true);
  assert.equal(other.status, "new", "nothing changed on a refused booking");
  assert.equal(other.callAttempts, 0, "no attempt recorded for a refused booking");
  // Reschedule keeps the history of the first RDV.
  const moved = Desk.updateAppointment(state, appointment, { action: "reschedule", at: `${tomorrow()}T16:00`, rev: lead.rev, rdvReason: "La personne a demandé une autre heure" }, wiam);
  assert.equal(appointment.status, "reporte");
  assert.equal(moved.appointment.rescheduledFrom, appointment.id);
  assert.equal(lead.appointmentAt, `${tomorrow()}T16:00`);
});

// ---------------------------------------------------------------- 6. missed
test("6. Missed RDV: history kept, follow-up created and schedulable", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345678" }, wiam);
  const { appointment } = Desk.applyAction(state, lead, { action: "rdv", at: `${tomorrow()}T12:00` }, wiam);
  const later = Date.parse(appointment.startAt) + 2 * HOUR;
  Desk.updateAppointment(state, appointment, { action: "no_show", rev: lead.rev }, wiam, later);
  assert.equal(appointment.status, "non_presente");
  assert.deepEqual(appointment.history.map((item) => item.to), ["fixe", "non_presente"]);
  assert.equal(lead.status, "callback");
  assert.ok(Leads.leadHadRdv(lead) || lead.bookedAt, "the RDV stays counted");
  const followUp = state.deskTasks.find((task) => task.type === "follow_up" && task.status === "open");
  assert.ok(followUp, "follow-up task created");
  assert.ok(Desk.flagsFor(state, lead, later).includes("rdv_manques"));
  const { task } = Desk.applyAction(state, lead, { action: "callback", preset: "tomorrow", talked: false }, wiam);
  assert.equal(task.id, followUp.id, "the follow-up is rescheduled, not duplicated");
  assert.ok(task.dueAt);
  assert.ok(lead.history.some((item) => item.type === "rdv_no_show"));
  // A no-show cannot be recorded before the RDV.
  const other = Desk.createProspect(state, { phone: "0612000002" }, wiam).lead;
  const second = Desk.applyAction(state, other, { action: "rdv", at: `${tomorrow()}T13:00` }, wiam).appointment;
  expectDeskError(() => Desk.updateAppointment(state, second, { action: "no_show" }, wiam), 400);
});

// ---------------------------------------------------------------- 7. BV
test("7. BV: attempt recorded, an established RDV and stage are untouched, nothing auto-scheduled", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345678" }, wiam);
  const { appointment } = Desk.applyAction(state, lead, { action: "rdv", at: `${tomorrow()}T14:00` }, wiam);
  const tasksBefore = state.deskTasks.length;
  const result = Desk.applyAction(state, lead, { action: "bv", rev: lead.rev }, wiam);
  assert.equal(lead.status, "booked", "stage kept");
  assert.equal(appointment.status, "fixe", "RDV kept");
  assert.equal(lead.outcome.code, "voicemail");
  assert.equal(lead.history.filter((item) => item.type === "attempt").pop().outcome, "voicemail");
  assert.equal(state.deskTasks.length, tasksBefore, "no automatic follow-up");
  assert.ok(result.suggestion?.at, "only a suggestion");
  // On a new lead, BV moves it to "en cours de contact" and counts one attempt.
  const fresh = Desk.createProspect(state, { phone: "0612000003" }, wiam).lead;
  Desk.applyAction(state, fresh, { action: "bv" }, wiam);
  assert.equal(fresh.status, "no_answer");
  assert.equal(fresh.callAttempts, 1);
  assert.ok(Desk.flagsFor(state, fresh).includes("sans_reponse"));
  assert.equal(Desk.stageOf(fresh), "en_contact");
});

// ---------------------------------------------------------------- 8. registration
test("8. Inscrit: pending until an authorised role links the student; unpaid is not revenue", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345678", name: "Sara Alami", formation: "Comptabilité pratique" }, wiam);
  Desk.applyAction(state, lead, { action: "registered", note: "groupe du soir" }, wiam);
  assert.notEqual(lead.status, "registered", "an agent's choice is not a verified registration");
  assert.equal(lead.registration.status, "pending");
  assert.equal(Desk.stageOf(lead), "inscription");
  let report = Desk.marketingReport(state, {});
  assert.equal(report.total.verifiedRegistrations, 0);
  assert.equal(report.total.collected, 0);
  assert.ok(state.deskNotices.some((notice) => notice.to === "managers" && notice.type === "registration"));
  // Agents cannot verify.
  expectDeskError(() => Desk.verifyRegistration(state, lead, { studentId: "std_1" }, wiam), 403);
  // Manager links the real student (created in Groupes & paiements) and its payment.
  state.students.push({ id: "std_1", name: "Sara Alami", phone: "0612345678", totalDue: 6000, registeredAt: Desk.casaDay(Date.now()) });
  const verified = Desk.verifyRegistration(state, lead, { studentId: "std_1" }, manager);
  assert.equal(lead.status, "registered");
  assert.equal(lead.studentId, "std_1");
  assert.equal(state.students[0].crmLeadId, lead.id);
  assert.equal(verified.payment.paid, 0, "no payment yet");
  report = Desk.marketingReport(state, {});
  assert.equal(report.total.verifiedRegistrations, 1);
  assert.equal(report.total.paidRegistrations, 0, "verified but unpaid is not paid");
  state.payments.push({ id: "pay_1", studentId: "std_1", amount: 1500 });
  report = Desk.marketingReport(state, {});
  assert.equal(report.total.paidRegistrations, 1);
  assert.equal(report.total.collected, 1500);
  assert.equal(report.total.outstanding, 4500);
  // A student record can back only one lead (no double revenue).
  const twin = Desk.createProspect(state, { phone: "0612000004" }, wiam).lead;
  Desk.applyAction(state, twin, { action: "registered" }, wiam);
  expectDeskError(() => Desk.verifyRegistration(state, twin, { studentId: "std_1" }, manager), 409);
});

test("8b. Desk prospects never enter the Meta CAPI queue or the Google-Sheet feedback", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-desk-capi-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = new Date().toISOString();
  const deskLead = { id: "lea_desk", desk: true, source: "desk", name: "Sara", phone: "212612345678", status: "registered", bookedAt: now, registeredAt: now, statusAt: now, createdAt: now };
  const state = { agents: [], crmLeads: [deskLead], outcomes: [], campaigns: [], adSets: [], creatives: [], dailyLogs: [], adAccounts: [], settings: { profit: { revenuePerRegistered: 3000 }, integrations: { capi: { enabled: true, mode: "test" } } } };
  fs.writeFileSync(path.join(dir, "crm.json"), JSON.stringify(state));
  const storage = createStorage({ dataFile: path.join(dir, "crm.json"), createEmptyState: () => ({}), normalizeState: (s) => s });
  await storage.init();
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => '{"events_received":1}' }; };
  let chain = Promise.resolve();
  const lock = () => { let release; const previous = chain; chain = new Promise((r) => { release = r; }); return previous.then(() => release); };
  const service = createIntegrations({ storage, lock, Leads, helpers: {}, env: { META_DATASET_ID: "999", META_ACCESS_TOKEN: "tok", META_TEST_EVENT_CODE: "T1" }, fetchImpl, log: { error() {} } });
  await service.init();
  await service.tickCapi();
  assert.equal(sent.length, 0, "no conversion sent for a Desk prospect");
  assert.equal(SheetMap.eligibility(deskLead, SheetMap.normalizeSheetFeedbackSettings({})).eligible, false);
});

// ---------------------------------------------------------------- 9. attribution
test("9. Attribution: Meta identifiers preserved, placement never guessed", () => {
  const state = makeState({ campaigns: [{ id: "cmp_1", name: "Comptabilité Tanger", metaCampaignId: "120200" }] });
  const metaLead = {
    id: "lea_meta", source: "form", externalId: "l:555", phone: "212611111111", status: "new", createdAt: new Date().toISOString(),
    meta: { formId: "f:1149002150936595", campaignId: "120200", adSetId: "120201", adId: "120202", adName: "Video A" }, campaignId: "cmp_1", attributionSource: "",
  };
  state.crmLeads.push(metaLead);
  const before = JSON.stringify(metaLead);
  // Desk activity on other leads never rewrites the Meta lead.
  const { lead } = Desk.createProspect(state, { phone: "0612345678", channel: "WhatsApp" }, wiam);
  Desk.applyAction(state, lead, { action: "interested" }, wiam);
  assert.equal(JSON.stringify(metaLead), before);
  assert.equal(lead.attribution.provenance, "declared_by_agent");
  assert.equal(lead.campaignId, "");
  const report = Desk.marketingReport(state, {});
  assert.equal(report.provenance.form, 1);
  assert.equal(report.provenance.declared, 1);
  assert.equal(report.campaigns[0].campaignId, "cmp_1");
  assert.match(report.placementNote, /jamais attribué à un prospect/);
  assert.equal(report.spend.available, false);
  assert.equal(report.groups[0].costs.lead, null, "no spend: cost unavailable, not 0");
  state.dailyLogs.push({ id: "log1", date: Desk.casaDay(Date.now()), campaignId: "cmp_1", spend: 200 });
  const withSpend = Desk.marketingReport(state, {});
  assert.equal(withSpend.spend.available, true);
  assert.equal(withSpend.groups[0].costs.lead, 200);
});

// ---------------------------------------------------------------- 10. filters
test("10. Filter RDV aujourd'hui: only that day's appointments, accurate count", () => {
  const state = makeState();
  const a = Desk.createProspect(state, { phone: "0612000010" }, wiam).lead;
  const b = Desk.createProspect(state, { phone: "0612000011" }, wiam).lead;
  Desk.createProspect(state, { phone: "0612000012" }, wiam);
  Desk.applyAction(state, a, { action: "rdv", at: `${tomorrow()}T15:00` }, wiam);
  Desk.applyAction(state, b, { action: "rdv", at: `${Desk.addDays(tomorrow(), 2)}T15:00` }, wiam);
  const thatMorning = Date.parse(Desk.casaToUtc(`${tomorrow()}T09:00`));
  const payload = Desk.deskPayload(state, wiam, thatMorning);
  const today = payload.leads.filter((lead) => lead.flags.includes("rdv_aujourdhui"));
  assert.deepEqual(today.map((lead) => lead.id), [a.id]);
  assert.equal(payload.leads.filter((lead) => lead.flags.includes("rdv_a_venir")).length, 2);
  assert.equal(payload.leads.filter((lead) => lead.flags.includes("nouveaux")).length, 1);
  assert.equal(payload.leads.length, 3);
});

// ---------------------------------------------------------------- queue order
test("PROSPECT SUIVANT: transparent order, oldest new lead first, reasons given", () => {
  const state = makeState();
  const old = Desk.createProspect(state, { phone: "0612000020" }, wiam).lead;
  old.createdAt = new Date(Date.now() - 50 * HOUR).toISOString();
  const recent = Desk.createProspect(state, { phone: "0612000021" }, wiam).lead;
  const late = Desk.createProspect(state, { phone: "0612000022" }, wiam).lead;
  const { task } = Desk.applyAction(state, late, { action: "callback", preset: "custom", at: `${tomorrow()}T12:00` }, wiam);
  const after = Date.parse(task.dueAt) + HOUR;
  const queue = Desk.buildQueue(state, wiam, after);
  assert.equal(queue[0].leadId, late.id);
  assert.equal(queue[0].group, 1);
  assert.match(queue[0].reason, /En retard/);
  const news = queue.filter((item) => item.group === 4).map((item) => item.leadId);
  assert.deepEqual(news, [old.id, recent.id], "older uncontacted lead is never skipped");
  assert.match(queue.find((item) => item.leadId === old.id).reason, /le plus ancien/);
});

// ---------------------------------------------------------------- 11. permissions (logic)
test("11. Permissions (logic): agents only reach their own leads; managers supervise", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345678" }, wiam);
  expectDeskError(() => Desk.leadForActor(state, lead.id, souad), 404);
  assert.equal(Desk.visibleLeads(state, souad).length, 0);
  assert.equal(Desk.visibleLeads(state, manager).length, 1);
  expectDeskError(() => Desk.assignLead(state, lead, "ag_s", wiam), 403);
  Desk.assignLead(state, lead, "ag_s", manager);
  assert.equal(lead.agentId, "ag_s");
  assert.ok(state.deskNotices.some((notice) => notice.to === "ag_s" && notice.type === "assigned"));
  expectDeskError(() => Desk.updateConfig(state, { enabled: false }, wiam), 403);
  expectDeskError(() => Desk.updateConfig(state, { enabled: false }, manager), 403);
  // Feature flag + rollout list.
  state.settings.desk = Desk.normalizeConfig({ enabled: true, agents: ["ag_w"] });
  assert.equal(Desk.deskEnabledFor(state, { role: "sales", agentId: "ag_w" }), true);
  assert.equal(Desk.deskEnabledFor(state, { role: "sales", agentId: "ag_s" }), false);
  state.settings.desk = Desk.normalizeConfig({ enabled: false });
  assert.equal(Desk.deskEnabledFor(state, { role: "sales", agentId: "ag_w" }), false);
  assert.equal(Desk.deskEnabledFor(state, { role: "admin" }), true);
});

// ---------------------------------------------------------------- 13. concurrency (logic)
test("13. Concurrent editing (logic): a stale revision is refused, nothing overwritten", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345678", name: "Sara" }, wiam);
  const seen = lead.rev;
  Desk.editProspect(state, lead, { name: "Sara A.", rev: seen }, manager);
  const error = expectDeskError(() => Desk.editProspect(state, lead, { name: "Sarah", rev: seen }, wiam), 409);
  assert.equal(error.extra.conflict, true);
  assert.equal(lead.name, "Sara A.");
  assert.match(error.message, /Responsable/);
});

// ---------------------------------------------------------------- fit rules
test("Autre ville uses the programme's own rule (not a blanket Tanger-only rule)", () => {
  const state = makeState();
  state.settings.desk = Desk.normalizeConfig({ enabled: true, rules: { prg_c: { cities: ["Tanger", "Tétouan"] }, prg_rh: { online: true } } });
  const local = Desk.createProspect(state, { phone: "0612000030", formation: "Comptabilité pratique" }, wiam).lead;
  Desk.applyAction(state, local, { action: "other_city", city: "Casablanca" }, wiam);
  assert.equal(local.status, "other_city");
  assert.equal(local.qualification.code, "hors_zone");
  const online = Desk.createProspect(state, { phone: "0612000031", formation: "Executive RH" }, wiam).lead;
  const result = Desk.applyAction(state, online, { action: "other_city", city: "Casablanca" }, wiam);
  assert.equal(online.status, "new", "eligible elsewhere: stays active");
  assert.match(result.info, /reste actif/);
  assert.equal(online.city, "Casablanca");
});

test("Pas intéressé: optional reason, do-not-contact flag, open work cancelled", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345678" }, wiam);
  Desk.applyAction(state, lead, { action: "callback", preset: "tomorrow" }, wiam);
  Desk.applyAction(state, lead, { action: "not_interested", reason: "Prix", doNotContact: true }, wiam);
  assert.equal(lead.status, "not_interested");
  assert.equal(lead.lostReason, "Prix");
  assert.equal(lead.doNotContact, true);
  assert.equal(state.deskTasks.filter((task) => task.status === "open").length, 0);
  assert.equal(Desk.buildQueue(state, wiam).length, 0, "never proposed again");
});

test("Ville: Tanger or Autre ville. Autre ville is out of zone and classified at once; a corrected city reopens", () => {
  assert.deepEqual(Desk.normalizeConfig({}).cities, ["Tanger", "Autre ville"]);
  const firstList = ["Tanger", "Tétouan", "M'diq", "Fnideq", "Martil", "Larache", "Asilah", "Ksar El Kébir", "Chefchaouen", "Al Hoceïma", "Rabat", "Casablanca", "Autre"];
  assert.deepEqual(Desk.normalizeConfig({ cities: firstList }).cities, ["Tanger", "Autre ville"], "the list of the first version becomes the zone");
  assert.deepEqual(Desk.normalizeConfig({ cities: ["Tanger", "Tétouan", "Autre"] }).cities, ["Tanger", "Tétouan", "Autre ville"], "a list chosen by the admin is kept");
  const state = makeState();
  // Added with "Autre ville": never enters the agent's work.
  const far = Desk.createProspect(state, { phone: "0612000050", city: "Autre ville" }, wiam);
  assert.equal(far.lead.status, "other_city");
  assert.equal(far.lead.qualification.code, "hors_zone");
  assert.match(far.info, /hors zone/i);
  assert.equal(Desk.buildQueue(state, wiam).length, 0);
  // Tanger, however it is written, is the zone.
  ["Tanger", "TANGER ", "tangier", "طنجة"].forEach((city, index) => {
    assert.equal(Desk.createProspect(state, { phone: `06120000${60 + index}`, city }, wiam).lead.status, "new", city);
  });
  // No city yet: still to ask, not refused.
  const unknown = Desk.createProspect(state, { phone: "0612000051" }, wiam).lead;
  assert.equal(unknown.status, "new");
  assert.equal(Desk.fitFor(state, unknown).result, "a_verifier");
  // The city cell of the table: "Autre ville" closes, back to Tanger reopens as it was.
  Desk.applyAction(state, unknown, { action: "bv" }, wiam);
  const attempts = unknown.callAttempts;
  const closed = Desk.editProspect(state, unknown, { city: "Autre ville", rev: unknown.rev }, wiam);
  assert.equal(unknown.status, "other_city");
  assert.match(closed.info, /hors zone/i);
  const view = Desk.deskPayload(state, wiam).leads.find((lead) => lead.id === unknown.id);
  assert.equal(view.lost, true, "hidden by the focus mode");
  assert.ok(view.flags.includes("hors_zone"));
  const back = Desk.editProspect(state, unknown, { city: "Tanger", rev: unknown.rev }, wiam);
  assert.equal(unknown.status, "no_answer", "back to the status it had");
  assert.equal(unknown.qualification, null);
  assert.equal(unknown.callAttempts, attempts, "a reopening is not a call");
  assert.match(back.info, /de nouveau actif/);
  assert.equal(unknown.history.filter((item) => item.type === "reopened").length, 1);
  // A prospect with an RDV keeps it: the city alone never cancels an RDV.
  const booked = Desk.createProspect(state, { phone: "0612000052", city: "Tanger" }, wiam).lead;
  Desk.applyAction(state, booked, { action: "rdv", at: `${tomorrow()}T15:00` }, wiam);
  Desk.editProspect(state, booked, { city: "Autre ville", rev: booked.rev }, wiam);
  assert.equal(booked.status, "booked");
  assert.equal(state.deskAppointments.filter((appt) => appt.leadId === booked.id && appt.status === "fixe").length, 1);
  // The "Autre ville" button needs no typing; a known outside city is kept as written.
  const typed = Desk.createProspect(state, { phone: "0612000053", city: "Tanger" }, wiam).lead;
  Desk.applyAction(state, typed, { action: "other_city" }, wiam);
  assert.equal(typed.city, "Autre ville");
  assert.equal(typed.status, "other_city");
  // A paper sheet keeps the status written on it.
  Desk.importPaperRows(state, "0611111199\tSara\tBac\tComptabilité pratique\tRabat\tBV", wiam);
  const paper = state.crmLeads.find((lead) => lead.phone === "212611111199");
  assert.equal(paper.status, "no_answer");
  assert.equal(paper.city, "Rabat");
});

test("Clic par erreur: closed as not qualified with its own reason, no call invented", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612000054", city: "Tanger" }, wiam);
  Desk.applyAction(state, lead, { action: "callback", preset: "tomorrow", talked: false }, wiam);
  const result = Desk.applyAction(state, lead, { action: "ad_mistake", note: "voulait fermer la pub" }, wiam);
  assert.equal(result.lead.status, "not_qualified");
  assert.equal(lead.qualification.code, "clic_erreur");
  assert.equal(lead.lostReason, "Clic par erreur");
  assert.equal(lead.callAttempts, 0, "no call was declared");
  assert.equal(state.deskTasks.filter((task) => task.status === "open").length, 0);
  assert.ok(lead.history.some((item) => item.type === "note" && item.note === "voulait fermer la pub"));
  const view = Desk.deskPayload(state, wiam).leads[0];
  assert.ok(view.flags.includes("non_qualifies"));
  assert.equal(view.lost, true);
  assert.ok(Desk.deskPayload(state, wiam).vocab.filters.some(([key]) => key === "non_qualifies"));
  assert.equal(Desk.deskPayload(state, wiam).vocab.qualifications.clic_erreur, "Clic par erreur");
  assert.equal(Desk.teamDashboard(state).lost["Non qualifié : Clic par erreur"], 1);
  const marketing = Desk.marketingReport(state).groups.find((group) => group.key === "desk");
  assert.equal(marketing.fit.misclick, 1);
  assert.equal(marketing.fit.unfit, 1, "counted once, inside the unfit prospects");
});

test("Pas le niveau: not qualified with its own reason", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612000056", city: "Tanger" }, wiam);
  Desk.applyAction(state, lead, { action: "not_qualified", qualification: "niveau", reason: "niveau collège" }, wiam);
  assert.equal(lead.status, "not_qualified");
  assert.equal(lead.qualification.code, "niveau");
  assert.equal(lead.lostReason, "Niveau insuffisant");
  assert.equal(Desk.deskPayload(state, wiam).leads[0].lost, true);
  assert.equal(Desk.teamDashboard(state).lost["Non qualifié : Niveau insuffisant"], 1);
});

test("Au centre: the visit and the registration are the last steps, set apart from the call results", () => {
  const state = makeState();
  // With an RDV: the RDV itself becomes "visite effectuée".
  const withRdv = Desk.createProspect(state, { phone: "0612000057", city: "Tanger" }, wiam).lead;
  Desk.applyAction(state, withRdv, { action: "rdv", at: `${tomorrow()}T15:00` }, wiam);
  // (On the day of the RDV. Before that day the agent says why: test/rdv-ads.test.js.)
  const came = Desk.applyAction(state, withRdv, { action: "visited", note: "veut réfléchir" }, wiam, Date.parse(Desk.casaToUtc(`${tomorrow()}T15:00`)));
  assert.equal(withRdv.status, "visited");
  assert.match(came.info, /pas encore inscrit/);
  assert.equal(state.deskAppointments.find((appt) => appt.leadId === withRdv.id).status, "visite");
  assert.equal(withRdv.history.filter((item) => item.type === "rdv_attended").length, 1);
  assert.equal(withRdv.history.filter((item) => item.type === "note").length, 0, "the note is on the visit, not written twice");
  const view = Desk.deskPayload(state, wiam).leads.find((lead) => lead.id === withRdv.id);
  assert.ok(view.flags.includes("visites"), "listed under « Venus, pas inscrits »");
  assert.equal(view.lost, false, "came without registering: still a prospect to follow");
  assert.equal(Desk.deskPayload(state, wiam).vocab.filters.find(([key]) => key === "visites")[1], "Venus, pas inscrits");
  // Twice is once.
  assert.match(Desk.applyAction(state, withRdv, { action: "visited" }, wiam).info, /déjà notée/);
  assert.equal(withRdv.history.filter((item) => item.type === "rdv_attended").length, 1);
  // Without an RDV (came by himself): the visit is noted as it is, no RDV invented.
  const walkIn = Desk.createProspect(state, { phone: "0612000058", city: "Tanger" }, wiam).lead;
  Desk.applyAction(state, walkIn, { action: "visited" }, wiam);
  assert.equal(walkIn.status, "visited");
  assert.equal(state.deskAppointments.filter((appt) => appt.leadId === walkIn.id).length, 0);
  assert.equal(walkIn.history.filter((item) => item.type === "visit").length, 1);
  // Registered afterwards: still a request until the manager links the student.
  Desk.applyAction(state, walkIn, { action: "registered" }, wiam);
  assert.equal(walkIn.status, "visited");
  assert.equal(walkIn.registration.status, "pending");
  // A prospect classified "not interested" who comes anyway is a prospect again.
  const lost = Desk.createProspect(state, { phone: "0612000059", city: "Tanger" }, wiam).lead;
  Desk.applyAction(state, lost, { action: "not_interested", reason: "Prix" }, wiam);
  Desk.applyAction(state, lost, { action: "visited" }, wiam);
  assert.equal(lost.status, "visited");
  assert.equal(lost.qualification, null);
  assert.equal(lost.lostReason, "");
});

test("Rouvrir: a prospect closed by mistake returns to work; only closed prospects", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612000055", city: "Tanger" }, wiam);
  expectDeskError(() => Desk.applyAction(state, lead, { action: "reopen" }, wiam), 400);
  Desk.applyAction(state, lead, { action: "interested" }, wiam);
  Desk.applyAction(state, lead, { action: "rdv", at: `${tomorrow()}T16:00` }, wiam);
  Desk.applyAction(state, lead, { action: "wrong_number", rdvReason: "Ce n'est pas son numéro" }, wiam);
  assert.equal(lead.status, "wrong_number");
  const attempts = lead.callAttempts;
  const result = Desk.applyAction(state, lead, { action: "reopen" }, wiam);
  assert.equal(lead.status, "contacted", "the RDV was cancelled by the closing: not shown as booked");
  assert.equal(lead.qualification, null);
  assert.equal(lead.lostReason, "");
  assert.equal(lead.callAttempts, attempts);
  assert.match(result.info, /rouvert/i);
  assert.equal(Desk.deskPayload(state, wiam).leads[0].lost, false);
  expectDeskError(() => Desk.applyAction(state, lead, { action: "reopen" }, wiam), 400);
});

test("Intro WhatsApp: the prospect waits for the answer instead of being contacted twice", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612000070", city: "Tanger" }, wiam);
  const other = Desk.createProspect(state, { phone: "0612000071", city: "Tanger" }, wiam).lead;
  const result = Desk.applyAction(state, lead, { action: "wa_intro" }, wiam);
  assert.equal(result.lead.status, "no_answer", "an intro is not a conversation");
  assert.equal(lead.outcome.code, "wa_intro");
  assert.equal(lead.callAttempts, 1, "one contact attempt, counted once");
  assert.equal(lead.lastContactAt || "", "", "nobody was reached");
  assert.match(result.info, /Intro WhatsApp/);
  const sentAt = Date.parse(lead.outcome.at);
  const viewAt = (ms) => Desk.deskPayload(state, wiam, ms).leads.find((item) => item.id === lead.id);

  // While the answer is awaited: out of "À contacter" and of PROSPECT SUIVANT, in its own list.
  const soon = viewAt(sentAt + 3 * HOUR);
  assert.ok(soon.flags.includes("intro"));
  assert.ok(!soon.flags.includes("a_contacter"), "not to be contacted again while the answer is awaited");
  assert.ok(!soon.flags.includes("nouveaux"));
  assert.ok(!soon.flags.includes("sans_reponse"), "not a missed call");
  assert.deepEqual(soon.intro, { at: lead.outcome.at, repliedAt: "", waiting: true });
  assert.equal(soon.nextAction.type, "attendre");
  assert.equal(soon.lost, false);
  assert.deepEqual(Desk.buildQueue(state, wiam, sentAt + 3 * HOUR).map((item) => item.leadId), [other.id], "longer than the usual 2 h gap between two calls");
  assert.ok(Desk.deskPayload(state, wiam).vocab.filters.some(([key]) => key === "intro"));

  // Counted as a person contacted, never as a person reached.
  const day = Desk.agentDashboard(state, wiam).today;
  assert.equal(day.contacted, 1);
  assert.equal(day.reached, 0);

  // A day without an answer: back in the work list, with the reason.
  const stale = viewAt(sentAt + 25 * HOUR);
  assert.ok(stale.flags.includes("a_contacter"));
  assert.ok(stale.flags.includes("intro"), "still marked: the intro was sent");
  assert.equal(stale.intro.waiting, false);
  assert.notEqual(stale.nextAction.type, "attendre");
  const late = Desk.buildQueue(state, wiam, sentAt + 25 * HOUR).find((item) => item.leadId === lead.id);
  assert.equal(late.group, 5);
  assert.match(late.reason, /Intro WhatsApp sans réponse/);

  // The answer, two hours after the intro: recorded although the last contact is recent.
  const replyAt = sentAt + 2 * HOUR;
  const reply = Desk.recordRecontact(state, lead, { at: new Date(replyAt).toISOString(), message: "Oui, appelez-moi", capture: "listener" }, wiam, replyAt);
  assert.equal(reply.recorded, true);
  assert.equal(reply.task.note, "A répondu à l'intro WhatsApp : appeler");
  assert.equal(lead.introReplyAt, new Date(replyAt).toISOString());
  assert.ok(lead.history.some((item) => item.type === "recontact" && item.reply === "intro" && item.source === "listener"));
  const answered = viewAt(replyAt + HOUR);
  assert.ok(!answered.flags.includes("intro"), "leaves the waiting list");
  assert.ok(answered.flags.includes("a_contacter"));
  assert.ok(answered.flags.includes("a_rappeler"));
  assert.equal(answered.intro.repliedAt, lead.introReplyAt);
  assert.equal(answered.intro.waiting, false);
  assert.equal(Desk.recordRecontact(state, lead, { at: new Date(replyAt + HOUR).toISOString(), message: "Allo ?" }, wiam, replyAt + HOUR).recorded, false, "the next message belongs to the same conversation");

  // A real call replaces the intro; the intro is refused once a prospect has been reached.
  Desk.applyAction(state, lead, { action: "no_answer" }, wiam);
  assert.equal(viewAt(Date.now()).intro, null);
  assert.ok(viewAt(Date.now()).flags.includes("sans_reponse"));
  Desk.applyAction(state, lead, { action: "wa_intro" }, wiam);
  assert.equal(lead.introReplyAt, "", "a new intro waits for a new answer");
  assert.equal(viewAt(Date.now()).intro.waiting, true);
  Desk.applyAction(state, other, { action: "interested" }, wiam);
  const attemptsBefore = other.callAttempts;
  expectDeskError(() => Desk.applyAction(state, other, { action: "wa_intro" }, wiam), 400);
  assert.equal(other.status, "contacted", "a prospect already reached stays where she is");
  assert.equal(other.callAttempts, attemptsBefore, "nothing recorded");
  assert.equal(other.outcome.code, "answered");

  // A message received before the intro is not its answer.
  const third = Desk.createProspect(state, { phone: "0612000072", city: "Tanger" }, wiam).lead;
  Desk.applyAction(state, third, { action: "wa_intro" }, wiam);
  const before = Date.parse(third.outcome.at) - HOUR;
  assert.equal(Desk.recordRecontact(state, third, { at: new Date(before).toISOString(), message: "Salam" }, wiam).recorded, false);
  assert.equal(third.introReplyAt, "");
});

test("Old WhatsApp lists: imported apart, never mixed with the prospects being worked, undoable", () => {
  const state = makeState();
  const current = Desk.createProspect(state, { phone: "0612000080", name: "Sara", city: "Tanger" }, wiam).lead;
  const fresh = Desk.createProspect(state, { phone: "0612000081", city: "Tanger" }, wiam).lead;
  const rows = [
    { phone: "0612000082", name: "Karima", lastAt: new Date(Date.now() - 40 * 24 * HOUR).toISOString() },
    { phone: "+212 6 12 00 00 83", name: "Hamza" },
    { phone: "0612000082", name: "Karima (double)" },
    { phone: "0612000080", name: "Sara" },
    { phone: "12", name: "Illisible" },
  ];
  const dry = Desk.importWhatsAppList(state, { kind: "old_client", label: "Paid", rows }, wiam, { dryRun: true });
  assert.deepEqual([dry.created, dry.tagged, dry.already, dry.skipped.length], [2, 1, 0, 1]);
  assert.equal(Desk.deskLeads(state).length, 2, "the check creates nothing");
  assert.equal(state.deskImports.length, 0);

  const report = Desk.importWhatsAppList(state, { kind: "old_client", label: "Paid", rows }, wiam);
  assert.deepEqual([report.created, report.tagged, report.skipped.length], [2, 1, 1]);
  assert.equal(Desk.deskLeads(state).length, 4, "a known number is never duplicated");
  const karima = Desk.deskLeads(state).find((lead) => lead.name === "Karima");
  assert.equal(karima.archived, true);
  assert.equal(karima.imported.kind, "old_client");
  assert.equal(karima.status, "contacted", "not a new lead");
  assert.equal(karima.registration, null, "paid is declared, never a payment or a registration");
  assert.equal((state.deskAppointments || []).length, 0, "an old RDV or client creates no appointment");
  assert.equal(current.status, "new", "the known prospect keeps its status");
  assert.equal(current.importTags[0].label, "Paid");

  // Lists: the old contacts only in their own list, never in the work lists.
  const view = (lead) => Desk.deskPayload(state, wiam).leads.find((item) => item.id === lead.id);
  assert.deepEqual(view(karima).flags, ["tous", "anciens_clients"]);
  assert.equal(view(karima).archived, true);
  assert.equal(view(karima).nextAction.type, "ancien");
  assert.ok(view(current).flags.includes("nouveaux") && view(current).flags.includes("anciens_clients"), "a current prospect also found in the list stays a current prospect");
  const queue = Desk.buildQueue(state, wiam).map((item) => item.leadId);
  assert.deepEqual(queue.sort(), [current.id, fresh.id].sort(), "PROSPECT SUIVANT never proposes an old contact");
  const later = Desk.buildQueue(state, wiam, Date.now() + 5 * 24 * HOUR).map((item) => item.leadId);
  assert.deepEqual(later.sort(), [current.id, fresh.id].sort(), "days later, still never proposed as a follow-up");
  const day = Desk.agentDashboard(state, wiam).today;
  assert.equal(day.assigned, 2, "imported people are not new leads of the day");
  assert.equal(day.awaitingFirstContact, 2);
  assert.equal(Desk.marketingReport(state).groups.reduce((sum, group) => sum + (group.leads || 0), 0) <= 2, true, "not ad leads");
  assert.ok(Desk.deskPayload(state, wiam).vocab.filters.some(([key]) => key === "anciens_clients"));

  // The same list again: nothing doubled.
  const again = Desk.importWhatsAppList(state, { kind: "old_client", label: "Paid", rows }, wiam);
  assert.deepEqual([again.created, again.tagged, again.already], [0, 0, 3]);
  // The other list: a person can be both an old RDV and an old client.
  const rdv = Desk.importWhatsAppList(state, { kind: "old_rdv", label: "RDV", rows: [{ phone: "0612000082" }, { phone: "0612000084", name: "Nadia" }] }, wiam);
  assert.deepEqual([rdv.created, rdv.tagged], [1, 1]);
  assert.deepEqual(view(karima).flags, ["tous", "anciens_clients", "anciens_rdv"], "in both old lists, still out of the work lists");

  // A real action brings an old contact back to work; so does a message from her.
  const hamza = Desk.deskLeads(state).find((lead) => lead.name === "Hamza");
  Desk.applyAction(state, hamza, { action: "callback", preset: "tomorrow" }, wiam);
  assert.equal(hamza.archived, false);
  assert.ok(view(hamza).flags.includes("a_rappeler"));
  assert.ok(hamza.history.some((item) => item.type === "reactivated"));
  const nadia = Desk.deskLeads(state).find((lead) => lead.name === "Nadia");
  Desk.applyAction(state, nadia, { action: "note", note: "ancienne élève" }, wiam);
  assert.equal(nadia.archived, true, "a note alone keeps it in the old list");
  nadia.createdAt = new Date(Date.now() - 3 * 24 * HOUR).toISOString();
  nadia.history.forEach((item) => { item.at = nadia.createdAt; });
  assert.equal(Desk.recordRecontact(state, nadia, { message: "Salam, vous avez une formation en janvier ?", capture: "listener" }, wiam).recorded, true);
  assert.equal(nadia.archived, false, "she wrote again: back in the work list");

  // Undo the "Paid" import: untouched people go, worked ones stay, marks go.
  expectDeskError(() => Desk.undoImport(state, report.batchId, souad), 403);
  const undo = Desk.undoImport(state, report.batchId, wiam);
  assert.deepEqual(undo, { removed: 1, kept: 1, untagged: 1 });
  assert.ok(!Desk.deskLeads(state).some((lead) => lead.name === "Karima" && lead.imported?.batchId === report.batchId));
  assert.ok(Desk.deskLeads(state).some((lead) => lead.id === hamza.id), "worked on since: kept");
  assert.equal(current.importTags.length, 0);
  assert.ok(current.history.some((item) => item.type === "import_undone"));
  expectDeskError(() => Desk.undoImport(state, report.batchId, wiam), 400);
  assert.equal(Desk.importsFor(state, wiam).length, 2);
  assert.equal(Desk.importsFor(state, souad).length, 0);
  expectDeskError(() => Desk.importWhatsAppList(state, { kind: "autre", rows }, wiam), 400);
  expectDeskError(() => Desk.importWhatsAppList(state, { kind: "old_rdv", rows: [] }, wiam), 400);
});

test("Goals: admin changes are logged; agent progress counts people, not attempts", () => {
  const state = makeState();
  Desk.updateConfig(state, { goals: { team: { dailyContacts: 20, weeklyRdv: 5, monthlyRegistrations: 2 }, agents: {} } }, admin);
  Desk.updateConfig(state, { goals: { team: { dailyContacts: 25, weeklyRdv: 5, monthlyRegistrations: 2 }, agents: {} } }, admin);
  const log = state.settings.desk.goalLog;
  assert.equal(log.filter((item) => item.field === "dailyContacts").length, 2);
  assert.deepEqual([log.at(-1).from, log.at(-1).to], [20, 25]);
  const { lead } = Desk.createProspect(state, { phone: "0612345678" }, wiam);
  Desk.applyAction(state, lead, { action: "bv" }, wiam);
  Desk.applyAction(state, lead, { action: "no_answer" }, wiam);
  Desk.applyAction(state, lead, { action: "interested" }, wiam);
  const dash = Desk.agentDashboard(state, wiam);
  assert.equal(dash.progress.dailyContacts.value, 1, "three attempts, one person");
  assert.equal(dash.progress.dailyContacts.target, 25);
  assert.equal(dash.today.reached, 1);
});

test("Paper backfill: rows imported with dedupe, paper statuses mapped honestly", () => {
  const state = makeState();
  Desk.createProspect(state, { phone: "0612345678" }, souad);
  const text = "N°\tTéléphone\tNom\tNiveau\tFormation\tVille\tStatut\n1\t0611111111\tSara\tBac\tComptabilité pratique\tTanger\tBV\n2\t0612345678\tAmine\tBac+2\tExecutive RH\tTanger\tRDV\n3\t0622222222\tYoussef\tBac\tComptabilité pratique\tTanger\tRDV vendredi\n4\t0611111111\tSara\t\t\t\tdoublon";
  const dry = Desk.importPaperRows(state, text, wiam, { dryRun: true });
  assert.equal(dry.created, 2);
  assert.equal(state.crmLeads.length, 1, "dry run writes nothing");
  const report = Desk.importPaperRows(state, text, wiam);
  assert.equal(report.created, 2);
  assert.equal(report.duplicates.length, 2);
  const youssef = state.crmLeads.find((lead) => lead.phone === "212622222222");
  assert.equal(state.deskAppointments.length, 0, "no RDV invented without a date");
  assert.equal(state.deskTasks.find((task) => task.leadId === youssef.id).dueAt, "", "à fixer: unscheduled");
  const sara = state.crmLeads.find((lead) => lead.phone === "212611111111");
  assert.equal(sara.outcome.code, "voicemail");
});

test("Team dashboard: fair rates next to volumes, lost reasons, aging", () => {
  const state = makeState();
  const a = Desk.createProspect(state, { phone: "0612000040" }, wiam).lead;
  Desk.applyAction(state, a, { action: "interested" }, wiam);
  Desk.applyAction(state, a, { action: "rdv", at: `${tomorrow()}T15:00` }, wiam);
  const b = Desk.createProspect(state, { phone: "0612000041" }, souad).lead;
  Desk.applyAction(state, b, { action: "not_interested", reason: "Horaires" }, souad);
  const team = Desk.teamDashboard(state, {});
  const w = team.rows.find((row) => row.agentId === "ag_w");
  assert.equal(w.rdvBooked, 1);
  assert.equal(w.reached, 1);
  assert.equal(w.rdvRate, 1);
  assert.equal(team.lost["Pas intéressé : Horaires"], 1);
  assert.equal(Object.values(team.aging).reduce((s, n) => s + n, 0), 1, "only open leads aged");
});

// ---------------------------------------------------------------- HTTP end to end
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}
function waitForServer(child) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Server start timed out")), 8000);
    child.stdout.on("data", (chunk) => { if (String(chunk).includes("CMCG CRM running")) { clearTimeout(timeout); resolve(); } });
    child.once("exit", (code) => { clearTimeout(timeout); reject(new Error(`Server exited early with code ${code}`)); });
  });
}
const SOUAD_TOKEN = "a1".repeat(16);
async function startServer(dataFile) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: {
      ...process.env, PORT: String(port), CRM_DATA_FILE: dataFile,
      CRM_USER: "admin", CRM_PASSWORD: "admin-secret",
      CRM_SALES_USER: "wiam-login", CRM_SALES_PASSWORD: "wiam-secret", CRM_SALES_AGENT: "Wiam",
      CRM_MANAGER_USER: "chef", CRM_MANAGER_PASSWORD: "chef-secret",
      DB_HOST: "", DB_USER: "", DB_PASSWORD: "", DB_NAME: "", SALES_DESK_DISABLED: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForServer(child);
  return { child, base: `http://127.0.0.1:${port}` };
}
const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
const AUTH = { admin: { Authorization: basic("admin", "admin-secret") }, wiam: { Authorization: basic("wiam-login", "wiam-secret") }, manager: { Authorization: basic("chef", "chef-secret") }, souad: { Cookie: `cmcg_agent=${SOUAD_TOKEN}` } };
async function call(base, route, { who = "wiam", method = "GET", body, csrf = true, origin } = {}) {
  const headers = { "Content-Type": "application/json", ...AUTH[who] };
  if (csrf) headers["X-CMCG-Desk"] = "1";
  if (origin) headers.Origin = origin;
  const response = await fetch(`${base}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: response.status, data };
}

test("HTTP: permissions, CSRF, concurrency, persistence across a restart, regression of /api/state", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-desk-http-"));
  const dataFile = path.join(dir, "crm.json");
  fs.writeFileSync(dataFile, JSON.stringify({
    agents: [{ id: "ag_w", name: "Wiam", active: true }, { id: "ag_s", name: "Souad", active: true, accessToken: SOUAD_TOKEN }],
    programs: [{ id: "prg_c", name: "Comptabilité pratique" }],
    settings: { desk: { enabled: true } },
  }));
  let app = await startServer(dataFile);
  t.after(() => { app.child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { base } = app;

  // 1 + 2 over HTTP: create, then the other agent hits the duplicate.
  const created = await call(base, "/api/desk/leads", { method: "POST", body: { phone: "0612345678", name: "Sara", formation: "Comptabilité pratique", city: "Tanger", level: "Bac" } });
  assert.equal(created.status, 201, created.data.error);
  const leadId = created.data.lead.id;
  const dupe = await call(base, "/api/desk/leads", { who: "souad", method: "POST", body: { phone: "+212612345678" } });
  assert.equal(dupe.status, 409);
  assert.equal(dupe.data.duplicates[0].ownerName, "Wiam");

  // 11. Another agent's lead and admin analytics are refused by the backend.
  assert.equal((await call(base, `/api/desk/leads/${leadId}`, { who: "souad" })).status, 404);
  assert.equal((await call(base, `/api/desk/leads/${leadId}`, { who: "souad", method: "PATCH", body: { name: "x" } })).status, 404);
  assert.equal((await call(base, "/api/desk/marketing", { who: "wiam" })).status, 403);
  assert.equal((await call(base, "/api/desk/team", { who: "wiam" })).status, 403);
  assert.equal((await call(base, "/api/desk/config", { who: "wiam", method: "POST", body: { enabled: false } })).status, 403);
  assert.equal((await call(base, "/api/desk/marketing", { who: "manager" })).status, 403, "marketing is admin only");
  assert.equal((await call(base, "/api/desk/team", { who: "manager" })).status, 200);
  assert.equal((await call(base, "/api/integrations/status", { who: "manager" })).status, 403, "manager never reaches integrations");
  assert.equal((await call(base, "/api/students", { who: "manager", method: "POST", body: {} })).status, 403);
  const souadData = await call(base, "/api/desk/data", { who: "souad" });
  assert.equal(souadData.data.leads.length, 0, "Souad's list has no lead of Wiam");
  const managerState = await call(base, "/api/state", { who: "manager" });
  assert.equal(managerState.status, 200);
  assert.equal(managerState.data.currentUser.role, "manager");
  assert.equal(managerState.data.state.campaigns.length, 0, "no advertising data for the manager");
  assert.ok(managerState.data.state.agents.every((agent) => !agent.accessToken), "agent links never exposed");

  // CSRF: no custom header, or a foreign Origin, is refused.
  assert.equal((await call(base, "/api/desk/leads", { method: "POST", csrf: false, body: { phone: "0611110000" } })).status, 403);
  assert.equal((await call(base, "/api/desk/leads", { method: "POST", origin: "https://evil.example", body: { phone: "0611110000" } })).status, 403);

  // 13. Concurrent editing over HTTP.
  const rev = created.data.lead.rev;
  const first = await call(base, `/api/desk/leads/${leadId}`, { who: "manager", method: "PATCH", body: { name: "Sara Alami", rev } });
  assert.equal(first.status, 200, first.data.error);
  const second = await call(base, `/api/desk/leads/${leadId}`, { who: "wiam", method: "PATCH", body: { name: "Sarah", rev } });
  assert.equal(second.status, 409);
  assert.equal(second.data.conflict, true);

  // 3 + 12. Callback saved, server restarted (browser closed): still there.
  const at = `${Desk.addDays(Desk.casaDay(Date.now()), 1)}T15:30`;
  const cb = await call(base, `/api/desk/leads/${leadId}/action`, { method: "POST", body: { action: "callback", preset: "custom", at, rev: first.data.lead.rev } });
  assert.equal(cb.status, 200, cb.data.error);
  app.child.kill();
  await new Promise((resolve) => setTimeout(resolve, 300));
  app = await startServer(dataFile);
  const after = await call(app.base, "/api/desk/data", { who: "wiam" });
  const task = after.data.tasks.find((item) => item.leadId === leadId && item.status === "open");
  assert.ok(task, "reminder persisted in the database");
  assert.equal(task.dueAt, Desk.casaToUtc(at));
  const managerView = await call(app.base, "/api/desk/data", { who: "manager" });
  assert.ok(managerView.data.tasks.some((item) => item.id === task.id), "visible to the supervisor");

  // Feature flag off: agents are refused, the old Leads API still works for them.
  const off = await call(app.base, "/api/desk/config", { who: "admin", method: "POST", body: { enabled: false } });
  assert.equal(off.status, 200, off.data.error);
  assert.equal((await call(app.base, "/api/desk/data", { who: "wiam" })).status, 403);
  const state = await call(app.base, "/api/state", { who: "wiam" });
  assert.equal(state.status, 200);
  assert.equal(state.data.deskAccess, false);
  assert.equal((await call(app.base, "/api/desk/data", { who: "admin" })).status, 200, "admin can still prepare the rollout");
});

// ---------------------------------------------------------------- levels of studies
test("Levels: from the 2nd year of collège up; « Sans niveau » never qualifies and closes a prospect still being worked", () => {
  const state = makeState();
  const cfg = Desk.normalizeConfig({});
  assert.deepEqual(cfg.levels.slice(0, 4), ["Sans niveau", "2ème année collège", "3ème année collège", "Tronc commun"]);
  assert.deepEqual(Desk.normalizeConfig({ levels: ["Sans bac", "Niveau bac", "Bac", "Bac+2", "Licence / Bac+3", "Master / Bac+5", "Professionnel en poste"] }).levels, cfg.levels, "the first version's list becomes the new one");
  assert.deepEqual(Desk.normalizeConfig({ levels: ["Bac", "Bac+2"] }).levels, ["Bac", "Bac+2"], "a list set by the centre is kept");
  const created = Desk.createProspect(state, { phone: "0612000090", name: "Sara", level: "Sans niveau" }, wiam);
  const lead = created.lead;
  assert.equal(lead.status, "not_qualified");
  assert.deepEqual([lead.qualification.code, lead.qualification.reason], ["niveau", "Sans niveau"]);
  assert.match(created.info, /non qualifié/);
  assert.equal(Desk.fitFor(state, lead).result, "non_eligible");
  // Corrected level: active again.
  const edited = Desk.editProspect(state, lead, { level: "3ème année collège", rev: lead.rev }, wiam);
  assert.match(edited.info, /de nouveau actif/);
  assert.equal(lead.status, "new");
  assert.equal(Desk.fitFor(state, lead).level, "ok");
  // Written on a prospect being worked: closed at once (any spelling).
  Desk.editProspect(state, lead, { level: "sans niveau", rev: lead.rev }, wiam);
  assert.equal(lead.status, "not_qualified");
  // "Pas le niveau" chosen by the agent is her decision: another level does not reopen it.
  const other = Desk.createProspect(state, { phone: "0612000091", name: "Amine", level: "Bac" }, wiam).lead;
  Desk.applyAction(state, other, { action: "not_qualified", qualification: "niveau" }, wiam);
  Desk.editProspect(state, other, { level: "Bac+2", rev: other.rev }, wiam);
  assert.equal(other.status, "not_qualified");
  // A prospect with an RDV is never closed by its level (the fit says it).
  const booked = Desk.createProspect(state, { phone: "0612000092", name: "Hiba" }, wiam).lead;
  Desk.applyAction(state, booked, { action: "rdv", at: `${tomorrow()}T15:00` }, wiam);
  Desk.editProspect(state, booked, { level: "Sans niveau", rev: booked.rev }, wiam);
  assert.equal(booked.status, "booked");
  assert.equal(Desk.fitFor(state, booked).result, "non_eligible");
  // A paper sheet keeps its own status.
  const paper = Desk.createProspect(state, { phone: "0612000097", level: "Sans niveau", skipZone: true }, wiam).lead;
  assert.equal(paper.status, "new");
});

test("PROSPECT SUIVANT: the messages of today come before older new prospects", () => {
  const state = makeState();
  const old = Desk.createProspect(state, { phone: "0612000093" }, wiam).lead;
  old.createdAt = new Date(Date.now() - 50 * HOUR).toISOString();
  const older = Desk.createProspect(state, { phone: "0612000098" }, wiam).lead;
  older.createdAt = new Date(Date.now() - 80 * HOUR).toISOString();
  const fresh = Desk.createProspect(state, { phone: "0612000094" }, wiam).lead;
  const queue = Desk.buildQueue(state, wiam);
  assert.deepEqual(queue.filter((item) => item.group === 4).map((item) => item.leadId), [fresh.id, older.id, old.id], "today first, then the oldest");
  assert.match(queue.find((item) => item.leadId === fresh.id).reason, /aujourd'hui/);
  assert.match(queue.find((item) => item.leadId === older.id).reason, /le plus ancien/);
});

test("Ad code read later (Ref): set only on a prospect without one, never replaced", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612000095" }, wiam);
  assert.equal(Desk.setAdCode(state, lead, "b3", wiam, { capture: "listener" }), true);
  assert.equal(lead.adCode, "B3");
  assert.deepEqual(lead.attribution, { provenance: "code_in_message", channel: lead.channel, adCode: "B3" });
  const event = lead.history.at(-1);
  assert.deepEqual([event.type, event.adCode, event.capture, event.source], ["ad_code", "B3", "listener", "listener"]);
  assert.equal(Desk.setAdCode(state, lead, "A7", wiam, { capture: "chat" }), false);
  assert.equal(lead.adCode, "B3", "a code is never replaced");
  assert.equal(Desk.setAdCode(state, Desk.createProspect(state, { phone: "0612000099" }, wiam).lead, "  ", wiam), false, "nothing to set");
  const long = Desk.createProspect(state, { phone: "0612000096", adCode: "cpt-2024x" }, wiam).lead;
  assert.equal(long.adCode, "CPT2024X", "letters and digits, up to 12");
});

test("Qualified, no date yet: « Localisation envoyée » and « Va réfléchir » stay in discussion, count as qualified, get a follow-up in 2 days; any other result ends the wait", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345699", name: "Hind", level: "Bac", city: "Tanger" }, wiam);
  const out = Desk.applyAction(state, lead, { action: "location_wait", rev: lead.rev }, wiam);
  assert.equal(lead.status, "contacted");
  assert.equal(lead.qualification.code, "qualifie");
  assert.equal(lead.waiting.code, "localisation");
  assert.equal(out.task.type, "follow_up");
  assert.equal(Desk.casaLocal(out.task.dueAt).slice(0, 10) >= Desk.addDays(Desk.casaDay(Date.now()), 2), true, "two days later or the next open day");
  const view = Desk.deskPayload(state, wiam).leads.find((item) => item.id === lead.id);
  assert.deepEqual([view.waiting.code, view.waiting.label], ["localisation", "Attend : localisation"]);
  assert.ok(Desk.prospectsCsv(state, [lead]).includes("Localisation envoyée : il dira quand il vient"));
  // « Va réfléchir » replaces the wait and its follow-up (one open follow-up only).
  Desk.applyAction(state, lead, { action: "thinking", rev: lead.rev }, wiam);
  assert.equal(lead.waiting.code, "reflexion");
  assert.equal(state.deskTasks.filter((task) => task.leadId === lead.id && task.status === "open").length, 1);
  // A note keeps the wait; « Pas intéressé » ends it.
  Desk.applyAction(state, lead, { action: "note", note: "Il revient vers nous", rev: lead.rev }, wiam);
  assert.equal(lead.waiting.code, "reflexion");
  Desk.applyAction(state, lead, { action: "not_interested", rev: lead.rev }, wiam);
  assert.equal(lead.waiting, undefined);
});

test("Two numbers: WhatsApp and normal calls each go to the number assigned to them, else to the first there is", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612000101", name: "Hind" }, wiam);
  assert.deepEqual([Desk.phoneFor(lead, "wa"), Desk.phoneFor(lead, "call")], ["212612000101", "212612000101"], "one number serves both");
  // A second number, nothing assigned yet: the first still serves both.
  Desk.editProspect(state, lead, { phone2: "07 00 11 22 33", rev: lead.rev }, wiam);
  assert.equal(lead.phone2, "212700112233");
  assert.deepEqual([Desk.phoneFor(lead, "wa"), Desk.phoneFor(lead, "call")], ["212612000101", "212612000101"]);
  // WhatsApp on the second, calls on the first.
  Desk.editProspect(state, lead, { phoneUse: { wa: 2, call: 1 }, rev: lead.rev }, wiam);
  assert.deepEqual(lead.phoneUse, { wa: 2, call: 1 });
  assert.deepEqual([Desk.phoneFor(lead, "wa"), Desk.phoneFor(lead, "call")], ["212700112233", "212612000101"]);
  const said = lead.history.filter((item) => item.type === "edited" && item.field === "phoneUse").at(-1);
  assert.match(said.to, /WhatsApp : n° 2 · Appel : n° 1/);
  const view = Desk.leadDetail(state, lead, wiam).lead;
  assert.deepEqual([view.waPhone, view.callPhone, view.phone2, view.phoneUse], ["212700112233", "212612000101", "212700112233", { wa: 2, call: 1 }]);
  assert.ok(view.phone2Display, "shown like the first");
  // Only one use said: the other takes the first number there is. Nonsense is dropped.
  Desk.editProspect(state, lead, { phoneUse: { call: 2, wa: 7, sms: 1 }, rev: lead.rev }, wiam);
  assert.deepEqual(lead.phoneUse, { call: 2 });
  assert.deepEqual([Desk.phoneFor(lead, "wa"), Desk.phoneFor(lead, "call")], ["212612000101", "212700112233"]);
  // She is found by either number, and neither can be given to someone else.
  assert.equal(Desk.findDuplicates(state, "212700112233", { actor: wiam }).filter((item) => item.kind === "lead")[0].id, lead.id);
  expectDeskError(() => Desk.createProspect(state, { phone: "0700112233" }, souad), 409);
  const other = Desk.createProspect(state, { phone: "0612000102" }, wiam).lead;
  expectDeskError(() => Desk.editProspect(state, other, { phone2: "0612000101", rev: other.rev }, wiam), 409);
  expectDeskError(() => Desk.editProspect(state, other, { phone2: "0612000102", rev: other.rev }, wiam), 400);
  expectDeskError(() => Desk.editProspect(state, other, { phone2: "12", rev: other.rev }, wiam), 400);
  expectDeskError(() => Desk.editProspect(state, lead, { phone: "0700112233", rev: lead.rev }, wiam), 400);
  // The second number goes away: everything is back on the first.
  Desk.editProspect(state, lead, { phone2: "", rev: lead.rev }, wiam);
  assert.equal(lead.phone2, "");
  assert.equal(lead.phoneUse, undefined);
  assert.deepEqual([Desk.phoneFor(lead, "wa"), Desk.phoneFor(lead, "call")], ["212612000101", "212612000101"]);
});

test("WhatsApp name without a number: a prospect under that name; her number later; the same person twice becomes one file", () => {
  const state = makeState();
  const named = Desk.createProspect(state, { waName: "Salma Ben", name: "Salma Ben", channel: "WhatsApp", firstMessage: "Bonjour", adCode: "a7", capture: "listener" }, wiam).lead;
  assert.deepEqual([named.phone, named.waName, named.status, named.adCode], ["", "Salma Ben", "new", "A7"]);
  assert.equal(named.history[0].noNumber, true);
  assert.deepEqual([Desk.phoneFor(named, "wa"), Desk.phoneFor(named, "call"), Desk.phoneLabel(named)], ["", "", "WhatsApp : Salma Ben"]);
  assert.ok(Desk.flagsFor(state, named).includes("nouveaux"), "a new prospect like any other");
  expectDeskError(() => Desk.createProspect(state, { waName: "salma  BEN" }, wiam), 409);
  expectDeskError(() => Desk.createProspect(state, { waName: "Salma Ben" }, souad), 409);
  expectDeskError(() => Desk.createProspect(state, { name: "Ni numéro ni nom WhatsApp" }, wiam), 400);
  expectDeskError(() => Desk.editProspect(state, named, { phone2: "0612000209", rev: named.rev }, wiam), 400);
  // She gives her number: typed where her name stood.
  const typed = Desk.editProspect(state, named, { phone: "06 12 00 02 02", rev: named.rev }, wiam);
  assert.equal(typed.joined, undefined);
  assert.deepEqual([named.phone, named.waName, Desk.phoneFor(named, "wa")], ["212612000202", "Salma Ben", "212612000202"]);

  // The same person twice: a name-only file whose number is the one of a prospect she already follows.
  const known = Desk.createProspect(state, { phone: "0612000303", name: "Aya" }, wiam).lead;
  known.createdAt = new Date(Date.now() - 5 * 24 * HOUR).toISOString();
  known.history.forEach((item) => { item.at = known.createdAt; });
  const again = Desk.createProspect(state, { waName: "Aya Compta", name: "Aya Compta", channel: "WhatsApp", firstMessage: "Je veux m'inscrire", adCode: "B3", capture: "listener" }, wiam).lead;
  const joined = Desk.editProspect(state, again, { phone: "0612000303", rev: again.rev }, wiam);
  assert.deepEqual([joined.joined, joined.lead.id, joined.removedId], [true, known.id, again.id]);
  assert.match(joined.info, /Même personne que Aya/);
  assert.equal(state.crmLeads.some((lead) => lead.id === again.id), false, "one file left");
  assert.deepEqual([known.waName, known.adCode, known.phone], ["Aya Compta", "B3", "212612000303"]);
  assert.ok(known.history.some((item) => item.type === "joined" && item.waName === "Aya Compta"));
  assert.ok(known.history.some((item) => item.type === "recontact" && item.message === "Je veux m'inscrire"), "her message came with her");
  assert.ok(state.deskRemoved.some((item) => item.id === again.id), "the CRM's copy goes with the next sync");

  // Never with another agent's prospect, and never when work was done on the name-only file.
  Desk.createProspect(state, { phone: "0612000404", name: "À Souad" }, souad);
  const third = Desk.createProspect(state, { waName: "Inconnue" }, wiam).lead;
  expectDeskError(() => Desk.editProspect(state, third, { phone: "0612000404", rev: third.rev }, wiam), 409);
  assert.ok(state.crmLeads.some((lead) => lead.id === third.id));
  Desk.createProspect(state, { phone: "0612000505", name: "Rim" }, wiam);
  Desk.applyAction(state, third, { action: "note", note: "Elle rappelle demain", rev: third.rev }, wiam);
  assert.throws(() => Desk.editProspect(state, third, { phone: "0612000505", rev: third.rev }, wiam), /même personne/);
  assert.ok(state.crmLeads.some((lead) => lead.id === third.id), "kept: the agent continues on the other file");
});

test("Old discussions: the whole WhatsApp list comes in apart, never as new prospects; one who writes again is a new prospect", () => {
  const state = makeState();
  const followed = Desk.createProspect(state, { phone: "0612000601", name: "Déjà suivie" }, wiam).lead;
  const rows = [
    { phone: "0612000601", name: "Déjà suivie" },
    { phone: "0612000602", name: "Ancienne", lastAt: new Date(Date.now() - 60 * 24 * HOUR).toISOString() },
    { phone: "", name: "Meryem K" }, { name: "meryem k" },
    { phone: "0612000603", name: "Autre" },
    { phone: "12", name: "Illisible" },
  ];
  const dry = Desk.importWhatsAppList(state, { kind: "old_chat", rows }, wiam, { dryRun: true });
  assert.deepEqual([dry.created, dry.tagged, dry.already, dry.skipped.length, dry.label], [3, 0, 1, 1, "Discussions"]);
  assert.equal(Desk.deskLeads(state).length, 1, "the check creates nothing");
  const report = Desk.importWhatsAppList(state, { kind: "old_chat", rows }, wiam);
  assert.deepEqual([report.created, report.tagged, report.already, report.skipped.length], [3, 0, 1, 1]);
  assert.deepEqual([followed.archived, followed.importTags, followed.status], [undefined, undefined, "new"], "someone she follows does not change");
  const old = Desk.deskLeads(state).find((lead) => lead.phone === "212612000602");
  assert.deepEqual([old.status, old.archived, old.imported.kind, old.nextAction.type], ["contacted", true, "old_chat", "ancien"]);
  assert.deepEqual(Desk.flagsFor(state, old), ["tous", "anciennes_discussions"], "its own list only: not « Nouveaux »");
  const meryem = Desk.deskLeads(state).find((lead) => lead.waName === "Meryem K");
  assert.deepEqual([meryem.phone, meryem.archived, meryem.imported.kind], ["", true, "old_chat"], "a name without a number comes in under that name");
  assert.deepEqual(Desk.importWhatsAppList(state, { kind: "old_chat", rows }, wiam, { dryRun: true }).created, 0, "a second reading adds nobody");
  // The lists of a label still need the number.
  assert.equal(Desk.importWhatsAppList(state, { kind: "old_client", label: "Paid", rows: [{ name: "Sans numéro" }] }, wiam, { dryRun: true }).skipped.length, 1);

  // She writes, the very day of the import: a new prospect, received now.
  const back = Desk.recordRecontact(state, old, { message: "Bonjour, c'est toujours possible ?", capture: "listener" }, wiam);
  assert.deepEqual([back.recorded, back.fresh], [true, true]);
  assert.deepEqual([old.status, old.archived, old.firstMessage, old.nextAction.type], ["new", false, "Bonjour, c'est toujours possible ?", "appeler"]);
  assert.ok(Date.now() - Date.parse(old.createdAt) < 5000, "received now: the flame and the first-contact clock start here");
  assert.ok(Desk.flagsFor(state, old).includes("nouveaux"));
  assert.equal(old.history.at(-1).why, "new_message");
  // An old discussion she worked on since comes back as a contact who writes again, not as new.
  const worked = Desk.deskLeads(state).find((lead) => lead.phone === "212612000603");
  Desk.applyAction(state, worked, { action: "note", note: "Ancienne élève", rev: worked.rev }, wiam);
  const woken = Desk.recordRecontact(state, worked, { message: "Bonjour" }, wiam);
  assert.deepEqual([woken.recorded, woken.fresh, worked.status, worked.archived], [true, undefined, "contacted", false]);
  // Undo: the untouched ones go, the others stay.
  const undone = Desk.undoImport(state, report.batchId, wiam);
  assert.deepEqual([undone.removed, undone.kept], [1, 2]);
  assert.equal(Desk.deskLeads(state).some((lead) => lead.waName === "Meryem K"), false);
});

// ---------------------------------------------------------------- the lists above the table
// An agent marked someone « Intéressé » and could not find the prospect again: that status had no list.
test("Lists above the table: whatever an agent marks is found in a list, and the qualified are all together", () => {
  const state = makeState();
  state.settings.desk.customStatuses = [{ id: "st_aaaaaaaaaa", label: "Vient avec une amie", days: 3 }];
  let n = 0;
  const marked = (...actions) => {
    const { lead } = Desk.createProspect(state, { phone: `06120019${String(n += 1).padStart(2, "0")}`, city: "Tanger" }, wiam);
    actions.forEach((body) => Desk.applyAction(state, lead, typeof body === "string" ? { action: body } : body, wiam));
    return lead;
  };
  const view = (lead, nowMs) => Desk.deskPayload(state, wiam, nowMs).leads.find((item) => item.id === lead.id);
  const rdv = { action: "rdv", at: `${tomorrow()}T15:00` };
  // [what she clicks, the list it is in, among the qualified]
  const CASES = [
    ["interested", "interesses", true], ["location_wait", "localisation", true], ["thinking", "reflexion", true],
    [{ action: "custom", statusId: "st_aaaaaaaaaa" }, "perso:Vient avec une amie", true],
    [{ action: "callback", preset: "tomorrow" }, "a_rappeler", true], [rdv, "rdv_a_venir", true], ["visited", "visites", true], ["registered", "inscrits", true],
    ["bv", "sans_reponse", false], ["no_answer", "sans_reponse", false], ["busy", "sans_reponse", false], ["wa_intro", "intro", false],
    ["not_interested", "non_interesses", false], ["other_city", "hors_zone", false], ["wrong_number", "non_qualifies", false],
    [{ action: "not_qualified", reason: "profil" }, "non_qualifies", false], ["ad_mistake", "non_qualifies", false],
  ];
  const tried = new Set(CASES.map(([body]) => body.action || body));
  assert.deepEqual(Desk.ACTIONS.filter((action) => !tried.has(action)), ["reopen", "note"], "a status added later needs its list too");
  const lists = new Set(Desk.FILTERS.map(([key]) => key));
  CASES.forEach(([body, list, qualified]) => {
    const name = body.action || body;
    const { flags } = view(marked(body));
    assert.ok(flags.includes(list), `${name}: in « ${list} » (${flags})`);
    assert.ok(lists.has(list) || list.startsWith("perso:"), `${name}: « ${list} » is shown above the table`);
    assert.equal(flags.includes("qualifies"), qualified, `${name}: ${qualified ? "among" : "not among"} the qualified`);
  });
  assert.deepEqual(view(marked()).flags, ["tous", "nouveaux", "a_contacter"], "nobody has talked to this one yet");

  // Each result of a conversation has one list, and the label is the word she clicked.
  const lead = marked("interested");
  assert.deepEqual([view(lead).interested, Desk.talkLabel(state, lead)], [true, "Intéressé"]);
  Desk.applyAction(state, lead, { action: "bv" }, wiam);
  assert.deepEqual([view(lead).interested, view(lead).flags.includes("interesses"), view(lead).flags.includes("sans_reponse")], [true, true, true], "a later call not answered does not lose the result");
  Desk.applyAction(state, lead, { action: "thinking" }, wiam);
  assert.deepEqual([view(lead).interested, Desk.talkLabel(state, lead)], [false, "Réfléchit"]);
  assert.deepEqual(view(lead).flags.filter((flag) => ["interesses", "localisation", "reflexion"].includes(flag)), ["reflexion"], "one list at a time");
  Desk.applyAction(state, lead, { action: "not_interested" }, wiam);
  assert.deepEqual(view(lead).flags.filter((flag) => ["qualifies", "interesses", "reflexion"].includes(flag)), [], "said no: out of these lists");
  Desk.applyAction(state, lead, { action: "reopen" }, wiam);
  assert.equal(view(lead).interested, false, "back to work: nothing is claimed any more");

  // Marked before this was kept (an older version): still found.
  const before = marked("interested");
  delete before.interestedAt;
  assert.deepEqual([view(before).interested, view(before).flags.includes("interesses")], [true, true]);
  // An RDV cancelled: in discussion again, never « Intéressé » by itself, and still in a list.
  const cancelled = marked({ ...rdv, at: `${tomorrow()}T17:00` });
  Desk.updateAppointment(state, state.deskAppointments.find((appt) => appt.leadId === cancelled.id), { action: "cancel", rdvReason: "La personne ne peut plus venir" }, wiam);
  assert.deepEqual([cancelled.status, view(cancelled).interested, Desk.talkLabel(state, cancelled), view(cancelled).flags.includes("interesses")], ["contacted", false, "En discussion", true]);
  // « À rappeler » after a call nobody took says nothing about the person; asked not to be contacted: out.
  const missed = marked();
  Desk.logIncoming(state, missed, { answered: false }, wiam);
  assert.deepEqual([view(missed).flags.includes("a_rappeler"), view(missed).flags.includes("qualifies")], [true, false]);
  const left = marked("interested");
  left.doNotContact = true;
  assert.deepEqual(view(left).flags.filter((flag) => ["qualifies", "interesses"].includes(flag)), []);
});

test("Nobody gets lost with time: at any moment every prospect is in a list that says something about them", () => {
  const state = makeState();
  state.settings.desk.customStatuses = [{ id: "st_aaaaaaaaaa", label: "Attend son salaire", days: 0 }];
  let n = 0;
  const people = Desk.ACTIONS.filter((action) => !["reopen", "note"].includes(action)).concat("").map((action) => {
    const { lead } = Desk.createProspect(state, { phone: `06120018${String(n += 1).padStart(2, "0")}`, city: "Tanger" }, wiam);
    const extra = { rdv: { at: `${tomorrow()}T15:00` }, callback: { preset: "tomorrow" }, custom: { statusId: "st_aaaaaaaaaa" }, not_qualified: { reason: "profil" } }[action];
    if (action) Desk.applyAction(state, lead, { action, ...extra }, wiam);
    return { action: action || "new", id: lead.id };
  });
  const says = (flag) => !["tous", "qualifies"].includes(flag);
  const look = (hours, what) => {
    const leads = new Map(Desk.deskPayload(state, wiam, Date.now() + hours * HOUR).leads.map((lead) => [lead.id, lead]));
    people.forEach(({ action, id }) => assert.ok(leads.get(id).flags.some(says), `${action}, ${what}: only in ${leads.get(id).flags}`));
    return (action) => leads.get(people.find((item) => item.action === action).id).flags;
  };
  look(0, "now");
  look(26, "a day later");
  const later = look(72, "three days later");
  assert.ok(later("rdv").includes("rdv_a_noter") && !later("rdv").includes("rdv_a_venir") && !later("rdv").includes("rdv_manques"), "the RDV is past and nobody said if the person came: not a missed RDV");
  assert.ok(!later("bv").includes("rdv_a_noter"));
  // Every reminder ticked off: the label « À rappeler » still has its list.
  state.deskTasks.filter((task) => task.status === "open").forEach((task) => Desk.updateTask(state, task, { action: "done" }, wiam));
  assert.ok(look(1, "reminders done")("callback").includes("a_rappeler"));
  look(24 * 30, "a month later");
  // The presence noted, the RDV leaves the list.
  const met = state.deskAppointments[0];
  Desk.updateAppointment(state, met, { action: "no_show" }, wiam, Date.now() + 72 * HOUR);
  assert.deepEqual(Desk.flagsFor(state, state.crmLeads.find((lead) => lead.id === met.leadId), Date.now() + 72 * HOUR).filter((flag) => flag.startsWith("rdv_")), ["rdv_manques"]);
});

test("« Inscrit » noted for someone never called: nobody is asked to call this prospect any more", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612001990", city: "Tanger" }, wiam);
  const listed = () => Desk.deskPayload(state, wiam).leads.find((item) => item.id === lead.id).flags;
  const queued = () => Desk.buildQueue(state, wiam).some((item) => item.leadId === lead.id);
  assert.deepEqual([listed().includes("nouveaux"), queued(), Desk.agentDashboard(state, wiam).today.awaitingFirstContact], [true, true, 1]);
  Desk.applyAction(state, lead, { action: "registered" }, wiam);
  assert.equal(lead.status, "new", "the centre has not checked the registration yet: the status does not change");
  assert.deepEqual(listed(), ["tous", "qualifies", "inscrits"]);
  assert.deepEqual([queued(), Desk.agentDashboard(state, wiam).today.awaitingFirstContact], [false, 0]);
  // Refused by the centre: to be called like before.
  Desk.verifyRegistration(state, lead, { decision: "reject", reason: "Pas de fiche" }, admin);
  assert.deepEqual([listed().includes("nouveaux"), listed().includes("inscrits"), queued()], [true, false, true]);
});

// ---------------------------------------------------------------- the list follows WhatsApp's own
test("The last in touch comes first, whichever side it came from: a message, a call, WhatsApp opened, a status", () => {
  const state = makeState();
  const t0 = Date.now() - 10 * 24 * HOUR;
  const at = (hours) => new Date(t0 + hours * HOUR).toISOString();
  const add = (phone, hours) => { const { lead } = Desk.createProspect(state, { phone, city: "Tanger" }, wiam); Object.assign(lead, { createdAt: at(hours), statusAt: at(hours), firstReceivedAt: at(hours) }); return lead; };
  const [a, b, c, d] = ["0612003001", "0612003002", "0612003003", "0612003004"].map((phone, i) => add(phone, i));
  const order = () => Desk.deskPayload(state, wiam).leads.sort((x, y) => Date.parse(y.last.at) - Date.parse(x.last.at)).map((lead) => lead.id);
  const kind = (lead) => Desk.lastExchange(lead).kind;
  assert.deepEqual(order(), [d, c, b, a].map((lead) => lead.id), "nobody in touch since: the newest first");
  // The oldest writes: first, with her message.
  assert.equal(Desk.recordRecontact(state, a, { at: at(100), message: "Bonjour, toujours une place ?", capture: "listener" }, wiam).heard, true);
  assert.deepEqual([order()[0], kind(a)], [a.id, "in"]);
  // Her discussion seen open in WhatsApp itself, then a WhatsApp message sent from the app, a call started, a call that came in.
  Desk.noteChat(b, { at: at(101) }); assert.deepEqual([order()[0], kind(b)], [b.id, "chat"]);
  assert.equal((b.history || []).some((item) => ["tap", "attempt", "contact"].includes(item.type)), false, "a discussion on the screen is not a contact");
  Desk.logTap(state, c, "whatsapp", wiam); assert.deepEqual([order()[0], kind(c)], [c.id, "wa"]);
  Object.assign(c, { lastWhatsappAt: at(102) });
  Desk.logTap(state, d, "call", wiam); assert.deepEqual([order()[0], kind(d)], [d.id, "call"]);
  Object.assign(d, { lastTapAt: at(103) });
  Desk.logIncoming(state, a, { answered: false, callback: false }, wiam, t0 + 104 * HOUR); assert.deepEqual([order()[0], kind(a)], [a.id, "ring"]);
  // A status noted is an exchange too.
  Desk.applyAction(state, b, { action: "interested" }, wiam); assert.deepEqual([order()[0], kind(b)], [b.id, "status"]);
  // Read late or twice, an older message moves nobody.
  const was = JSON.stringify(a);
  assert.equal(Desk.noteMessage(a, { at: at(50), message: "vieux" }), false);
  assert.equal(Desk.noteMessage(a, { at: at(100), message: "Bonjour, toujours une place ?" }), false);
  assert.equal(JSON.stringify(a), was);
});

test("Unread messages: counted until her discussion is opened or a status is noted; a newer one is never lost, and no status is refused because of one", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612003010", city: "Tanger" }, wiam);
  Desk.applyAction(state, lead, { action: "thinking" }, wiam);
  const view = () => Desk.deskPayload(state, wiam).leads.find((item) => item.id === lead.id);
  const says = (message, plusMs) => Desk.recordRecontact(state, lead, { at: new Date(Date.now() + plusMs).toISOString(), message, capture: "listener" }, wiam, Date.now() + plusMs);
  const rev = lead.rev;
  // A conversation under way: no recontact, and both messages count.
  assert.deepEqual([says("Bonjour", 1000), says("Vous êtes là ?", 2000)].map(({ recorded, heard }) => [recorded, heard]), [[false, true], [false, true]]);
  assert.equal(lead.rev, rev, "a status window open meanwhile is not refused");
  assert.deepEqual([view().inbox.count, view().inbox.text, view().flags.includes("messages")], [2, "Vous êtes là ?", true]);
  assert.match(Desk.buildQueue(state, wiam)[0].reason, /^Message non lu, reçu il y a .* : répondre$/);
  // Noted from a window that showed the second message while a third arrived: the third stays unread.
  const shown = lead.inbox.at;
  says("Alors ?", 3000);
  Desk.applyAction(state, lead, { action: "interested", inboxAt: shown, rev: lead.rev }, wiam);
  assert.equal(view().inbox.text, "Alors ?");
  // Her discussion opened from the app; then one more message, « Marquer comme lu » (an older mark changes nothing).
  Desk.logTap(state, lead, "whatsapp", wiam);
  assert.equal(view().inbox, null);
  says("Merci", 5000);
  assert.equal(view().inbox.count, 1);
  assert.equal(Desk.readInbox(lead, shown), false);
  assert.equal(Desk.readInbox(lead, lead.inbox.at), true);
  assert.deepEqual([view().inbox, view().flags.includes("messages")], [null, false]);
  // A note alone, or a normal call, does not open WhatsApp.
  says("Je passe demain", 6000);
  Desk.applyAction(state, lead, { action: "note", note: "à voir" }, wiam);
  Desk.logTap(state, lead, "call", wiam);
  assert.equal(view().inbox.text, "Je passe demain");
});

test("Out of the lists and in touch again: shown among the others until the status is said, for a while", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612003020", city: "Tanger" }, wiam);
  Desk.applyAction(state, lead, { action: "not_interested", reason: "prix" }, wiam);
  const t = Date.now();
  const MIN = 60 * 1000;
  assert.equal(Desk.backInTouch(lead, t), false);
  Desk.noteChat(lead, { at: new Date(t + 5 * MIN).toISOString() }, t + 5 * MIN);
  assert.equal(Desk.backInTouch(lead, t + 5 * MIN), false, "« merci, bonne journée » just after the status");
  Desk.noteChat(lead, { at: new Date(t + 60 * MIN).toISOString() }, t + 60 * MIN);
  assert.deepEqual([60, 200, 260].map((min) => Desk.backInTouch(lead, t + min * MIN)), [true, true, false], "three hours");
  // She writes: until somebody opens it, then until the status is said.
  Desk.noteMessage(lead, { at: new Date(t + 300 * MIN).toISOString(), message: "Finalement oui" }, t + 300 * MIN);
  assert.equal(Desk.backInTouch(lead, t + 3000 * MIN), true, "unread: as long as it takes");
  Desk.readInbox(lead);
  assert.deepEqual([Desk.backInTouch(lead, t + 310 * MIN), Desk.backInTouch(lead, t + 3000 * MIN)], [true, false]);
  // Others are in their own lists: nothing to bring back.
  const { lead: other } = Desk.createProspect(state, { phone: "0612003021", city: "Tanger" }, wiam);
  Desk.noteMessage(other, { message: "Bonjour" });
  assert.equal(Desk.backInTouch(other), false);
});
