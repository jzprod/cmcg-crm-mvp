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
  const moved = Desk.updateAppointment(state, appointment, { action: "reschedule", at: `${tomorrow()}T16:00`, rev: lead.rev }, wiam);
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
