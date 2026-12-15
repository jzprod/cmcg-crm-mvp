// An RDV already fixed is never changed quietly (the agent writes why, the admin
// reads it), RDV are counted once per booking, and the ads are scored against the
// centre's standard: 1 RDV for 10 prospects, on the prospects whose fate is known.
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
const AgentReports = require("../agent-reports");
const Report = require("../agent-app/lib/report");

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const wiam = { role: "sales", agentId: "ag_w", by: "Wiam" };
const souad = { role: "sales", agentId: "ag_s", by: "Souad" };
const manager = { role: "manager", agentId: "", by: "Responsable" };
const admin = { role: "admin", agentId: "", by: "Admin" };
const WHY = "La personne a demandé une autre date";

function makeState() {
  return Desk.normalizeDesk({
    agents: [{ id: "ag_w", name: "Wiam", active: true }, { id: "ag_s", name: "Souad", active: true }],
    programs: [{ id: "prg_c", name: "Comptabilité pratique" }],
    crmLeads: [], students: [], payments: [], outcomes: [], campaigns: [], adSets: [], creatives: [], dailyLogs: [],
    settings: { desk: { enabled: true } },
  });
}
const day = (count) => Desk.addDays(Desk.casaDay(Date.now()), count);
let phoneSeq = 0;
const nextPhone = () => { phoneSeq += 1; return `06${String(10000000 + phoneSeq)}`; };
const newLead = (state, actor = wiam, extra = {}) => Desk.createProspect(state, { phone: nextPhone(), ...extra }, actor).lead;
// force: several RDV of the same agent may share a slot in these tests.
const book = (state, lead, inDays, time = "15:00", actor = wiam) => Desk.applyAction(state, lead, { action: "rdv", at: `${day(inDays)}T${time}`, force: true, rev: lead.rev }, actor).appointment;
const seed = (state, count, work, actor = wiam, extra = {}) => Array.from({ length: count }, () => {
  const lead = newLead(state, actor, extra);
  if (work) work(lead);
  return lead;
});
function expectDeskError(fn, status) {
  try { fn(); } catch (error) {
    assert.ok(error instanceof Desk.DeskError, `expected DeskError, got ${error.message}`);
    assert.equal(error.status, status, error.message);
    return error;
  }
  return assert.fail(`expected a ${status} DeskError`);
}

// ---------------------------------------------------------------- the reason
test("RDV already fixed: cancelling it asks the agent why; without a real reason nothing changes", () => {
  const state = makeState();
  const lead = newLead(state, wiam, { name: "Sara" });
  const appt = book(state, lead, 2);
  const before = JSON.stringify(lead);
  for (const rdvReason of [undefined, "", "   ", "ok", "non", "aaaaaaaa", "......", "?!?!?!?!", "12", "abab abab"]) {
    const error = expectDeskError(() => Desk.updateAppointment(state, appt, { action: "cancel", rev: lead.rev, rdvReason }, wiam), 400);
    assert.equal(error.extra.needReason, true, `« ${rdvReason} » is not a reason`);
    assert.equal(error.extra.effect, "cancel");
    assert.deepEqual(error.extra.appointment, { id: appt.id, local: appt.local, status: "fixe", createdAt: appt.createdAt });
  }
  assert.equal(JSON.stringify(lead), before, "the prospect is untouched");
  assert.equal(appt.status, "fixe");
  assert.equal(appt.history.length, 1);

  Desk.updateAppointment(state, appt, { action: "cancel", rev: lead.rev, rdvReason: "  La personne   a annulé  " }, wiam);
  assert.equal(appt.status, "annule");
  assert.equal(lead.status, "contacted");
  assert.equal(lead.appointmentAt, "");
  const event = lead.history.find((item) => item.type === "rdv_cancelled");
  assert.equal(event.reason, "La personne a annulé", "the reason is kept, tidied");
  assert.equal(event.asked, true);
  assert.equal(event.via, "cancel");
  assert.equal(event.bookedAt, appt.createdAt);
  assert.equal(event.by, "Wiam");
  assert.equal(appt.history.at(-1).reason, "La personne a annulé", "also written in the RDV itself");
  assert.equal(Leads.leadHadRdv(lead), false, "a cancelled RDV is not a result");

  // The admin and the managers of the CRM are not asked.
  for (const boss of [manager, admin]) {
    const other = newLead(state);
    const second = book(state, other, 3);
    Desk.updateAppointment(state, second, { action: "cancel", rev: other.rev }, boss);
    const quiet = other.history.find((item) => item.type === "rdv_cancelled");
    assert.equal(second.status, "annule");
    assert.equal(quiet.asked, false);
    assert.equal(quiet.reason, "");
  }
});

test("RDV already fixed: moving it asks why, by either door; the same slot is refused; the reason follows the RDV", () => {
  const state = makeState();
  const lead = newLead(state);
  const appt = book(state, lead, 2, "15:00");
  const before = JSON.stringify(lead);
  const viaRdv = expectDeskError(() => Desk.updateAppointment(state, appt, { action: "reschedule", at: `${day(3)}T16:00`, rev: lead.rev }, wiam), 400);
  assert.equal(viaRdv.extra.needReason, true);
  assert.equal(viaRdv.extra.effect, "move");
  const viaStatus = expectDeskError(() => Desk.applyAction(state, lead, { action: "rdv", at: `${day(3)}T16:00`, rev: lead.rev }, wiam), 400);
  assert.equal(viaStatus.extra.needReason, true, "the status window cannot move it quietly either");
  assert.equal(JSON.stringify(lead), before, "no call counted, nothing moved");
  assert.equal(state.deskAppointments.length, 1);
  assert.equal(appt.status, "fixe");

  // What is wrong with the new slot is said first: no reason asked for nothing.
  const same = expectDeskError(() => Desk.applyAction(state, lead, { action: "rdv", at: appt.local, rdvReason: WHY, rev: lead.rev }, wiam), 400);
  assert.match(same.message, /déjà fixé à cette date/);
  assert.equal(same.extra.needReason, undefined);
  const closed = expectDeskError(() => Desk.applyAction(state, lead, { action: "rdv", at: `${day(3)}T09:00`, rev: lead.rev }, wiam), 400);
  assert.equal(closed.extra.needReason, undefined);

  const moved = Desk.updateAppointment(state, appt, { action: "reschedule", at: `${day(3)}T16:00`, rev: lead.rev, rdvReason: WHY }, wiam).appointment;
  assert.equal(appt.status, "reporte");
  assert.equal(appt.history.at(-1).reason, WHY);
  assert.equal(moved.rescheduledFrom, appt.id);
  assert.equal(lead.appointmentAt, `${day(3)}T16:00`);
  const event = lead.history.find((item) => item.type === "rdv_rescheduled");
  assert.equal(event.reason, WHY);
  assert.equal(event.asked, true);
  assert.equal(event.bookedAt, appt.createdAt);

  // A manager moves it again without being asked. One booking all along.
  Desk.updateAppointment(state, moved, { action: "reschedule", at: `${day(4)}T12:00`, rev: lead.rev }, manager);
  const chains = Desk.rdvChains(state.deskAppointments);
  assert.equal(chains.length, 1);
  assert.equal(chains[0].first.id, appt.id);
  assert.equal(chains[0].moves, 2);
  assert.equal(chains[0].cancelled, false);
  assert.equal(chains[0].last.local, `${day(4)}T12:00`);
});

test("RDV already fixed: closing the prospect on top of it asks why; a refused closing writes nothing", () => {
  const state = makeState();
  const closers = [
    [{ action: "not_interested", reason: "Prix" }, "not_interested", "Pas intéressé"],
    [{ action: "wrong_number" }, "wrong_number", "Numéro incorrect"],
    [{ action: "not_qualified", qualification: "mauvais_profil" }, "not_qualified", "Non qualifié"],
    [{ action: "ad_mistake" }, "not_qualified", "Clic par erreur"],
    [{ action: "other_city", city: "Casablanca" }, "other_city", "Hors zone"],
  ];
  closers.forEach(([payload, status, via], index) => {
    const lead = newLead(state, wiam, { city: "Tanger" });
    const appt = book(state, lead, 2 + index);
    const before = JSON.stringify(lead);
    const error = expectDeskError(() => Desk.applyAction(state, lead, { ...payload, rev: lead.rev }, wiam), 400);
    assert.equal(error.extra.needReason, true, payload.action);
    assert.equal(error.extra.effect, "close");
    assert.equal(JSON.stringify(lead), before, `${payload.action}: nothing written without the reason`);
    assert.equal(appt.status, "fixe");

    Desk.applyAction(state, lead, { ...payload, rev: lead.rev, rdvReason: "Elle ne veut plus venir" }, wiam);
    assert.equal(lead.status, status, payload.action);
    assert.equal(appt.status, "annule");
    assert.equal(lead.appointmentAt, "");
    const event = lead.history.find((item) => item.type === "rdv_cancelled");
    assert.equal(event.via, via);
    assert.equal(event.reason, "Elle ne veut plus venir");
    assert.equal(event.asked, true);
    assert.equal(appt.history.at(-1).reason, "Elle ne veut plus venir");
  });

  // A city of the zone closes nothing: no reason, the RDV stays.
  const kept = newLead(state);
  const keptAppt = book(state, kept, 9);
  assert.match(Desk.applyAction(state, kept, { action: "other_city", city: "Tanger", rev: kept.rev }, wiam).info, /acceptée/);
  assert.equal(keptAppt.status, "fixe");
  // No RDV: closing asks nothing.
  const free = newLead(state);
  Desk.applyAction(state, free, { action: "not_interested", rev: free.rev }, wiam);
  assert.equal(free.status, "not_interested");
  assert.ok(!free.history.some((item) => item.type === "rdv_cancelled"));
  // A manager closes without being asked; it is still written.
  const bossLead = newLead(state);
  const bossAppt = book(state, bossLead, 10);
  Desk.applyAction(state, bossLead, { action: "not_interested", rev: bossLead.rev }, manager);
  assert.equal(bossAppt.status, "annule");
  assert.equal(bossLead.history.find((item) => item.type === "rdv_cancelled").asked, false);
});

test("« Ne plus contacter » on a prospect with an RDV: reason asked, RDV cancelled, no longer shown or counted as RDV", () => {
  const state = makeState();
  const lead = newLead(state);
  const appt = book(state, lead, 2);
  const error = expectDeskError(() => Desk.editProspect(state, lead, { doNotContact: true, rev: lead.rev }, wiam), 400);
  assert.equal(error.extra.needReason, true);
  assert.equal(error.extra.effect, "close");
  assert.equal(lead.doNotContact, false);
  assert.equal(appt.status, "fixe");

  Desk.editProspect(state, lead, { doNotContact: true, rev: lead.rev, rdvReason: "Elle a demandé qu'on ne l'appelle plus" }, wiam);
  assert.equal(lead.doNotContact, true);
  assert.equal(appt.status, "annule");
  assert.equal(lead.status, "contacted", "not left as « RDV » without an RDV");
  assert.equal(Leads.leadHadRdv(lead), false);
  const event = lead.history.find((item) => item.type === "rdv_cancelled");
  assert.equal(event.via, "Ne plus contacter");
  assert.equal(event.reason, "Elle a demandé qu'on ne l'appelle plus");
  // Lifting it, or any other edit, asks nothing.
  Desk.editProspect(state, lead, { doNotContact: false, rev: lead.rev }, wiam);
  const other = newLead(state);
  const second = book(state, other, 3);
  Desk.editProspect(state, other, { name: "Lina", rev: other.rev }, wiam);
  assert.equal(second.status, "fixe");
  // Without an RDV, « Ne plus contacter » asks nothing.
  const free = newLead(state);
  Desk.editProspect(state, free, { doNotContact: true, rev: free.rev }, wiam);
  assert.equal(free.doNotContact, true);
});

test("« Venu au centre » before the day of the RDV: allowed with a reason, listed for the admin; on the day nothing is asked", () => {
  const state = makeState();
  const lead = newLead(state);
  const appt = book(state, lead, 3);
  const error = expectDeskError(() => Desk.applyAction(state, lead, { action: "visited", rev: lead.rev }, wiam), 400);
  assert.equal(error.extra.needReason, true);
  assert.equal(error.extra.effect, "early");
  assert.equal(lead.status, "booked");
  assert.equal(appt.status, "fixe");

  Desk.applyAction(state, lead, { action: "visited", rev: lead.rev, rdvReason: "Elle est venue plus tôt que prévu" }, wiam);
  assert.equal(appt.status, "visite");
  assert.equal(lead.status, "visited");
  const event = lead.history.find((item) => item.type === "rdv_attended");
  assert.equal(event.early, true);
  assert.equal(event.reason, "Elle est venue plus tôt que prévu");
  assert.equal(event.asked, true);
  assert.equal(appt.history.at(-1).reason, "Elle est venue plus tôt que prévu");

  // On the day of the RDV: the normal case, nothing asked, nothing listed.
  const other = newLead(state);
  const second = book(state, other, 3, "12:00");
  Desk.applyAction(state, other, { action: "visited", rev: other.rev }, wiam, Date.parse(second.startAt));
  assert.equal(second.status, "visite");
  assert.equal(other.history.find((item) => item.type === "rdv_attended").early, undefined);
  // Came without any RDV: nothing asked either.
  const walkIn = newLead(state);
  Desk.applyAction(state, walkIn, { action: "visited", rev: walkIn.rev }, wiam);
  assert.equal(walkIn.status, "visited");

  const list = Desk.rdvChanges(state);
  assert.equal(list.total, 1, "only the early one is a change");
  assert.equal(list.rows[0].effect, "early");
  assert.equal(list.rows[0].leadId, lead.id);
  assert.equal(list.rows[0].was, appt.local);
  assert.equal(list.rows[0].reason, "Elle est venue plus tôt que prévu");
});

test("A refused status leaves the prospect exactly as it was: no call counted, no label lost, nobody added", () => {
  const state = makeState();
  const lead = newLead(state);
  Desk.applyAction(state, lead, { action: "thinking", rev: lead.rev }, wiam);
  assert.equal(lead.waiting.code, "reflexion");
  const before = JSON.stringify(lead);
  const tasks = JSON.stringify(state.deskTasks);
  // A callback at an hour already past: the call is not counted.
  expectDeskError(() => Desk.applyAction(state, lead, { action: "callback", preset: "custom", at: "2020-01-01T12:00", rev: lead.rev }, wiam), 400);
  assert.equal(JSON.stringify(lead), before);
  // One of « Mes statuts » removed meanwhile: « Va réfléchir » stays.
  expectDeskError(() => Desk.applyAction(state, lead, { action: "custom", statusId: "gone", rev: lead.rev }, wiam), 400);
  assert.equal(JSON.stringify(lead), before);
  // An RDV outside opening hours.
  expectDeskError(() => Desk.applyAction(state, lead, { action: "rdv", at: `${day(2)}T09:00`, rev: lead.rev }, wiam), 400);
  assert.equal(JSON.stringify(lead), before);
  assert.equal(JSON.stringify(state.deskTasks), tasks, "her reminder is still there");
  assert.equal(state.deskAppointments.length, 0);

  // An old contact stays asleep when its status is refused.
  const old = newLead(state);
  old.archived = true;
  const asleep = JSON.stringify(old);
  expectDeskError(() => Desk.applyAction(state, old, { action: "custom", statusId: "gone", rev: old.rev }, wiam), 400);
  assert.equal(JSON.stringify(old), asleep, "still an old contact, no « réactivé » written");
  Desk.applyAction(state, old, { action: "interested", rev: old.rev }, wiam);
  assert.equal(old.archived, false, "an accepted status wakes her up");

  // Adding a prospect with a refused first status adds nobody, and leaves no ghost number.
  const count = state.crmLeads.length;
  const phone = nextPhone();
  expectDeskError(() => Desk.createProspect(state, { phone, action: "rdv", actionPayload: { at: `${day(2)}T09:00` } }, wiam), 400);
  expectDeskError(() => Desk.createProspect(state, { phone, action: "callback", actionPayload: { preset: "custom", at: "2020-01-01T12:00" } }, wiam), 400);
  assert.equal(state.crmLeads.length, count);
  assert.equal(Desk.createProspect(state, { phone, action: "rdv", actionPayload: { at: `${day(2)}T12:00` } }, wiam).lead.status, "booked");
  assert.equal(state.crmLeads.length, count + 1);
});

// ---------------------------------------------------------------- counting
test("RDV counts: one per booking however often it moves; cancelled no longer counts; booked again counts once", () => {
  const state = makeState();
  const stats = () => Desk.agentDashboard(state, wiam).today;
  const report = () => {
    const data = Report.buildReport(state, { codes: [] });
    return {
      booked: data.activity.reduce((sum, item) => sum + item.booked, 0),
      outcomes: data.outcomes.filter((item) => item.type === "booked").reduce((sum, item) => sum + item.count, 0),
    };
  };
  const a = newLead(state);
  const first = book(state, a, 2);
  const second = Desk.updateAppointment(state, first, { action: "reschedule", at: `${day(3)}T12:00`, rev: a.rev, rdvReason: WHY }, wiam).appointment;
  Desk.updateAppointment(state, second, { action: "reschedule", at: `${day(4)}T12:00`, rev: a.rev, rdvReason: WHY }, wiam);
  assert.equal(stats().rdvBooked, 1, "moved twice: still one RDV");
  assert.deepEqual(report(), { booked: 1, outcomes: 1 });

  const b = newLead(state);
  const bAppt = book(state, b, 2, "13:00");
  assert.equal(stats().rdvBooked, 2);
  Desk.updateAppointment(state, bAppt, { action: "cancel", rev: b.rev, rdvReason: "La personne a annulé" }, wiam);
  assert.equal(stats().rdvBooked, 1, "booked then cancelled: not an RDV");
  assert.equal(stats().rdvCancelled, 1);
  assert.deepEqual(report(), { booked: 1, outcomes: 1 }, "the laptop's report to the CRM says the same");

  const again = book(state, b, 5, "13:00");
  assert.equal(stats().rdvBooked, 2, "booked again: a new RDV");
  assert.equal(stats().rdvCancelled, 1);
  assert.deepEqual(report(), { booked: 2, outcomes: 2 });

  // A no-show stays an RDV, even when the prospect is closed afterwards.
  Desk.updateAppointment(state, again, { action: "no_show", rev: b.rev }, wiam, Date.parse(again.startAt) + HOUR);
  Desk.applyAction(state, b, { action: "not_interested", rev: b.rev }, wiam);
  assert.equal(stats().rdvBooked, 2);
  assert.deepEqual(report(), { booked: 2, outcomes: 2 });
});

// ---------------------------------------------------------------- ads score
test("Ads score: 20 prospects nobody contacted yet say nothing about the ad", () => {
  const state = makeState();
  const leads = seed(state, 20);
  Desk.logTap(state, leads[0], "whatsapp", wiam); // a tap on WhatsApp is not a contact
  const now = Desk.adsReport(state).total;
  assert.equal(now.leads, 20);
  assert.equal(now.fresh, 20);
  assert.equal(now.judged, 0);
  assert.equal(now.score, null);
  assert.equal(now.verdict, "early", "never « bad » on prospects not worked yet");
  assert.equal(now.missing, 10);
  assert.equal(now.freshLate, 0);
  // Four days later they are still not in the score, and that is said: the follow-up is late.
  const later = Desk.adsReport(state, {}, Date.now() + 4 * DAY).total;
  assert.equal(later.verdict, "early");
  assert.equal(later.judged, 0);
  assert.equal(later.freshLate, 20);
});

test("Ads score: 1 RDV for 10 prospects worked is the standard; below it « watch » until bad luck is ruled out, then « bad »", () => {
  const talk = (state) => (lead) => Desk.applyAction(state, lead, { action: "interested", rev: lead.rev }, wiam);
  const later = Date.now() + 4 * DAY;
  // 9 contacted without an RDV + 1 RDV.
  const standard = makeState();
  seed(standard, 9, talk(standard));
  book(standard, newLead(standard), 2);
  const sameDay = Desk.adsReport(standard).total;
  assert.equal(sameDay.pending, 9, "contacted today, undecided: too early to count them");
  assert.equal(sameDay.judged, 1);
  assert.equal(sameDay.verdict, "early");
  const mature = Desk.adsReport(standard, {}, later).total;
  assert.equal(mature.stale, 9);
  assert.equal(mature.rdv, 1);
  assert.equal(mature.judged, 10);
  assert.equal(mature.contacted, 10);
  assert.equal(mature.score, 1);
  assert.equal(mature.verdict, "good", "exactly the standard is good");

  const verdict = (stale, rdv) => {
    const state = makeState();
    seed(state, stale, talk(state));
    seed(state, rdv, (lead) => book(state, lead, 2));
    return Desk.adsReport(state, {}, later).total;
  };
  assert.equal(verdict(10, 0).verdict, "watch", "0 RDV on 10 happens 1 time in 3 to an ad at the standard");
  assert.equal(verdict(10, 0).cause, "follow");
  assert.equal(verdict(21, 0).verdict, "watch");
  assert.equal(verdict(22, 0).verdict, "bad", "0 RDV on 22: less than 1 chance in 10");
  assert.equal(verdict(36, 1).verdict, "watch");
  assert.equal(verdict(37, 1).verdict, "bad", "1 RDV on 38");
  assert.equal(verdict(27, 3).verdict, "good", "3 RDV on 30");
  assert.equal(verdict(28, 2).verdict, "watch", "2 RDV on 30: below, not proven");
  assert.equal(verdict(28, 2).score, 0.7);
});

test("Ads score: the share of off-target prospects tells the ad from the follow-up; a cancelled RDV is not an RDV", () => {
  const later = Date.now() + 4 * DAY;
  const state = makeState();
  // 12 off target (other city, level, click by mistake, wrong number) and 12 in the target without an RDV.
  seed(state, 3, (lead) => Desk.applyAction(state, lead, { action: "other_city", city: "Casablanca", rev: lead.rev }, wiam));
  seed(state, 3, (lead) => Desk.applyAction(state, lead, { action: "not_qualified", qualification: "niveau", rev: lead.rev }, wiam));
  seed(state, 3, (lead) => Desk.applyAction(state, lead, { action: "ad_mistake", rev: lead.rev }, wiam));
  seed(state, 3, (lead) => Desk.applyAction(state, lead, { action: "wrong_number", rev: lead.rev }, wiam));
  seed(state, 8, (lead) => Desk.applyAction(state, lead, { action: "interested", rev: lead.rev }, wiam));
  seed(state, 4, (lead) => Desk.applyAction(state, lead, { action: "not_interested", rev: lead.rev }, wiam));
  const junky = Desk.adsReport(state, {}, later).total;
  assert.equal(junky.junk, 12);
  assert.deepEqual(junky.junkBy, { city: 3, profile: 3, mistake: 3, number: 3 });
  assert.equal(junky.lost, 4);
  assert.equal(junky.stale, 8);
  assert.equal(junky.judged, 24);
  assert.equal(junky.junkShare, 0.5);
  assert.equal(junky.verdict, "bad");
  assert.equal(junky.cause, "ad", "half of the prospects are off target: the ad brings the wrong people");
  assert.equal(junky.scoreInTarget, 0);
  // Off-target prospects and « pas intéressé » count at once, without waiting 3 days.
  assert.equal(Desk.adsReport(state).total.judged, 16);

  // Booked then cancelled, or « ne plus contacter »: not an RDV for the ad.
  const cancelled = newLead(state);
  const appt = book(state, cancelled, 2);
  assert.equal(Desk.adsReport(state, {}, later).total.rdv, 1);
  Desk.updateAppointment(state, appt, { action: "cancel", rev: cancelled.rev, rdvReason: "La personne a annulé" }, wiam);
  const after = Desk.adsReport(state, {}, later).total;
  assert.equal(after.rdv, 0);
  assert.equal(after.stale, 9, "she was contacted and has no RDV");
  const silenced = newLead(state);
  book(state, silenced, 2, "16:00");
  Desk.editProspect(state, silenced, { doNotContact: true, rev: silenced.rev, rdvReason: "Elle ne veut plus de contact" }, wiam);
  assert.equal(Desk.adsReport(state, {}, later).total.rdv, 0);
  // A no-show, a visit and a declared registration are results of the ad.
  const noShow = newLead(state);
  const missed = book(state, noShow, 2, "17:00");
  Desk.updateAppointment(state, missed, { action: "no_show", rev: noShow.rev }, wiam, Date.parse(missed.startAt) + HOUR);
  const walkIn = newLead(state);
  Desk.applyAction(state, walkIn, { action: "visited", rev: walkIn.rev }, wiam);
  const enrolled = newLead(state);
  Desk.applyAction(state, enrolled, { action: "registered", rev: enrolled.rev }, wiam);
  assert.equal(Desk.adsReport(state, {}, later).total.rdv, 3);

  // Above the standard with many off-target prospects: good, and the targeting can still be tightened.
  const mixed = makeState();
  seed(mixed, 5, (lead) => Desk.applyAction(mixed, lead, { action: "other_city", city: "Casablanca", rev: lead.rev }, wiam));
  seed(mixed, 3, (lead) => Desk.applyAction(mixed, lead, { action: "not_interested", rev: lead.rev }, wiam));
  seed(mixed, 2, (lead) => book(mixed, lead, 2));
  const good = Desk.adsReport(mixed).total;
  assert.equal(good.verdict, "good");
  assert.equal(good.cause, "ad");
  assert.equal(good.score, 2);
  assert.equal(good.scoreInTarget, 4, "2 RDV on the 5 prospects of the target");
});

test("Ads score: per ad code and per agent, on the prospects received in the period; old lists are not ad leads", () => {
  const later = Date.now() + 4 * DAY;
  const state = makeState();
  const talk = (actor) => (lead) => Desk.applyAction(state, lead, { action: "interested", rev: lead.rev }, actor);
  const junk = (actor) => (lead) => Desk.applyAction(state, lead, { action: "other_city", city: "Casablanca", rev: lead.rev }, actor);
  // Wiam: ad A7, 12 of 24 closed as off target. Souad: ad B3, 2 of 20.
  seed(state, 12, junk(wiam), wiam, { adCode: "A7" });
  seed(state, 12, talk(wiam), wiam, { adCode: "A7" });
  seed(state, 2, junk(souad), souad, { adCode: "B3" });
  seed(state, 15, talk(souad), souad, { adCode: "B3" });
  seed(state, 3, (lead) => book(state, lead, 2, "15:00", souad), souad, { adCode: "B3" });
  seed(state, 4, null, souad); // no code, never contacted
  const imported = seed(state, 5, talk(wiam), wiam, { adCode: "A7" });
  imported.forEach((lead) => { lead.imported = true; });

  const report = Desk.adsReport(state, { agents: true }, later);
  assert.equal(report.total.leads, 48, "the 5 people of an old WhatsApp list are not ad leads");
  assert.deepEqual(report.byCode.map((row) => [row.code, row.leads, row.judged, row.rdv]), [["A7", 24, 24, 0], ["B3", 20, 20, 3], ["", 4, 0, 0]], "biggest first, « no code » last");
  const [a7, b3, none] = report.byCode;
  assert.equal(a7.verdict, "bad");
  assert.equal(a7.cause, "ad");
  assert.equal(b3.verdict, "good");
  assert.equal(b3.score, 1.5);
  assert.equal(none.verdict, "early");
  assert.equal(none.freshLate, 4);

  const byAgent = Object.fromEntries(report.byAgent.map((row) => [row.name, row]));
  assert.equal(byAgent.Wiam.judged, 24);
  assert.equal(byAgent.Wiam.junkShare, 0.5);
  assert.equal(byAgent.Wiam.junkOthers, 0.1);
  assert.equal(byAgent.Wiam.junkFlag, true, "she closes far more prospects as off target than the others");
  assert.equal(byAgent.Souad.junkFlag, false);
  assert.equal(Desk.adsReport(state, {}, later).byAgent, undefined, "per agent only for the admin's page");

  // The period is the day the prospect arrived.
  const old = state.crmLeads.filter((lead) => lead.adCode === "B3").slice(0, 6);
  old.forEach((lead) => { lead.createdAt = new Date(Date.now() - 40 * DAY).toISOString(); });
  const recent = Desk.adsReport(state, { from: day(-29), to: day(0) }, later);
  assert.equal(recent.byCode.find((row) => row.code === "B3").leads, 14);
  assert.equal(Desk.adsReport(state, { from: day(-45), to: day(-35) }, later).total.leads, 6);
  // The agent's own screen: her prospects of the last 30 days.
  const mine = Desk.agentDashboard(state, souad, later).ads;
  assert.equal(mine.total.leads, 18);
  assert.equal(mine.rule.per, 10);
  assert.ok(mine.byCode.every((row) => row.code !== "A7"), "never another agent's prospects");
});

// ---------------------------------------------------------------- the admin's list
test("Admin list: every RDV cancelled, moved or closed with who, when, which RDV and why; per agent what became of her RDV", () => {
  const state = makeState();
  // Wiam books 6: cancels 2, closes 1 on top of its RDV, moves 1, leaves 2.
  const mine = seed(state, 6, null, wiam, { name: "Prospect W" });
  const appts = mine.map((lead, index) => book(state, lead, 2 + index, "15:00", wiam));
  Desk.updateAppointment(state, appts[0], { action: "cancel", rev: mine[0].rev, rdvReason: "La personne a annulé" }, wiam);
  Desk.updateAppointment(state, appts[1], { action: "cancel", rev: mine[1].rev, rdvReason: "Erreur de saisie" }, wiam);
  Desk.applyAction(state, mine[2], { action: "not_interested", rev: mine[2].rev, rdvReason: "Elle a trouvé une autre école" }, wiam);
  Desk.updateAppointment(state, appts[3], { action: "reschedule", at: `${day(9)}T12:00`, rev: mine[3].rev, rdvReason: WHY }, wiam);
  // Souad books 5: one came, four did not.
  const hers = seed(state, 5, null, souad);
  const herAppts = hers.map((lead, index) => book(state, lead, 2 + index, "16:00", souad));
  Desk.updateAppointment(state, herAppts[0], { action: "visited", rev: hers[0].rev }, souad, Date.parse(herAppts[0].startAt));
  herAppts.slice(1).forEach((appt, index) => Desk.updateAppointment(state, appt, { action: "no_show", rev: hers[index + 1].rev }, souad, Date.parse(appt.startAt) + HOUR));
  // The manager cancels one of Souad's: written, not asked.
  const extra = newLead(state, souad);
  const extraAppt = book(state, extra, 3, "17:00", souad);
  Desk.updateAppointment(state, extraAppt, { action: "cancel", rev: extra.rev }, manager);

  const list = Desk.rdvChanges(state);
  assert.equal(list.total, 5);
  assert.deepEqual(list.rows.map((row) => row.effect).sort(), ["cancel", "cancel", "cancel", "close", "move"]);
  const closed = list.rows.find((row) => row.effect === "close");
  assert.equal(closed.via, "Pas intéressé");
  assert.equal(closed.reason, "Elle a trouvé une autre école");
  assert.equal(closed.agentName, "Wiam");
  assert.equal(closed.by, "Wiam");
  assert.equal(closed.name, "Prospect W");
  assert.equal(closed.was, appts[2].local);
  assert.equal(closed.bookedAt, appts[2].createdAt);
  assert.equal(closed.asked, true);
  const moved = list.rows.find((row) => row.effect === "move");
  assert.equal(moved.was, appts[3].local);
  assert.equal(moved.now, `${day(9)}T12:00`);
  assert.equal(moved.reason, WHY);
  const byBoss = list.rows.find((row) => row.by === "Responsable");
  assert.equal(byBoss.asked, false);
  assert.equal(byBoss.agentName, "Souad", "listed under the agent whose prospect it is");
  assert.match(closed.phone, /^06 /, "the number as the agents read it");

  const agents = Object.fromEntries(list.agents.map((row) => [row.name, row]));
  assert.deepEqual(
    { booked: agents.Wiam.booked, standing: agents.Wiam.standing, cancelled: agents.Wiam.cancelled, moved: agents.Wiam.moved, changes: agents.Wiam.changes },
    { booked: 6, standing: 3, cancelled: 3, moved: 1, changes: 4 },
  );
  assert.deepEqual(agents.Wiam.flags, ["cancelled"], "half of her RDV undone after booking: worth a look");
  assert.deepEqual(
    { booked: agents.Souad.booked, attended: agents.Souad.attended, noShow: agents.Souad.noShow, cancelled: agents.Souad.cancelled, showRate: agents.Souad.showRate },
    { booked: 6, attended: 1, noShow: 4, cancelled: 1, showRate: 0.2 },
  );
  assert.deepEqual(agents.Souad.flags, ["no_show"], "few of her RDV come");

  // Ten days later Wiam's three RDV are over and she never said whether they came.
  const late = Desk.rdvChanges(state, {}, Date.now() + 12 * DAY).agents.find((row) => row.name === "Wiam");
  assert.equal(late.unresolved, 3);
  assert.equal(late.standing, 0);
  assert.ok(late.flags.includes("no_result"));

  // A change made before this rule existed has no « asked »: shown as such, not as a refusal.
  delete mine[0].history.find((item) => item.type === "rdv_cancelled").asked;
  assert.equal(Desk.rdvChanges(state).rows.find((row) => row.leadId === mine[0].id).asked, null);
  // The period is the day of the change.
  assert.equal(Desk.rdvChanges(state, { from: day(3), to: day(9) }).total, 0);
  assert.equal(Desk.rdvChanges(state, { from: day(-1), to: day(0) }).total, 5);
});

test("The admin named in the warning: « Jawad » by default, changed by the admin only", () => {
  const state = makeState();
  assert.equal(Desk.deskPayload(state, wiam).config.adminName, "Jawad");
  Desk.updateConfig(state, { adminName: "  Hassan  " }, admin);
  assert.equal(Desk.deskPayload(state, wiam).config.adminName, "Hassan");
  expectDeskError(() => Desk.updateConfig(state, { adminName: "Moi" }, wiam), 403);
  Desk.updateConfig(state, { adminName: "" }, admin);
  assert.equal(Desk.deskPayload(state, wiam).config.adminName, "", "empty: the window says « L'administrateur »");
  assert.equal(Desk.normalizeConfig({}).adminName, "Jawad");
});

test("Detailed sync: a very long history keeps its beginning and its newest lines", () => {
  const history = Array.from({ length: 1000 }, (_, index) => ({ n: index }));
  const copy = AgentReports.plainData({ history }).history;
  assert.equal(copy.length, 400);
  assert.equal(copy[0].n, 0, "the creation stays");
  assert.equal(copy[99].n, 99);
  assert.equal(copy[100].n, 700);
  assert.equal(copy.at(-1).n, 999, "yesterday's cancellation is never the line dropped");
  assert.equal(AgentReports.plainData({ history: history.slice(0, 400) }).history.length, 400);
});

// ---------------------------------------------------------------- over HTTP
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}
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
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Server start timed out")), 8000);
    child.stdout.on("data", (chunk) => { if (String(chunk).includes("CMCG CRM running")) { clearTimeout(timeout); resolve(); } });
    child.once("exit", (code) => { clearTimeout(timeout); reject(new Error(`Server exited early with code ${code}`)); });
  });
  return { child, base: `http://127.0.0.1:${port}` };
}
const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
const AUTH = { admin: basic("admin", "admin-secret"), wiam: basic("wiam-login", "wiam-secret"), manager: basic("chef", "chef-secret") };
async function call(base, route, { who = "wiam", method = "GET", body } = {}) {
  const response = await fetch(`${base}${route}`, { method, headers: { "Content-Type": "application/json", "X-CMCG-Desk": "1", Authorization: AUTH[who] }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: response.status, data };
}

test("HTTP: the server asks the reason (400 needReason), saves it, and gives the admin the ads score and the RDV changes", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-rdv-http-"));
  const dataFile = path.join(dir, "crm.json");
  fs.writeFileSync(dataFile, JSON.stringify({
    agents: [{ id: "ag_w", name: "Wiam", active: true }],
    programs: [{ id: "prg_c", name: "Comptabilité pratique" }],
    settings: { desk: { enabled: true } },
  }));
  const app = await startServer(dataFile);
  t.after(() => { app.child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { base } = app;

  const created = await call(base, "/api/desk/leads", { method: "POST", body: { phone: "0612345678", name: "Sara", city: "Tanger", adCode: "A7" } });
  assert.equal(created.status, 201, created.data.error);
  const leadId = created.data.lead.id;
  const booked = await call(base, `/api/desk/leads/${leadId}/action`, { method: "POST", body: { action: "rdv", at: `${day(2)}T15:00`, rev: created.data.lead.rev } });
  assert.equal(booked.status, 200, booked.data.error);
  const apptId = booked.data.appointments.at(-1).id;
  let rev = booked.data.lead.rev;

  // Each door answers the same way: 400, needReason, what would happen, which RDV.
  const cancel = await call(base, `/api/desk/appointments/${apptId}`, { method: "POST", body: { action: "cancel", rev } });
  assert.equal(cancel.status, 400);
  assert.equal(cancel.data.needReason, true);
  assert.equal(cancel.data.effect, "cancel");
  assert.equal(cancel.data.appointment.local, `${day(2)}T15:00`);
  assert.match(cancel.data.error, /pourquoi/);
  const close = await call(base, `/api/desk/leads/${leadId}/action`, { method: "POST", body: { action: "not_interested", rev } });
  assert.equal(close.status, 400);
  assert.equal(close.data.effect, "close");
  const silence = await call(base, `/api/desk/leads/${leadId}`, { method: "PATCH", body: { doNotContact: true, rev } });
  assert.equal(silence.status, 400);
  assert.equal(silence.data.needReason, true);
  const still = await call(base, `/api/desk/leads/${leadId}`);
  assert.equal(still.data.lead.status, "booked", "nothing changed");
  assert.equal(still.data.lead.rev, rev);

  const move = await call(base, `/api/desk/appointments/${apptId}`, { method: "POST", body: { action: "reschedule", at: `${day(3)}T16:00`, rev, rdvReason: WHY } });
  assert.equal(move.status, 200, move.data.error);
  rev = move.data.lead.rev;
  const done = await call(base, `/api/desk/appointments/${move.data.appointment.id}`, { method: "POST", body: { action: "cancel", rev, rdvReason: "La personne a annulé" } });
  assert.equal(done.status, 200, done.data.error);

  // The admin's page: ads score and RDV changes. Admin only.
  assert.equal((await call(base, "/api/agent-reports", { who: "wiam" })).status, 403);
  assert.equal((await call(base, "/api/agent-reports", { who: "manager" })).status, 403);
  const reports = await call(base, "/api/agent-reports", { who: "admin" });
  assert.equal(reports.status, 200, reports.data.error);
  assert.equal(reports.data.ads.rule.per, 10);
  assert.equal(reports.data.ads.total.leads, 1);
  assert.equal(reports.data.ads.total.verdict, "early");
  assert.equal(reports.data.ads.byCode[0].code, "A7");
  assert.equal(reports.data.ads.byAgent[0].name, "Wiam");
  assert.equal(reports.data.rdvChanges.total, 2);
  assert.deepEqual(reports.data.rdvChanges.rows.map((row) => [row.effect, row.reason, row.by]), [["cancel", "La personne a annulé", "Wiam"], ["move", WHY, "Wiam"]], "newest first");
  assert.equal(reports.data.rdvChanges.agents[0].cancelled, 1);
  assert.equal(reports.data.rdvChanges.agents[0].booked, 1, "moved then cancelled: one booking");
  assert.ok(Array.isArray(reports.data.activity), "the counts of the laptops are still there");
  // The agent's own screen has her score.
  const mine = await call(base, "/api/desk/data");
  assert.equal(mine.data.stats.ads.total.leads, 1);
  assert.equal(mine.data.stats.month.rdvCancelled, 1);
  assert.equal(mine.data.stats.month.rdvBooked, 0);
  assert.equal(mine.data.config.adminName, "Jawad");
});

// ---------------------------------------------------------------- holes closed after review
test("Review fixes: a reason must be text; the booking date survives moves; every active RDV is cancelled; old cancellations get a row", () => {
  const state = makeState();
  const lead = newLead(state, wiam, { name: "Hind" });
  const first = book(state, lead, 2);
  expectDeskError(() => Desk.updateAppointment(state, first, { action: "cancel", rdvReason: { a: 1 }, rev: lead.rev }, wiam), 400);
  expectDeskError(() => Desk.updateAppointment(state, first, { action: "cancel", rdvReason: ["abcdef", "ghijkl"], rev: lead.rev }, wiam), 400);
  first.createdAt = new Date(Date.now() - 9 * DAY).toISOString();
  Desk.applyAction(state, lead, { action: "rdv", at: `${day(3)}T16:00`, force: true, rdvReason: WHY, rev: lead.rev }, wiam);
  Desk.applyAction(state, lead, { action: "rdv", at: `${day(4)}T16:00`, force: true, rdvReason: WHY, rev: lead.rev }, wiam);
  const moves = lead.history.filter((item) => item.type === "rdv_rescheduled");
  assert.equal(moves.length, 2);
  moves.forEach((item) => assert.equal(item.bookedAt, first.createdAt));
  // A second active record (as a restored backup can leave): closing cancels both.
  state.deskAppointments.push({ ...state.deskAppointments.at(-1), id: "rdv_twin", history: [], rescheduledFrom: "", rescheduledTo: "" });
  Desk.applyAction(state, lead, { action: "not_interested", rdvReason: WHY, rev: lead.rev }, wiam);
  assert.equal(state.deskAppointments.filter((appt) => appt.leadId === lead.id && ["fixe", "a_confirmer", "confirme"].includes(appt.status)).length, 0);

  // Cancelled before the rule existed: only the RDV's own history says so.
  const old = newLead(state, wiam, { name: "Ancienne" });
  const appt = book(state, old, 2);
  appt.status = "annule";
  appt.history.push({ at: new Date().toISOString(), by: "Wiam", from: "fixe", to: "annule", note: "Pas intéressé" });
  const list = Desk.rdvChanges(state);
  const row = list.rows.find((item) => item.leadId === old.id);
  assert.ok(row, "the old cancellation has a row");
  assert.equal(row.asked, null);
  assert.equal(row.effect, "cancel");

  // « Ne plus contacter » on a prospect never contacted: no longer waiting for a first contact.
  const quiet = newLead(state, wiam);
  quiet.doNotContact = true;
  const ads = Desk.adsReport(state, { leads: [quiet] });
  assert.equal(ads.total.fresh, 0);
  assert.equal(ads.total.lost, 1);
});
