"use strict";
// Builds the report the laptop sends to the CRM: COUNTS ONLY, per day (Casablanca)
// and per ad tracking code. No phone number, name, message, note or id leaves the
// laptop: every value below is a number, a date, a known ad code or a configured
// "Pas intéressé" reason. The CRM refuses anything else (agent-reports.js).
const Desk = require("../../desk");
const Leads = require("../../leads");

const APP_VERSION = require("../package.json").version; // one place: package.json (the updater compares it)
const WINDOW_DAYS = 120;
const UNREACHED = new Set(["no_answer", "voicemail", "busy", "wrong_number", "wa_intro"]);
const ACTIVITY_FIELDS = [
  "leads", "listener", "sweep", "manual", "recontacts",
  "contacted", "reached", "attempts", "callTaps", "waTaps",
  "booked", "visits", "noShows", "registered",
  "notInterested", "otherCity", "wrongNumber", "notQualified",
  "firstResponseCount", "firstResponseMinutesSum", "firstResponseWithin15",
];

const minutesOf = (hhmm) => { const [h, m] = String(hhmm || "0:0").split(":").map(Number); return h * 60 + m; };
// Minutes between two moments counting only opening hours (the agents work
// 11:00-20:00): a message at 23:00 answered at 11:05 took 5 minutes, not 12 hours.
function businessMinutes(startMs, endMs, hours = {}) {
  if (!(endMs > startMs)) return 0;
  const open = minutesOf(hours.open || "11:00");
  const close = hours.close ? minutesOf(hours.close) : minutesOf(hours.lastSlot || "19:30") + Number(hours.slotMinutes || 30);
  const closed = new Set(hours.closedDays || []);
  let total = 0;
  let day = Desk.casaDay(startMs);
  const lastDay = Desk.casaDay(endMs);
  for (let guard = 0; guard < 400 && day <= lastDay; guard += 1) {
    const weekday = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][new Date(`${day}T12:00:00Z`).getUTCDay()];
    if (!closed.has(weekday)) {
      const from = Math.max(startMs, Date.parse(Desk.casaToUtc(`${day}T${String(Math.floor(open / 60)).padStart(2, "0")}:${String(open % 60).padStart(2, "0")}`)));
      const to = Math.min(endMs, Date.parse(Desk.casaToUtc(`${day}T${String(Math.floor(close / 60)).padStart(2, "0")}:${String(close % 60).padStart(2, "0")}`)));
      if (to > from) total += (to - from) / 60000;
    }
    day = Desk.addDays(day, 1);
  }
  return Math.round(total);
}

// agentId: the counts of one account of this laptop (each agent is reported apart).
function buildReport(state, { codes = [], nowMs = Date.now(), health = {}, windowDays = WINDOW_DAYS, agentId = "" } = {}) {
  const known = new Set(codes.map((item) => String(item.code || item).toUpperCase()));
  const cfg = Desk.configOf(state);
  const reasons = new Set(cfg.lostReasons || []);
  const to = Desk.casaDay(nowMs);
  const from = Desk.addDays(to, -(windowDays - 1));
  const inWindow = (day) => day >= from && day <= to;
  const dayOf = (iso) => (iso ? Desk.casaDay(iso) : "");
  const leads = (state.crmLeads || []).filter((lead) => lead.desk && (!agentId || lead.agentId === agentId));
  const codeOf = new Map(leads.map((lead) => [lead.id, known.has(String(lead.adCode || "").toUpperCase()) ? String(lead.adCode).toUpperCase() : ""]));

  const activity = new Map();
  const row = (day, code) => {
    const key = `${day}|${code}`;
    if (!activity.has(key)) activity.set(key, { day, code, ...Object.fromEntries(ACTIVITY_FIELDS.map((field) => [field, 0])) });
    return activity.get(key);
  };
  const add = (iso, leadId, field, amount = 1) => {
    const day = dayOf(iso);
    if (day && inWindow(day)) row(day, codeOf.get(leadId) || "")[field] += amount;
  };
  const lost = new Map();

  leads.forEach((lead) => {
    const history = lead.history || [];
    if (!lead.imported) { // old WhatsApp lists: not leads of that day (their later work still counts)
      add(lead.createdAt, lead.id, "leads");
      add(lead.createdAt, lead.id, ["listener", "sweep"].includes(lead.capture) ? lead.capture : "manual");
    }
    // Contacted / reached: people, not attempts. Each person counts once, on the
    // day of the first call (contacted) and of the first call answered (reached),
    // so a period total is never larger than the number of people.
    let firstContact = "";
    let firstReach = "";
    history.forEach((item) => {
      if (item.type === "attempt") {
        if (item.outcome !== "wa_intro") add(item.at, lead.id, "attempts"); // a WhatsApp intro is a contact, not a call
        if (!firstContact) firstContact = item.at;
        if (!firstReach && !UNREACHED.has(item.outcome)) firstReach = item.at;
      }
      if (item.type === "tap") add(item.at, lead.id, item.channel === "whatsapp" ? "waTaps" : "callTaps");
      if (item.type === "recontact") add(item.at, lead.id, "recontacts");
      if (item.type === "rdv_attended" || item.type === "visit") add(item.at, lead.id, "visits"); // "visit": came without an RDV
      if (item.type === "rdv_no_show") add(item.at, lead.id, "noShows");
      if (item.type === "registration_requested") add(item.at, lead.id, "registered");
      if (item.type === "updated" && item.status?.to) {
        const field = { not_interested: "notInterested", other_city: "otherCity", wrong_number: "wrongNumber", not_qualified: "notQualified" }[item.status.to];
        if (field) add(item.at, lead.id, field);
        if (item.status.to === "not_interested") {
          const day = dayOf(item.at);
          if (inWindow(day)) {
            const reason = reasons.has(lead.lostReason) ? lead.lostReason : "Autre";
            lost.set(`${day}|${reason}`, (lost.get(`${day}|${reason}`) || 0) + 1);
          }
        }
      }
    });
    if (firstContact) add(firstContact, lead.id, "contacted");
    if (firstReach) add(firstReach, lead.id, "reached");
    // First response, in opening-hours minutes, for the day the message arrived.
    const first = history.find((item) => item.type === "attempt");
    if (first) {
      const minutes = Math.min(businessMinutes(Date.parse(lead.createdAt), Date.parse(first.at), cfg.hours), 24 * 60);
      add(lead.createdAt, lead.id, "firstResponseCount");
      add(lead.createdAt, lead.id, "firstResponseMinutesSum", minutes);
      if (minutes <= 15) add(lead.createdAt, lead.id, "firstResponseWithin15");
    }
  });
  // RDV booked: one per booking (a moved RDV is the same one), on the day it was
  // booked. An RDV cancelled afterwards no longer counts: the whole window is sent
  // again each time, so that day's number goes down in the CRM too.
  const leadIds = new Set(leads.map((lead) => lead.id));
  const chains = Desk.rdvChains((state.deskAppointments || []).filter((appt) => leadIds.has(appt.leadId)));
  chains.filter((chain) => !chain.cancelled).forEach((chain) => add(chain.first.createdAt, chain.first.leadId, "booked"));
  const withRdvRecords = new Set(chains.map((chain) => chain.first.leadId));
  const keptRdv = new Set(chains.filter((chain) => !chain.cancelled).map((chain) => chain.first.leadId));
  // With RDV records they decide (one RDV kept = one « booked » result); without any
  // (an RDV noted before the Desk), the lead's own dates do.
  const hadRdv = (lead) => (withRdvRecords.has(lead.id) ? keptRdv.has(lead.id) && Boolean(lead.bookedAt) : Leads.leadHadRdv(lead));

  // Outcomes, with the CRM's own rules (leads.js syncLeadOutcomes): an RDV counts
  // once; a visit without registration is "showed"; a registration replaces it.
  // Registrations here are the agent's declaration ("Inscrit"), not a payment.
  const outcomes = new Map();
  const addOutcome = (type, dateIso, lead) => {
    const date = dayOf(dateIso);
    if (!date || !inWindow(date)) return;
    const key = `${date}|${dayOf(lead.createdAt)}|${codeOf.get(lead.id) || ""}|${type}`;
    outcomes.set(key, (outcomes.get(key) || 0) + 1);
  };
  leads.forEach((lead) => {
    if (hadRdv(lead)) addOutcome("booked", lead.bookedAt, lead);
    const declared = lead.registration && lead.registration.status !== "rejected" ? lead.registration.requestedAt : "";
    if (lead.status === "registered" || declared) addOutcome("registered", declared || lead.registeredAt || lead.statusAt, lead);
    else if (lead.status === "visited") addOutcome("showed", lead.visitedAt || lead.statusAt, lead);
  });

  const tasks = (state.deskTasks || []).filter((task) => leadIds.has(task.leadId));
  const open = leads.filter((lead) => !lead.archived && !["registered", "not_interested", "other_city", "not_qualified", "wrong_number"].includes(lead.status));
  return {
    version: 1,
    app: APP_VERSION,
    generatedAt: new Date(nowMs).toISOString(),
    from,
    to,
    activity: [...activity.values()].filter((item) => ACTIVITY_FIELDS.some((field) => item[field])),
    outcomes: [...outcomes.entries()].map(([key, count]) => { const [date, sourceDate, code, type] = key.split("|"); return { date, sourceDate, code, type, count }; }),
    lostReasons: [...lost.entries()].map(([key, count]) => { const [day, reason] = key.split("|"); return { day, reason, count }; }),
    snapshot: {
      openLeads: open.length,
      awaitingFirstContact: leads.filter((lead) => lead.status === "new" && !lead.callAttempts && lead.registration?.status !== "pending").length,
      overdueCallbacks: tasks.filter((task) => task.status === "open" && task.dueAt && Date.parse(task.dueAt) < nowMs - 15 * 60000).length,
      unscheduledCallbacks: tasks.filter((task) => task.status === "open" && !task.dueAt).length,
      pendingRegistrations: leads.filter((lead) => lead.registration?.status === "pending").length,
    },
    health: {
      listener: health.listener || "off",
      listenerCheckedAt: health.listenerCheckedAt || "",
      lastWhatsappAt: health.lastWhatsappAt || "",
      lastSweepAt: health.lastSweepAt || "",
      lastError: health.lastError || "",
    },
  };
}

module.exports = { APP_VERSION, ACTIVITY_FIELDS, buildReport, businessMinutes };
