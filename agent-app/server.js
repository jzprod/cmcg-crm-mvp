"use strict";
// CMCG Agent: the local app on each agent's laptop.
// - The Sales Desk screen (same code as the CRM), working on data kept ON THIS LAPTOP.
// - WhatsApp listener (Windows notifications) and screenshot capture with a
//   duplicate checker, so no new conversation is forgotten.
// - Logins (lib/auth.js): each agent creates her own access (her username is how
//   the CRM knows her); the admin login opens every account of this PC.
// - Sends the CRM the counts report (lib/report.js) and, every 10 minutes, a copy of
//   every prospect with its RDV and reminders (lib/sync.js), into the CRM's tables.
// Listens on 127.0.0.1 only. Start: node server.js (see install.ps1).
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const Desk = require("../desk");
const { createStore, homeDir } = require("./lib/store");
const Update = require("./lib/update");
const Adb = require("./lib/adb");
const Alert = require("./lib/alert");
const CallBar = require("./lib/callbar");
const MsgPop = require("./lib/msgpop");
const WaWatch = require("./lib/wawatch");
const DeskAr = require("../public/desk-ar");
const Capture = require("./lib/capture");
const Contacts = require("./lib/contacts");
const Report = require("./lib/report");
const Crm = require("./lib/crm");
const { Listener } = require("./lib/listener");
const { runOcr, runOcrFile } = require("./lib/ocr");
const Winshot = require("./lib/winshot");
const Media = require("./lib/media");
const WaCall = require("./lib/wacall");
const Auth = require("./lib/auth");
const Sync = require("./lib/sync");
const Backup = require("./lib/backup");

const PORT = Number(process.env.CMCG_AGENT_PORT || 4820);
const HOST = "127.0.0.1";
const ROOT = path.join(__dirname, "..");
const PUBLIC = path.join(__dirname, "public");
const store = createStore();
const log = (...args) => { if (process.env.CMCG_AGENT_QUIET !== "1") console.log(new Date().toISOString(), ...args); };

// ---------- State ----------
let config = store.readConfig();
let state = store.readData() || {
  crmLeads: [], deskTasks: [], deskAppointments: [], deskNotices: [], agents: [], programs: [], students: [], payments: [], outcomes: [],
  settings: {}, listener: {}, meta: { createdAt: new Date().toISOString() },
};
["crmLeads", "deskTasks", "deskAppointments", "deskNotices", "agents", "programs", "students", "payments", "outcomes"].forEach((key) => { if (!Array.isArray(state[key])) state[key] = []; });
state.settings = state.settings || {};
state.listener = state.listener || {};
state.meta = state.meta || {};
state.capture = state.capture || {}; // the chat-list frame for the built-in capture
// Logins of this PC: { username, name, agentId (CRM agent), salt, hash }. Never reported.
if (!Array.isArray(state.accounts)) state.accounts = [];
delete state.media; // (first test version kept uploads in the app folder)
// The centre's media folder ("CMCG Médias" in Documents unless changed in ⚙).
if (!state.mediaDir) state.mediaDir = Media.defaultFolder();
try { state.mediaDir = Media.ensureFolder(state.mediaDir); } catch { /* shown in ⚙ */ }
const mediaDir = () => state.mediaDir;
let usbVoiceLead = ""; // the prospect whose voice message the USB phone is recording
delete state.whatsappMode; // (a test version offered WhatsApp Web: the WhatsApp Desktop app is used)
// What the listener heard lately, shown in the app only (never saved nor reported).
const heard = [];
function hear(message, outcome, lead = null) {
  heard.push({
    id: `h${Date.now().toString(36)}${heard.length}`, at: message.at, who: message.phone ? Desk.phoneDisplay(message.phone) : message.title,
    saved: !message.phone, preview: String(message.body || "").slice(0, 120), code: Capture.extractCode(message.body, codes()) || "",
    outcome, leadId: lead?.id || "", browser: message.browser === true,
  });
  if (heard.length > 40) heard.splice(0, heard.length - 40);
}
let changedAt = Date.now();
const events = []; // recent captures, shown as toasts by the page
const reportStatus = { lastSentAt: state.meta.lastReportAt || "", lastAttemptAt: "", lastError: "", revoked: false, sending: false };

const configured = () => Boolean(config.crmUrl && config.key && config.agent?.id);
// The agents of this PC: the one of the app key, then everyone who created an access.
function laptopAgents() {
  const list = [];
  const add = (id, name) => { if (id && !list.some((item) => item.id === id)) list.push({ id, name: name || "Agent", active: true }); };
  if (config.agent?.id) add(config.agent.id, config.agent.name);
  state.accounts.forEach((account) => add(account.agentId, account.name));
  return list;
}
// The courses offered in the Formation list: this PC's own list, edited in the app
// (« Formations »), in the order the agents chose. A course with the same name as a
// CRM programme keeps the programme's id, so the CRM links it.
const DEFAULT_COURSES = ["RH", "RH Executive", "Compta", "Compta complète", "Cours de soutien"];
const courseKey = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const coursesOf = () => (Array.isArray(state.meta.courses) ? state.meta.courses : DEFAULT_COURSES);
function cleanCourses(input) {
  const out = [];
  (Array.isArray(input) ? input : []).forEach((value) => {
    const name = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
    if (name && !out.some((item) => courseKey(item) === courseKey(name))) out.push(name);
  });
  return out.slice(0, 40);
}
// A course the CRM also knows (a programme of Groupes & paiements, or an extra course
// of its Desk settings) keeps the CRM's id: its eligibility rules (cities, levels)
// apply on the laptop too. The others get an id of their own, never shared: a name
// without Latin letters (Arabic) or two names that look alike get a short print.
function coursePrograms() {
  const crm = Desk.formationsOf({ programs: Array.isArray(config.programs) ? config.programs : [], settings: { desk: Desk.normalizeConfig(config.desk || {}) } });
  const used = new Set();
  return coursesOf().map((name) => {
    const match = crm.find((item) => courseKey(item.name) === courseKey(name) && !used.has(item.id));
    const slug = courseKey(name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);
    let id = match?.id || `c-${slug || "f"}`;
    if (!match && (!slug || used.has(id))) id = `c-${slug || "f"}-${crypto.createHash("sha1").update(courseKey(name)).digest("hex").slice(0, 6)}`;
    const base = id;
    for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
    used.add(id);
    return { id, name, active: true };
  });
}
function applyConfig() {
  if (!config.agent?.id) return;
  state.agents = laptopAgents();
  state.programs = coursePrograms();
  // The Desk settings come from the CRM; on the laptop the Desk is always on, and the
  // course list is this PC's own (no extra CRM courses on top).
  state.settings.desk = { ...(config.desk || state.settings.desk || {}), enabled: true, agents: [], extraFormations: [], customStatuses: Array.isArray(state.meta.statuses) ? state.meta.statuses : [] };
  // The levels of « Niveau / Étude »: the CRM's list until this PC edits its own.
  if (Array.isArray(state.meta.levels) && state.meta.levels.length) state.settings.desk.levels = state.meta.levels;
  Desk.normalizeDesk(state);
}
// « Sans niveau » always stays in the list: choosing it marks the prospect as not qualified.
function cleanLevels(input) {
  const levels = cleanCourses(input);
  return levels.some((level) => courseKey(level) === courseKey(Desk.NO_LEVEL)) ? levels : [Desk.NO_LEVEL, ...levels].slice(0, 40);
}
Desk.normalizeDesk(state);
applyConfig();
// New WhatsApp prospects heard while nobody is at the screen go to the agent who
// logged in last on this PC (the agent of the app key before anyone did).
const activeAgentId = () => (laptopAgents().some((agent) => agent.id === state.meta.activeAgentId) ? state.meta.activeAgentId : config.agent?.id || "");
const agentNameOf = (agentId) => laptopAgents().find((agent) => agent.id === agentId)?.name || "Agent";
const actor = () => Desk.actorOf({ role: "sales", agentId: activeAgentId(), label: agentNameOf(activeAgentId()) });
// A request: the account open in that window (the admin acts as "Admin" in the history).
const actorFor = (session) => Desk.actorOf({ role: "sales", agentId: session?.agentId || "", label: session?.role === "admin" ? "Admin" : session?.name || "Agent" });
const codes = () => (Array.isArray(config.codes) ? config.codes : []);

let reportTimer = null;
function save({ report = true } = {}) {
  state.meta.updatedAt = new Date().toISOString();
  store.writeData(state);
  changedAt = Date.now();
  if (report) scheduleReport();
}
const pushEvent = (type, lead, extra = {}) => {
  events.push({ id: `${Date.now()}-${events.length}`, at: new Date().toISOString(), type, leadId: lead?.id || "", label: lead ? (lead.name || Desk.phoneLabel(lead)) : "", ...extra });
  if (events.length > 50) events.splice(0, events.length - 50);
};
const fold = (value) => String(value || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const deskLeads = () => state.crmLeads.filter((lead) => lead.desk);
// A prospect of the account open in this window (same answer for missing and not yours).
const mine = (leadId, who) => { const lead = deskLeads().find((item) => item.id === String(leadId || "")); return lead && Desk.canSeeLead(lead, who) ? lead : null; };
// By one of her two numbers.
const leadByPhone = (phone) => deskLeads().find((lead) => lead.phone === phone || lead.phone2 === phone) || null;
// The name of her conversation, seen when the app opened it by the number (followLearn, below).
const learnedName = (lead) => (state.chatNames?.[lead.id]?.sure ? state.chatNames[lead.id].name : "");
// By the name WhatsApp shows for her (a prospect without a number yet, or a name the app
// learned), else by her name in the list: only when exactly one prospect answers to it.
const leadByName = (name) => {
  const key = fold(name);
  if (!key) return null;
  for (const names of [(lead) => [lead.waName, state.waNames?.[lead.id], learnedName(lead)], (lead) => [lead.name]]) {
    const found = deskLeads().filter((lead) => names(lead).some((item) => fold(item) === key));
    if (found.length) return found.length === 1 ? found[0] : null;
  }
  return null;
};
// Her number for WhatsApp ("wa") or for a normal call ("call"): the one the agent assigned
// to it, else the first there is. None yet (a WhatsApp name only): said to the agent, nothing is tried.
const numberOf = (res, lead, channel) => {
  const number = Desk.phoneFor(lead, channel);
  if (!number) send(res, 409, { error: Desk.NO_NUMBER, noNumber: true });
  return number;
};

// ---------- « Nouveau prospect : appeler maintenant » (lib/alert.js, alert.ps1) ----------
// On unless switched off in ⚙. Only for a prospect nobody has contacted: no result noted,
// no call and no WhatsApp opened from the app, not enrolled on the spot.
const alertOn = () => config.newLeadAlert !== false;
const neverContacted = (lead) => Boolean(lead && lead.desk && lead.status === "new" && !Desk.registering(lead) && Desk.phoneFor(lead, "wa") && !lead.doNotContact && !lead.lastContactAt && !lead.lastTapAt && !lead.lastWhatsappAt
  && !(lead.history || []).some((item) => item.type === "attempt"));
// The app's page says she is in one of its windows (a status to note, an RDV, a message).
// A window forgotten open does not hold the alert for ever.
const pageBusy = { since: 0, until: 0 };
const PAGE_BUSY_MAX_MS = 3 * 60 * 1000;
// By the phone on the USB cable when that is on, else by WhatsApp on this PC.
// callback: asked from the « c'est l'heure de rappeler » window; sim: a normal call by the
// phone's SIM card (phone on the USB cable only) instead of a WhatsApp call.
async function alertCall(lead, { callback = false, message = false, sim = false } = {}) {
  const from = callback ? "callback window" : message ? "message window" : "new prospect window";
  const tag = callback ? { callback: true } : message ? { wrote: true } : {};
  // Said at once: the phone needs several seconds before it rings, and her prospect's window can open meanwhile.
  pushEvent("alert-calling", lead, { usb: config.usbCalls === true, sim, ...tag });
  callAsked(lead);
  let result;
  const number = Desk.phoneFor(lead, sim ? "call" : "wa"); // the number assigned to that kind of call
  if (!number) {
    result = { usb: config.usbCalls === true, sim, ok: false, called: false, message: Desk.NO_NUMBER };
  } else if (sim) {
    const phone = await Adb.dial(homeDir(), number);
    log(`usb call (${from}): ${phone.ok ? "sent to the phone" : phone.message}`);
    result = { usb: true, sim: true, ok: phone.ok === true, called: phone.ok === true, message: phone.message || "" };
  } else if (config.usbCalls === true) {
    const phone = await Adb.openWhatsApp(homeDir(), number);
    log(`usb whatsapp (${from}): ${phone.ok ? "sent to the phone" : phone.message}`);
    result = { usb: true, ok: phone.ok === true, called: phone.called === true, message: phone.message || "" };
  } else {
    state.waNames = state.waNames || {};
    const { chat, ...desktop } = await WaCall.callWhatsApp({ phone: number, name: lead.name, known: state.waNames[lead.id] || "" });
    if (chat && (desktop.called || desktop.confirmed) && state.waNames[lead.id] !== chat) state.waNames[lead.id] = chat;
    log(`wacall (${from}): ${desktop.called ? `called (${desktop.verified})` : `not called (${desktop.reason})`}`);
    result = { usb: false, ok: desktop.called === true, called: desktop.called === true, message: desktop.message || "" };
    pcCallStarted(lead, desktop);
  }
  // The history says a call was started only when the phone or WhatsApp took it; its result
  // is still hers to note. Not started: the prospect stays new, and the app says why.
  if (result.ok) Desk.logTap(state, lead, sim ? "call" : "wacall", actor());
  save({ report: result.ok });
  pushEvent("alert-call", lead, { ...result, ...tag });
}
// Her series of « Appeler maintenant » (lib/alert.js): one per agent of this PC. It counts
// her answers to the window, nothing else; the prospects' history is not touched by it.
const alertStats = (agentId = activeAgentId()) => Alert.statsOf(state.alertStats && typeof state.alertStats === "object" && Object.hasOwn(state.alertStats, agentId) ? state.alertStats[agentId] : null, Alert.dayOf(Date.now()));
function alertCount(kind, first = true) {
  const agentId = activeAgentId();
  if (!agentId || agentId === "__proto__") return;
  if (!state.alertStats || typeof state.alertStats !== "object" || Array.isArray(state.alertStats)) state.alertStats = {};
  state.alertStats[agentId] = Alert.countAnswer(Object.hasOwn(state.alertStats, agentId) ? state.alertStats[agentId] : null, kind, Alert.dayOf(Date.now()), first);
  save({ report: false });
  scheduleRanking();
}
// ---------- The day's ranking between agents (lib/alert.js rankingOf) ----------
// By the share of new prospects called at once. This PC knows its own agents' numbers at
// once; the other agents' come from the CRM, which every PC tells its own (counts and a
// day: nothing of the prospects leaves for it). A CRM that does not know the ranking yet
// (older version) answers 404: this PC's agents alone are ranked, and it is asked again later.
const RANKING_EVERY_MS = 2 * 60 * 1000;
const rankingStatus = { rows: [], day: "", at: "", error: "", crm: null, sending: false, retryAt: 0 };
let rankingTimer = null;
function rankingRows() {
  const day = Alert.dayOf(Date.now());
  const local = laptopAgents().map((agent) => ({ agentId: agent.id, name: agent.name, ...alertStats(agent.id) }));
  const here = new Set(local.map((row) => row.agentId));
  return [...local, ...(rankingStatus.day === day ? rankingStatus.rows.filter((row) => !here.has(row.agentId)) : [])];
}
// What the window says of it. first: her answer will be the first for that prospect (it counts in her day).
function alertRank(first = true) {
  const rows = rankingRows();
  const me = activeAgentId();
  const board = Alert.rankingOf(rows, me);
  return Alert.rankTexts(board, first ? Alert.rankingAfter(rows, me, agentNameOf(me)) : board);
}
// What the app shows: the day's ranking, and what it takes her to go up.
function alertBoard() {
  const board = Alert.rankingOf(rankingRows(), activeAgentId());
  const texts = Alert.rankTexts(board);
  return {
    rows: board.rows.map((row) => ({ name: row.name, now: row.now, total: row.total, pct: row.pct, rank: row.rank, streak: row.streak, me: row.me })),
    count: board.count, me: board.me ? { rank: board.me.rank, pct: board.me.pct, now: board.me.now, total: board.me.total } : null,
    toFirst: board.toFirst, toNext: board.toNext, chip: texts?.chip || "", hint: texts?.hint || "", at: rankingStatus.at, crm: rankingStatus.crm,
  };
}
async function sendRanking() {
  if (!configured() || rankingStatus.sending || Date.now() < rankingStatus.retryAt) return;
  rankingStatus.sending = true;
  const day = Alert.dayOf(Date.now());
  try {
    const agents = laptopAgents().map((agent) => { const { day: ofDay, ...counts } = alertStats(agent.id); return { agentId: agent.id, ...counts }; });
    const answer = await Crm.sendRanking(config.crmUrl, config.key, { version: 1, day, agents });
    rankingStatus.rows = (Array.isArray(answer.ranking) ? answer.ranking : []).slice(0, 100)
      .map((row) => ({ agentId: String(row?.agentId || ""), name: String(row?.name || ""), now: row?.now, later: row?.later, closed: row?.closed, streak: row?.streak }));
    rankingStatus.day = day;
    rankingStatus.at = new Date().toISOString();
    rankingStatus.error = "";
    rankingStatus.retryAt = 0;
    if (rankingStatus.crm !== true) log("ranking: the CRM answers");
    rankingStatus.crm = true;
  } catch (error) {
    rankingStatus.error = error.message;
    if (error.status === 404) { // a CRM without the ranking yet
      if (rankingStatus.crm !== false) log("ranking: the CRM does not have it yet (this PC's agents only)");
      rankingStatus.crm = false;
      rankingStatus.retryAt = Date.now() + 30 * 60 * 1000;
    }
  } finally {
    rankingStatus.sending = false;
  }
}
function scheduleRanking(delayMs = 1500) {
  clearTimeout(rankingTimer);
  rankingTimer = setTimeout(() => { sendRanking().catch(() => {}); }, delayMs);
  rankingTimer.unref?.();
}
// ---------- « C'est l'heure de rappeler » (lib/alert.js, alert.ps1) ----------
// A callback she programmed (« À rappeler » with an hour, a duration or a day) whose time has
// come gets the same big window as a new prospect. On unless switched off in ⚙. « Dans 5 min »,
// « Dans 10 min » or her own delay move the callback itself (it is in the prospect's history),
// so the window comes back at the new hour, also after a restart of the app.
const callbackOn = () => config.callbackAlert !== false;
const CALLBACK_SCAN_MS = Math.max(200, Number(process.env.CMCG_AGENT_CALLBACK_SCAN_MS) || 15 * 1000); // (the variable: tests)
// After the app starts, a moment before the first window: she is sitting down.
const CALLBACK_START_MS = process.env.CMCG_AGENT_CALLBACK_SCAN_MS ? 0 : 90 * 1000;
// The hours a window has already been answered for: { taskId: { due, how, at } }. Kept on this
// PC so that a callback she closed, or called, does not come back at each look.
function callbackMarks() {
  if (!state.callbackAlerts || typeof state.callbackAlerts !== "object" || Array.isArray(state.callbackAlerts)) state.callbackAlerts = {};
  return state.callbackAlerts;
}
const callbackMark = (task) => {
  const marks = callbackMarks();
  const mark = Object.hasOwn(marks, task.id) ? marks[task.id] : null;
  if (!mark || mark.due !== task.dueAt) return null;
  // Programmed again after that answer, even for the same hour: a new callback, with its window.
  return (task.history || []).some((item) => ["rescheduled", "reschedule", "snooze"].includes(item.type) && item.at > mark.at) ? null : mark;
};
// { lead, task } while that callback is due: open, of the account open on this PC, its hour
// reached less than 2 hours ago (older ones are in her list « À rappeler », without a window),
// its prospect still to be called, and no window answered for that hour.
function dueCallback(taskId, nowMs = Date.now()) {
  const task = state.deskTasks.find((item) => item.id === taskId);
  if (!task || task.status !== "open" || task.type !== "callback" || !task.dueAt) return null;
  const due = Date.parse(task.dueAt);
  if (!Number.isFinite(due) || due > nowMs || nowMs - due > Alert.CALLBACK_FRESH_MS || callbackMark(task)) return null;
  const lead = deskLeads().find((item) => item.id === task.leadId);
  if (!lead || lead.doNotContact || !Desk.phoneFor(lead, "wa") || !Desk.canSeeLead(lead, actor())) return null;
  return { lead, task };
}
// How the big button calls: like her last call to this prospect from the app. A normal
// (SIM) call needs the phone on the USB cable; without it, WhatsApp on this PC.
function callbackChannel(lead) {
  if (config.usbCalls !== true) return "whatsapp";
  const last = [...(lead.history || [])].reverse().find((item) => item.type === "tap" && item.channel === "call");
  return last && !last.via ? "sim" : "whatsapp";
}
const callbackInfo = (lead, task) => ({ name: lead.name || "", phone: Desk.phoneDisplay(Desk.phoneFor(lead, callbackChannel(lead) === "sim" ? "call" : "wa")), code: lead.adCode || "", formation: lead.formation || "", dueAt: task.dueAt, time: Desk.casaTime(task.dueAt),
  note: task.note || "", usb: config.usbCalls === true, open: path.join(__dirname, "open.vbs"), channel: callbackChannel(lead), alt: config.usbCalls === true });
function callbackSettle(taskId, how) {
  const task = state.deskTasks.find((item) => item.id === taskId);
  if (!task) return;
  callbackMarks()[taskId] = { due: task.dueAt, how, at: new Date().toISOString() };
  if (how === "error") task.notifiedAt = ""; // no window on this PC: the small reminder of the app says it instead
  save({ report: false });
}
// Put off from the window: the callback moves (whole minute), and its history says so.
function callbackSnooze(lead, task, minutes) {
  const to = Math.round((Date.now() + minutes * 60 * 1000) / 60000) * 60000;
  Desk.updateTask(state, task, { action: "snooze", at: Desk.casaLocal(to), note: `Reporté de ${minutes} min depuis la fenêtre de rappel` }, actor());
  save();
  pushEvent("callback-later", lead, { minutes, time: Desk.casaTime(to) });
  log(`callback window: put off ${minutes} min`);
}
// "call:alt": the other way than the big button's.
async function callbackCall(lead, how) {
  const sim = config.usbCalls === true && (callbackChannel(lead) === "sim") !== (how === "call:alt");
  await alertCall(lead, { callback: true, sim });
}
// A small Windows reminder is not shown on top of the window, for the same hour.
const callbackWindowFor = (taskId) => {
  if (!callbackOn()) return false;
  if (alerts.has(taskId)) return true;
  const task = state.deskTasks.find((item) => item.id === taskId);
  const mark = task ? callbackMark(task) : null;
  return Boolean(mark && mark.how !== "error");
};
// The look, every few seconds: callbacks whose time has come go to the window's queue.
function scanCallbacks() {
  if (!callbackOn() || !configured()) return;
  const nowMs = Date.now();
  const marks = callbackMarks();
  const open = new Set();
  state.deskTasks.forEach((task) => {
    if (task.status !== "open") return;
    open.add(task.id);
    if (task.type === "callback" && task.dueAt && Date.parse(task.dueAt) <= nowMs && dueCallback(task.id, nowMs)) alerts.remind(task.id);
  });
  Object.keys(marks).forEach((id) => { if (!open.has(id)) delete marks[id]; }); // closed callbacks: nothing to remember
}
// The sound as the settings page sees it (what the window plays stays here).
const alertSound = () => { const { play, bravo, remind, message, ...shown } = Alert.soundInfo(state.alertSound); return shown; };
// The windows speak the language the agent chose in the app's bar (one choice per account).
const langOf = (agentId = activeAgentId()) => (state.langs && Object.hasOwn(state.langs, agentId) && state.langs[agentId] === "ar" ? "ar" : "fr");
const inHerLanguage = (view) => (langOf() === "ar" ? DeskAr.view(view) : view);
// A normal (SIM) call can be offered: the phone is on the cable, and there is a number for it
// (shown only when it is not the one already on the window).
function simOffer(lead) {
  const number = config.usbCalls === true ? Desk.phoneFor(lead, "call") : "";
  return { alt: Boolean(number), altPhone: number && number !== Desk.phoneFor(lead, "wa") ? Desk.phoneDisplay(number) : "" };
}
// Why no window may come now ("" : it may).
async function agentBusy() {
  if (ring) return "incoming call";
  if (live) return "call running";
  if (usbVoiceLead) return "voice message";
  if (pageBusy.until > Date.now() && Date.now() - pageBusy.since < PAGE_BUSY_MAX_MS) return "a window of the app";
  if (config.usbCalls === true) { try { if (await Adb.callRunning(homeDir())) return "call on the phone"; } catch { /* no phone: not on a call */ } }
  return "";
}
const alerts = Alert.create({
  show: (view) => Alert.showWindow(inHerLanguage(view)),
  enabled: () => alertOn() && configured(),
  stats: () => alertStats(),
  count: alertCount,
  rank: alertRank,
  sound: () => Alert.soundInfo(state.alertSound),
  leadOf: (id) => deskLeads().find((lead) => lead.id === id) || null,
  fresh: neverContacted,
  describe: (lead) => ({ name: lead.name || "", phone: Desk.phoneDisplay(Desk.phoneFor(lead, "wa")), code: lead.adCode || "", message: lead.firstMessage || "", at: lead.firstReceivedAt || lead.createdAt || "", usb: config.usbCalls === true, open: path.join(__dirname, "open.vbs"), ...simOffer(lead) }),
  busy: agentBusy,
  call: (lead, how) => alertCall(lead, { sim: how === "call:alt" && config.usbCalls === true }),
  callbacks: { enabled: () => callbackOn() && configured(), find: (taskId) => dueCallback(taskId), describe: callbackInfo, call: callbackCall, snooze: callbackSnooze, settle: callbackSettle },
  log,
});

// ---------- « Vous a réécrit sur WhatsApp » (lib/msgpop.js, msgpop.ps1) ----------
// Somebody of the list comes back: a quiet day or more, an old discussion, an answer to the
// intro. A small window in the corner says who it is; « Répondre » opens her conversation in
// WhatsApp on this PC. The messages of a conversation under way only count in the list.
const messageOn = () => config.messageAlert !== false;
const STATUS_WORDS = { new: "Nouveau", no_answer: "Sans réponse", callback: "À rappeler", contacted: "En discussion", booked: "RDV", visited: "Venu, pas inscrit", registered: "Inscrit", not_interested: "Pas intéressé", other_city: "Autre ville", not_qualified: "Non qualifié", wrong_number: "Numéro incorrect" };
const statusWord = (lead) => (lead.status === "contacted" ? Desk.talkLabel(state, lead) : STATUS_WORDS[lead.status]) || "";
const messages = MsgPop.create({
  show: (view) => MsgPop.showWindow(inHerLanguage(view)),
  enabled: () => messageOn() && configured(),
  sound: () => Alert.soundInfo(state.alertSound).message,
  leadOf: (id) => deskLeads().find((lead) => lead.id === id) || null,
  wanted: (lead) => Boolean(lead && lead.inbox && !lead.doNotContact && Desk.canSeeLead(lead, actor())), // (read meanwhile, or a colleague's: no window)
  describe: (lead, note) => ({ name: lead.name || lead.waName || "", phone: Desk.phoneDisplay(Desk.phoneFor(lead, "wa")), number: Desk.phoneFor(lead, "wa"), status: statusWord(lead), formation: lead.formation || "",
    message: lead.inbox?.text || "", intro: note?.intro === true, quietMs: note?.quietMs || 0, usb: config.usbCalls === true, open: path.join(__dirname, "open.vbs") }),
  busy: async () => (alerts.status().showing ? "another window" : agentBusy()),
  act: async (lead, answer) => {
    if (answer === "call") { await alertCall(lead, { message: true, sim: callbackChannel(lead) === "sim" }); return; }
    // WhatsApp was opened on her conversation (a prospect without a number: on WhatsApp alone, nothing is said of her).
    if (answer === "reply" && Desk.phoneFor(lead, "wa")) { followAsked(lead); Desk.logTap(state, lead, "whatsapp", actor()); save(); }
    pushEvent("message-open", lead, { how: answer });
  },
  log,
});

// ---------- WhatsApp on this PC, followed (lib/wawatch.js, wawatch.ps1) ----------
// The prospect she writes to, calls or opens in WhatsApp itself comes to the top of the list, so
// that the status is changed without looking for anybody. What she does on her phone counts too:
// WhatsApp on this PC shows the same conversations. On unless switched off in the settings.
// Only a time is kept, for the prospects of the list alone: it is neither a contact nor a result.
const followOn = () => config.followChats !== false;
const FOLLOW_START_MS = 20 * 1000 * WaWatch.PACE; // (the notifications that waited come first)
const FOLLOW_TICK_MS = 2000 * WaWatch.PACE;
const FOLLOW_SAYS = { none: "not open on this PC", wait: "starting", nolist: "no conversation list (starting, or logged out)", ok: "followed" };
let follower = null;
let followed = { state: "", count: 0 };
function followSwitch() {
  const wanted = Boolean(followOn() && configured() && (!process.env.CMCG_AGENT_HEADLESS || process.env.CMCG_AGENT_FAKE_WAWATCH));
  if (wanted === Boolean(follower)) return;
  if (follower) { follower.stop(); follower = null; } else follower = WaWatch.follow({ onLook: followLook, log });
  followed = { state: "", count: 0, view: null, who: null, stamp: 0, memory: new Map(), open: null };
}
function followLook(look) {
  const view = WaWatch.parse(look);
  if (view.state !== followed.state) { log(`whatsapp: ${FOLLOW_SAYS[view.state] || view.state}`); changedAt = Date.now(); }
  Object.assign(followed, { view, who: null, state: view.state, count: view.rows.length });
  followTick();
}
// A name says less than a number: « Sara » may be a friend saved in the phone. So: the name WhatsApp shows for
// this prospect (who writes without a number, or learned when the app opened the conversation by the number),
// or a full name; never a first name alone.
const chatNamesOf = (lead) => [lead.waName, state.waNames?.[lead.id], learnedName(lead), fold(lead.name).split(" ").filter((word) => word.length > 1).length > 1 ? lead.name : ""];
// The app has just asked WhatsApp on this PC for a prospect's conversation, by the number: the name shown next,
// when she stays on it, is the one that WhatsApp has for this prospect (a contact saved in the phone, under any
// name). Believed at once when it has a word of the prospect's own name (« Nadia Bac+2 » for Nadia); any other one
// when it is seen twice, for the number may have no WhatsApp, and she may have gone to somebody else.
// It serves to recognise her: a call started by the app never relies on it (state.waNames does).
const LEARN_MS = 30 * 1000;
const nameWords = (name) => fold(name).split(/[^\p{L}]+/u).filter((word) => word.length > 2);
const chatKey = (open) => (open ? open.phone || fold(open.name) : "");
function followAsked(lead) { if (follower) followed.asked = { id: lead.id, at: Date.now(), before: chatKey(followed.view?.open), shown: "", since: 0 }; }
function followLearn(view, now) {
  const asked = followed.asked, shown = view.front ? chatKey(view.open) : "";
  if (!asked) return false;
  const lead = deskLeads().find((item) => item.id === asked.id);
  if (!lead || now - asked.at > LEARN_MS) { followed.asked = null; return false; }
  if (!shown) return false;
  const there = shown === asked.before; // the conversation that was there already: hers, or the new one has not come
  // She has gone to another one, or it is a number (WhatsApp has no name for this prospect): nothing to learn.
  if ((asked.shown && asked.shown !== asked.before && asked.shown !== shown) || (view.open.phone && !there)) { followed.asked = null; return false; }
  if (asked.shown !== shown) { asked.shown = shown; asked.since = now; }
  const own = nameWords([lead.name, lead.waName].join(" "));
  const alike = !view.open.phone && nameWords(view.open.name).some((word) => own.includes(word));
  if ((there && !alike) || now - asked.since < WaWatch.OPEN_MS * (there ? 2 : 1)) return false;
  followed.asked = null;
  const had = state.chatNames?.[lead.id], again = Boolean(had) && fold(had.name) === shown;
  if (again && had.sure) return false;
  state.chatNames = { ...(state.chatNames || {}), [lead.id]: { name: view.open.name, sure: alike || again } };
  followed.who = null;
  return true;
}
// Whom each conversation is: looked up again when WhatsApp's list or the prospects changed.
function followWho() {
  if (followed.who && followed.stamp === changedAt) return followed.who;
  const phones = new Map(), names = new Map();
  for (const lead of deskLeads()) {
    [lead.phone, lead.phone2].forEach((phone) => { if (phone && !phones.has(phone)) phones.set(phone, lead); });
    // (two prospects of the same name: nobody can tell which one it is)
    new Set(chatNamesOf(lead).map(fold).filter(Boolean)).forEach((name) => names.set(name, names.has(name) ? null : lead));
  }
  // (a prospect whom WhatsApp shows by the number is not also the contact of that name)
  const numbered = new Set(followed.view.rows.map((row) => row.phone && phones.get(row.phone)).filter(Boolean));
  const of = (chat) => { const lead = chat ? (chat.phone ? phones.get(chat.phone) : names.get(fold(chat.name))) : null; return lead && (chat.phone || !numbered.has(lead)) ? lead : null; };
  followed.who = { rows: new Map(followed.view.rows.map((row) => [row, of(row)])), open: of(followed.view.open) };
  followed.stamp = changedAt;
  return followed.who;
}
const msIn = (value) => Date.parse(value || "") || 0;
function followTick() {
  const { view, memory } = followed;
  if (!view || view.state !== "ok" || !configured()) return;
  const now = Date.now();
  let noted = followLearn(view, now);
  const who = followWho();
  const known = (row) => { const lead = who.rows.get(row); return lead ? { id: lead.id, last: msIn(Desk.lastExchange(lead).at), unreadSince: msIn(lead.inbox?.at) } : null; };
  for (const one of WaWatch.changes(view.rows, known, memory, now)) {
    const row = view.rows.find((item) => who.rows.get(item)?.id === one.id), lead = who.rows.get(row);
    const at = new Date(one.at).toISOString();
    if (one.what === "missed") { // (Windows did not bring its notification: the list says it all the same)
      knownWrites(lead, { phone: row.phone, title: row.name, body: one.text, at });
      if (lead.inbox) lead.inbox.count = Math.max(lead.inbox.count, row.unread);
      noted = true;
    } else noted = (one.what === "read" ? Desk.readInbox(lead) : Desk.noteChat(lead, { at, exchange: true })) || noted;
  }
  // The conversation she is on, WhatsApp being the window in front.
  const lead = view.front ? who.open : null;
  if (!lead) followed.open = null;
  else {
    if (followed.open?.id !== lead.id) followed.open = { id: lead.id, since: now, noted: 0 };
    const stay = followed.open;
    if (now - stay.since >= WaWatch.OPEN_MS && (!stay.noted || (now - stay.noted >= WaWatch.AGAIN_MS && view.idle < 60))) { stay.noted = now; noted = Desk.noteChat(lead) || noted; }
  }
  if (noted) save({ report: false });
}

// ---------- Calls that come in (phone on the USB cable) ----------
// The app looks at the phone every two seconds. It rings: a window comes over everything, with
// the prospect when the caller is one (by number; a WhatsApp call from a saved contact, by
// name), « Répondre » (Space) and « Refuser ». Taken, on the laptop or on the phone itself:
// the prospect's status window opens (an unknown caller is first added as a prospect).
// Not taken: noted in the prospect's history, who goes to « À rappeler »; an unknown number
// becomes a new prospect. Only what the phone says is written: rang, taken, or not.
// The phone on the cable, looked at every few seconds: the bar says when it is unplugged, and
// when it is back (a cable put back is found by itself; « Reconnecter » restarts the phone tool).
const PHONE_SCAN_MS = Number(process.env.CMCG_AGENT_PHONE_SCAN_MS) || 4000;
let phoneState = "";
let phoneLooking = false;
function phoneIs(found) {
  const next = found.installed === false ? "none" : found.phone || "none";
  if (next !== phoneState) { log(`phone: ${next}`); if (next === "ready") ringNextAt = 0; changedAt = Date.now(); }
  phoneState = next;
  return next;
}
async function scanPhone() {
  if (config.usbCalls !== true) { phoneState = ""; return; }
  if (phoneLooking) return;
  phoneLooking = true;
  try { phoneIs(await Adb.phone(homeDir())); } catch { /* the next look says */ } finally { phoneLooking = false; }
}
const incomingOn = () => config.usbCalls === true && config.incomingAlert !== false;
const RING_SCAN_MS = Math.max(100, Number(process.env.CMCG_AGENT_RING_SCAN_MS) || 2000); // (the variable: tests)
const RING_OFF_MS = 10 * 1000; // no phone answers: looked at less often
let ring = null; // the call that rings or runs: { kind, number, title, leadId, startedAt, taken, refused, quiet, talk, window }
let ringLooking = false;
let ringNextAt = 0;
// The caller as a phone number of the list ("" when the phone gave none, or a name).
function ringNumber(seen) {
  const text = seen.kind === "sim" ? seen.number : /[a-z\u00c0-\u024f\u0600-\u06ff]/i.test(seen.title) ? "" : seen.title;
  const digits = String(text || "").replace(/\D/g, "");
  if (digits.length < 8) return "";
  const check = Desk.phoneCheck(/^0\d{9}$/.test(digits) ? digits : `+${digits}`);
  return check.error ? "" : check.phone;
}
const ringLead = (call) => {
  const lead = call.leadId ? deskLeads().find((item) => item.id === call.leadId) : call.number ? leadByPhone(call.number) : leadByName(call.title);
  return lead || null;
};
const ringChannel = (call) => (call.kind === "whatsapp" ? "wacall" : "call");
const ringWho = (call, lead) => (lead ? lead.name || Desk.phoneLabel(lead) : call.number ? Desk.phoneDisplay(call.number) : call.title || "Numéro masqué");
function ringStart(seen) {
  const number = ringNumber(seen);
  const call = { kind: seen.kind, number, title: number ? "" : String(seen.title || "").slice(0, 80), leadId: "", startedAt: Date.now(), taken: false, refused: false, quiet: 0, talk: 0, window: null };
  const found = ringLead(call);
  // Followed by a colleague on this PC: her window shows the number only, and nothing is written.
  const lead = found && Desk.canSeeLead(found, actor()) ? found : null;
  call.foreign = Boolean(found && !lead);
  call.leadId = lead ? lead.id : "";
  ring = call;
  log(`incoming: a ${call.kind === "whatsapp" ? "WhatsApp" : "normal"} call rings (${lead ? "a prospect of the list" : number ? "a number that is not in the list" : call.title ? "a name that is not in the list" : "no number given"})`);
  pushEvent("incoming", lead, { kind: call.kind, label: ringWho(call, lead), known: Boolean(lead) });
  call.window = alerts.ring({
    kind: call.kind, name: lead ? lead.name || "" : number ? "" : call.title, phone: lead ? Desk.phoneDisplay(number || Desk.phoneFor(lead, call.kind === "whatsapp" ? "wa" : "call")) : Desk.phoneDisplay(number),
    status: lead ? statusWord(lead) : "", formation: lead ? lead.formation || "" : "", known: Boolean(lead), open: path.join(__dirname, "open.vbs"),
  });
  call.window.answer.then((answer) => ringAnswer(call, answer)).catch((error) => log(`incoming: ${error.message}`));
}
// What she answers in the window: the phone does it. Whether the call was really taken is read on the phone.
async function ringAnswer(call, answer) {
  if (ring !== call || call.taken) return;
  const kind = String(answer).split(":")[0];
  if (kind === "call") {
    const result = await Adb.answerCall(homeDir(), call.kind);
    log(`incoming: answer asked from the laptop: ${result.ok ? "the phone took the call" : result.message}`);
    if (!result.ok && ring === call) pushEvent("incoming-problem", ringLead(call), { label: ringWho(call, ringLead(call)), message: result.message || "" });
  } else if (kind === "close") {
    call.refused = true;
    const result = await Adb.declineCall(homeDir(), call.kind);
    log(`incoming: refused from the laptop: ${result.ok ? "the phone cut the call" : result.message}`);
    if (!result.ok) { call.refused = false; if (ring === call) pushEvent("incoming-problem", ringLead(call), { label: ringWho(call, ringLead(call)), message: result.message || "" }); }
  } else if (kind === "hide") log("incoming: window hidden, the phone goes on ringing");
}
// The caller as a prospect: the one of the list, or a new one (an unknown caller). null when
// it cannot be one (no number and no name, a colleague's prospect, a refusal of the list).
function ringProspect(call, note) {
  const known = ringLead(call);
  if (known) return Desk.canSeeLead(known, actor()) ? { lead: known, created: false } : null;
  if (call.foreign || (!call.number && !call.title)) return null;
  try {
    const result = Desk.createProspect(state, {
      ...(call.number ? { phone: call.number } : { waName: call.title, name: call.title }),
      channel: call.kind === "whatsapp" ? "WhatsApp" : "Appel entrant", receivedAt: new Date(call.startedAt).toISOString(), firstMessage: note,
      clientRef: (call.number ? `call:${call.number}` : `wa-name:${fold(call.title)}`).slice(0, 64),
    }, actor());
    return { lead: result.lead, created: result.replay !== true };
  } catch (error) { log(`incoming: the caller was not added (${error.status || "error"})`); return null; }
}
// The phone says the call runs: it was taken (from the window, or on the phone itself).
function ringTaken(call) {
  call.taken = true;
  if (call.window) call.window.close();
  const what = call.kind === "whatsapp" ? "Appel WhatsApp entrant" : "Appel entrant";
  const found = ringProspect(call, `${what} à ${Desk.casaTime(call.startedAt)}`);
  if (found) {
    call.leadId = found.lead.id;
    Desk.logIncoming(state, found.lead, { channel: ringChannel(call), answered: true }, actor());
    save();
  }
  log(`incoming: the call was taken (${found ? (found.created ? "caller added as a prospect" : "a prospect of the list") : "nobody of the list"})`);
  pushEvent("incoming-taken", found ? found.lead : null, { kind: call.kind, label: ringWho(call, found ? found.lead : null), created: Boolean(found && found.created) });
}
// The phone says nothing rings or runs any more.
function ringOver(call) {
  ring = null;
  if (call.window) call.window.close();
  if (call.taken) { log("incoming: the call is over"); pushEvent("incoming-over", ringLead(call), { kind: call.kind }); return; }
  const what = `Appel ${call.kind === "whatsapp" ? "WhatsApp " : ""}${call.refused ? "refusé" : "manqué"}`;
  const found = ringProspect(call, `${what} à ${Desk.casaTime(call.startedAt)}`);
  if (found) {
    // Someone new: a new prospect, with its « appeler maintenant » window. Someone of the list: « À rappeler ».
    Desk.logIncoming(state, found.lead, { channel: ringChannel(call), answered: false, refused: call.refused, callback: !found.created }, actor());
    save();
    if (found.created && Desk.phoneFor(found.lead, "wa")) alerts.offer(found.lead.id);
  }
  log(`incoming: the call was ${call.refused ? "refused" : "missed"} (${found ? (found.created ? "caller added as a new prospect" : "prospect put in the callbacks") : "nobody of the list"})`);
  pushEvent("incoming-missed", found ? found.lead : null, { kind: call.kind, label: ringWho(call, found ? found.lead : null), refused: call.refused, created: Boolean(found && found.created), noNumber: Boolean(found && !Desk.phoneFor(found.lead, "wa")) });
}
// ---------- The call that runs: hang up from the laptop (lib/callbar.js, callbar.ps1) ----------
// A call that runs on the phone (USB cable), whoever started it, or in WhatsApp on this PC when
// the app started it: a small window stays over every program, and Space or its button hangs up.
// live: { where: "phone" | "pc", kind, leadId, label, startedAt, quiet, hanging, bar, hidden }
let live = null;
let lastAsked = { leadId: "", at: 0 }; // the prospect of the last call asked from the app
let liveQuietUntil = 0;                // just hung up: the phone may say "running" a moment longer
const CALL_ASKED_MS = 60 * 1000;       // from the click to the call seen on the phone, at most
function callAsked(lead) { lastAsked = { leadId: lead.id, at: Date.now() }; liveQuietUntil = 0; }
function openBar(call) {
  if (call.bar || call.hidden) return;
  call.bar = CallBar.open(inHerLanguage(CallBar.viewOf({ where: call.where, kind: call.kind, name: call.label, sinceSec: (Date.now() - call.startedAt) / 1000 })), (word) => barSays(call, word));
}
function closeBar(call) { const bar = call.bar; call.bar = null; if (bar) bar.close(); }
function liveStart(where, kind, lead) {
  live = { where, kind, incoming: Boolean(ring), leadId: lead ? lead.id : "", label: lead ? lead.name || Desk.phoneLabel(lead) : "", startedAt: Date.now(), quiet: 0, hanging: false, bar: null, hidden: false, waiting: null };
  log(`call: one runs (${where === "pc" ? "WhatsApp on this PC" : kind === "whatsapp" ? "WhatsApp on the phone" : "SIM"})`);
  openBar(live);
}
function liveOver(call, hung = false) {
  if (live !== call) return;
  live = null;
  closeBar(call);
  if (hung) liveQuietUntil = Date.now() + 5000;
  log(`call: over${hung ? " (hung up from the laptop)" : ""}`);
  if (call.where === "phone" && call.kind === "sim" && !call.leadId && !call.incoming) dialledCall(call).catch((error) => log(`call: ${error.message}`));
  if (call.waiting) call.waiting({ ok: hung, message: hung ? "" : "L'appel était déjà terminé." });
}
// A normal call she dialled on the phone itself: the phone's own list of calls says whom she called.
// A prospect of the list: at the top, « résultat à noter », and the status window waits for her.
async function dialledCall(call) {
  for (const pause of [RING_SCAN_MS * 0.6, RING_SCAN_MS * 1.5]) { // (the phone writes the call a moment after its end)
    await new Promise((done) => setTimeout(done, pause));
    const last = await Adb.lastCall(homeDir());
    if (!last) { log("call: made on the phone; its list of calls cannot be read"); return; }
    if (last.kind !== "out" || last.agoMs > Date.now() - call.startedAt + 20 * 1000) continue;
    const check = Desk.phoneCheck(last.number);
    const found = check.error ? null : leadByPhone(check.phone);
    const lead = found && Desk.canSeeLead(found, actor()) ? found : null; // (a colleague's: nothing is written in her name)
    log(`call: made on the phone (${lead ? "to a prospect of the list" : "to nobody of the list"})`);
    if (!lead) return;
    Desk.logTap(state, lead, "dialled", actor());
    save();
    pushEvent("call-dialled", lead);
    return;
  }
}
// What the window says: she hangs up (phone), or what it did itself (WhatsApp on this PC).
function barSays(call, word) {
  if (live !== call) return;
  if (word.startsWith("hang:")) { hangUp(word.slice(5)).catch((error) => log(`call: ${error.message}`)); return; }
  if (word === "hung") { if (!call.waiting) pushEvent("call-hung", deskLeads().find((item) => item.id === call.leadId)); liveOver(call, true); }
  else if (word === "failed") {
    const message = "L'appel n'a pas pu être raccroché d'ici : raccrochez dans la fenêtre d'appel de WhatsApp.";
    log("call: not hung up (WhatsApp's red button was not found, or the call goes on)");
    if (call.waiting) { const give = call.waiting; call.waiting = null; give({ ok: false, message }); } else pushEvent("call-problem", null, { message });
  } else if (word === "over") liveOver(call);
  else if (word === "hide") { call.hidden = true; closeBar(call); if (call.where === "pc") liveOver(call); }
  else if (word === "gone") { call.bar = null; call.hidden = true; if (call.where === "pc") liveOver(call); } // no window: the app's own button is left
}
// Hangs up the call that runs. from: "space" | "click" (the window), or "app" (the page, which says the result itself).
async function hangUp(from) {
  const call = live;
  if (call && call.where === "pc") {
    if (call.waiting || !call.bar) return { ok: false, message: "Raccrochez dans la fenêtre d'appel de WhatsApp." };
    return new Promise((resolve) => {
      const give = (result) => { clearTimeout(guard); call.waiting = null; resolve(result); };
      const guard = setTimeout(() => give({ ok: false, message: "WhatsApp n'a pas répondu : raccrochez dans sa fenêtre d'appel." }), 9000);
      call.waiting = give;
      call.bar.tell("hang");
    });
  }
  if (call && call.hanging) return { ok: false, message: "On raccroche déjà…" };
  if (call) call.hanging = true;
  try {
    let result = await Adb.hangUp(homeDir());
    if (!result.ok && !call && config.usbCalls !== true) result = { ok: false, message: "Raccrochez dans la fenêtre d'appel de WhatsApp." }; // PC mode: no call of the phone
    log(`usb hangup (${from}): ${result.ok ? `ended (${result.call || "call"})` : result.message || "nothing to end"}`);
    if (result.ok && call) { if (from !== "app") pushEvent("call-hung", deskLeads().find((item) => item.id === call.leadId)); liveOver(call, true); }
    if (!result.ok && live === call && call) { if (call.bar) call.bar.tell("failed"); if (from !== "app") pushEvent("call-problem", null, { message: result.message || "" }); }
    return result;
  } finally { if (call) call.hanging = false; }
}
// WhatsApp on this PC: only when its call window was seen (the window that can be hung up).
function pcCallStarted(lead, result) {
  if (result.called !== true || result.callWindow !== true) return;
  if (live) liveOver(live);
  liveStart("pc", "whatsapp", lead);
}
// What the phone says, at each look. While another call rings, its own window has the keys.
const liveShown = () => (live ? { where: live.where, kind: live.kind, leadId: live.leadId, label: live.label, forMs: Date.now() - live.startedAt } : null);
function livePhone(seen) {
  if (live && live.where === "pc") return;
  if (seen.off) { if (live) liveOver(live); return; }
  if (ring && !ring.taken) { if (live) closeBar(live); return; }
  if (seen.state === "talking") {
    if (live) { live.quiet = 0; openBar(live); return; }
    if (Date.now() < liveQuietUntil) return;
    const id = ring ? ring.leadId : Date.now() - lastAsked.at < CALL_ASKED_MS ? lastAsked.leadId : "";
    liveStart("phone", seen.kind, deskLeads().find((item) => item.id === id) || null);
  } else if (live && !seen.state) { live.quiet += 1; if (live.quiet >= 2) liveOver(live); }
}
async function scanRing() {
  if (ringLooking || Date.now() < ringNextAt) return;
  if (!incomingOn() || !configured()) { if (ring) { const call = ring; ring = null; if (call.window) call.window.close(); } }
  if (config.usbCalls !== true || !configured()) { if (live && live.where === "phone") liveOver(live); return; }
  ringLooking = true;
  try {
    const seen = await Adb.incoming(homeDir());
    if (incomingOn()) ringSeen(seen);
    else if (seen.off) ringNextAt = Date.now() + RING_OFF_MS;
    livePhone(seen);
  } catch (error) { log(`incoming: ${error.message}`); }
  finally { ringLooking = false; }
}
function ringSeen(seen) {
  const call = ring;
  // The phone no longer answers (unplugged): nothing can be said of that call, and nothing is written.
  if (seen.off) { ringNextAt = Date.now() + RING_OFF_MS; if (call) { ring = null; if (call.window) call.window.close(); log("incoming: the phone no longer answers, the call is left as it is"); } return; }
  if (!call) { if (seen.state === "ringing") ringStart(seen); return; }
  if (seen.state === "ringing") { call.quiet = 0; call.talk = 0; return; }
  if (seen.state === "talking") {
    call.quiet = 0;
    call.talk += 1;
    // A normal call: the phone says so itself. WhatsApp: seen twice, its call may linger a moment after it was cut.
    if (!call.taken && !call.refused && (seen.kind === "sim" || call.talk >= 2)) ringTaken(call);
    return;
  }
  call.quiet += 1;
  if (call.quiet >= 2) ringOver(call);
}

// ---------- WhatsApp listener ----------
// Somebody of the list writes. Every message is saved: she comes to the top of the list, with
// the number of messages nobody has opened. The events and the windows are for a prospect who
// comes back (lib/desk recordRecontact), not for each line of a conversation under way.
function knownWrites(lead, message) {
  const before = Date.parse(Desk.lastExchange(lead).at || "") || 0;
  const coded = Desk.setAdCode(state, lead, Capture.extractCode(message.body, codes()), actor(), { capture: "listener" });
  const result = Desk.recordRecontact(state, lead, { at: message.at, message: message.body, capture: "listener" }, actor());
  if (result.recorded || coded || result.heard) save({ report: Boolean(result.recorded || coded) });
  if (result.fresh) { // an old discussion who writes now: a new prospect, with its window
    const numbered = Boolean(Desk.phoneFor(lead, "wa"));
    pushEvent("new", lead, { code: lead.adCode || "", ...(numbered ? {} : { noNumber: true }) });
    hear(message, numbered ? "new" : "new-name", lead);
    if (numbered) alerts.offer(lead.id);
    log("listener: an old discussion writes again: a new prospect");
    return;
  }
  if (result.recorded) {
    const at = Date.parse(message.at) || Date.now();
    const shown = messages.offer(lead.id, { intro: Boolean(lead.introReplyAt && lead.introReplyAt === lead.lastRecontactAt), quietMs: before ? at - before : 0 });
    pushEvent("recontact", lead, { window: shown });
  }
  hear(message, result.recorded ? "recontact" : "known", lead);
}
const listener = new Listener({
  appPattern: process.env.CMCG_AGENT_TEST_APP ? new RegExp(process.env.CMCG_AGENT_TEST_APP, "i") : null,
  getCursor: () => state.listener.cursor || null,
  setCursor: (cursor) => { state.listener.cursor = cursor; },
  log,
  onMessage: (message) => {
    if (!configured()) return;
    if (message.phone) {
      const existing = leadByPhone(message.phone);
      if (existing) { knownWrites(existing, message); return; }
      const result = Desk.createProspect(state, {
        phone: message.phone, channel: "WhatsApp", adCode: Capture.extractCode(message.body, codes()),
        receivedAt: message.at, firstMessage: message.body, capture: "listener", clientRef: `wa:${message.phone}`,
      }, actor());
      save();
      pushEvent("new", result.lead, { code: result.lead.adCode || "" });
      hear(message, "new", result.lead);
      alerts.offer(result.lead.id);
      log("listener: new WhatsApp prospect captured");
      return;
    }
    // Saved contact (a name in the title, no number): only an exact match with one
    // prospect. Otherwise it is listed so the agent can add it with its number.
    const byName = leadByName(message.title);
    if (byName) { knownWrites(byName, message); return; }
    // A name, no number, and nobody of that name in the list: someone who writes without
    // showing her number (a WhatsApp user name), or a contact saved in the phone. She becomes
    // a prospect under that name; the agent asks for the number and types it in « Téléphone ».
    // No « appeler maintenant » window: there is nothing to dial yet.
    try {
      const result = Desk.createProspect(state, {
        waName: message.title, name: message.title, channel: "WhatsApp", adCode: Capture.extractCode(message.body, codes()),
        receivedAt: message.at, firstMessage: message.body, capture: "listener", clientRef: `wa-name:${fold(message.title)}`.slice(0, 80),
      }, actor());
      save();
      pushEvent("new", result.lead, { code: result.lead.adCode || "", noNumber: true });
      hear(message, "new-name", result.lead);
      log("listener: new WhatsApp prospect captured (a name, no number yet)");
    } catch (error) { // (a name already followed by someone else, …): listed, as before
      hear(message, "saved");
      pushEvent("saved", null, { label: message.title });
      log(`listener: name-only message not added (${error.status || "error"})`);
    }
  },
});
let listenerPaused = Boolean(state.listener.paused);
// Persist the cursor now and then even when nothing new was captured.
setInterval(() => { if (configured()) { try { store.writeData(state); } catch {} } }, 5 * 60 * 1000).unref();

// ---------- Counts report to the CRM (one per agent of this PC) ----------
function health() {
  return { ...listener.status, listener: listenerPaused ? "paused" : listener.status.listener, lastSweepAt: state.meta.lastSweepAt || "" };
}
function currentReport(agentId = activeAgentId()) { return Report.buildReport(state, { codes: codes(), health: health(), agentId }); }
async function sendReport() {
  if (!configured() || reportStatus.sending) return reportStatus;
  reportStatus.sending = true;
  reportStatus.lastAttemptAt = new Date().toISOString();
  try {
    for (const agent of laptopAgents()) await Crm.sendReport(config.crmUrl, config.key, { agentId: agent.id, ...currentReport(agent.id) });
    reportStatus.lastSentAt = new Date().toISOString();
    reportStatus.lastError = "";
    reportStatus.revoked = false;
    state.meta.lastReportAt = reportStatus.lastSentAt;
  } catch (error) {
    reportStatus.lastError = error.message;
    reportStatus.revoked = error.status === 401;
    log(`report: ${error.message}`);
  } finally {
    reportStatus.sending = false;
  }
  return reportStatus;
}
function scheduleReport(delayMs = 20000) {
  clearTimeout(reportTimer);
  reportTimer = setTimeout(() => { sendReport().catch(() => {}); }, delayMs);
  reportTimer.unref?.();
}

// ---------- Detailed sync: every prospect, RDV and reminder copied to the CRM ----------
const syncStatus = { lastSyncAt: state.meta.lastSyncAt || "", lastAttemptAt: "", lastError: "", running: false, sent: 0 };
function laptopId() {
  if (!config.laptopId) { config.laptopId = crypto.randomUUID(); store.writeConfig(config); }
  return config.laptopId;
}
async function runSync({ full = false } = {}) {
  if (!configured() || syncStatus.running) return syncStatus;
  syncStatus.running = true;
  syncStatus.lastAttemptAt = new Date().toISOString();
  // Once a day everything is sent again (repairs a copy lost or a clock put back).
  const everything = full || !state.meta.fullSyncAt || Date.now() - Date.parse(state.meta.fullSyncAt) > 24 * 3600 * 1000;
  // What changes while sending carries a later date: it goes with the next sync.
  const startedAt = new Date(Date.now() - 1).toISOString();
  try {
    let sent = 0;
    for (const part of Sync.batches(state, { since: everything ? "" : state.meta.syncedUpTo || "" })) {
      await Crm.sendSync(config.crmUrl, config.key, { version: 1, laptopId: laptopId(), laptopName: os.hostname().slice(0, 60), app: Report.APP_VERSION, ...part });
      sent += part.leads.length;
    }
    state.meta.syncedUpTo = startedAt;
    state.meta.lastSyncAt = new Date().toISOString();
    if (everything) state.meta.fullSyncAt = state.meta.lastSyncAt;
    Object.assign(syncStatus, { lastSyncAt: state.meta.lastSyncAt, lastError: "", sent });
    store.writeData(state);
  } catch (error) {
    syncStatus.lastError = error.message;
    if (error.status === 401) reportStatus.revoked = true;
    log(`sync: ${error.message}`);
  } finally {
    syncStatus.running = false;
  }
  return syncStatus;
}
function scheduleSync(delayMs = Math.max(1, Number(config.syncEveryMinutes || 10)) * 60 * 1000) {
  setTimeout(() => { runSync().catch(() => {}).finally(() => scheduleSync()); }, delayMs).unref();
}
// ---------- Backups outside the app (Documents\CMCG Agent - Sauvegardes) ----------
const backupStatus = { dir: Backup.exportDir(), lastAt: state.meta.exportAt || "", lastError: "" };
function writeDailyBackup({ force = false } = {}) {
  if (!deskLeads().length && !force) return backupStatus;
  // Today's files are rewritten when something changed since the last time.
  if (!force && backupStatus.lastAt && String(state.meta.updatedAt || "") <= backupStatus.lastAt && state.meta.exportDay === Desk.casaDay(Date.now())) return backupStatus;
  try {
    const at = new Date().toISOString();
    Backup.writeDaily(state, { dir: backupStatus.dir, day: Desk.casaDay(Date.now()), csv: Desk.prospectsCsv(state, deskLeads()) });
    state.meta.exportAt = at;
    state.meta.exportDay = Desk.casaDay(Date.now());
    Object.assign(backupStatus, { lastAt: at, lastError: "" });
    store.writeData(state);
  } catch (error) {
    backupStatus.lastError = error.message;
    log(`sauvegarde du jour : ${error.message}`);
  }
  return backupStatus;
}
// Puts prospects back (file or CRM): adds what is missing, never deletes. The next
// sync then sends everything again, so the CRM has it all too.
function restoreFrom(data, from) {
  const result = Backup.merge(state, data);
  Desk.normalizeDesk(state);
  applyConfig(); // a course list from the backup
  delete state.meta.fullSyncAt;
  save({ report: false });
  writeDailyBackup({ force: true });
  log(`restauration (${from}) : ${result.leads.added} ajoutés, ${result.leads.updated} mis à jour, ${result.leads.kept} déjà là`);
  scheduleSync(2000);
  return result;
}
async function restoreFromCrm() {
  if (!configured()) { const error = new Error("Application non connectée au CRM."); error.status = 409; throw error; }
  return restoreFrom(await Crm.fetchRestore(config.crmUrl, config.key), "CRM");
}

// Connects this PC with a key the CRM accepted (setup screen or key file).
async function connectTo(crmUrl, key, fresh, adminLogin) {
  const sameCrm = config.crmUrl === crmUrl && config.agent?.id === fresh.agent.id;
  config = {
    ...(config.adminLogin ? { adminLogin: config.adminLogin } : {}), ...(config.laptopId ? { laptopId: config.laptopId } : {}),
    // What was chosen on this PC stays through a new connection: phone or PC, the windows that are on or off.
    ...Object.fromEntries(["usbCalls", "usbMessages", "newLeadAlert", "callbackAlert", "incomingAlert"].filter((name) => config[name] !== undefined).map((name) => [name, config[name]])),
    crmUrl, key, agent: fresh.agent, codes: fresh.codes || [], programs: fresh.programs || [], desk: fresh.desk || {},
    reportEveryMinutes: fresh.reportEveryMinutes || 5, syncEveryMinutes: fresh.syncEveryMinutes || 10, configAt: new Date().toISOString(),
  };
  if (adminLogin && !config.adminLogin) config.adminLogin = adminLogin;
  if (!sameCrm) { delete state.meta.syncedUpTo; delete state.meta.fullSyncAt; } // another CRM: the next sync sends everything
  store.writeConfig(config);
  applyConfig();
  save({ report: false });
  if (!listenerPaused) listener.start();
  // A PC without prospects (new or reinstalled) takes back what this key's laptops
  // sent to the CRM: a lost PC or account costs nothing.
  if (!deskLeads().length) {
    try { const result = await restoreFromCrm(); if (result.leads.added) log(`${result.leads.added} prospect(s) récupéré(s) depuis le CRM`); }
    catch (error) { log(`récupération depuis le CRM : ${error.message}`); }
  }
  await sendReport();
  runSync().catch(() => {});
}
// The key file shipped in the agent's own zip (cmcg-agent-cle.txt, copied here by
// install.ps1): the PC connects by itself, nobody types the key. Once connected the
// file is deleted (the key then lives only in config.json, like a typed one).
const KEY_FILE = path.join(store.dir, "cmcg-agent-cle.txt");
function readKeyFile() {
  let text = "";
  try { text = fs.readFileSync(KEY_FILE, "utf8"); } catch { return null; }
  const get = (name) => (text.match(new RegExp(`^\\s*${name}\\s*[=:]\\s*(\\S+)`, "mi")) || [])[1] || "";
  const [salt, hash] = get("ADMIN").split(":");
  return {
    crmUrl: get("CRM"), key: get("CLE"),
    adminLogin: /^[a-f0-9]{32}$/.test(salt || "") && /^[a-f0-9]{64}$/.test(hash || "") ? { salt, hash } : null,
  };
}
let autoConnecting = false;
async function autoConnect() {
  if (autoConnecting) return;
  if (configured()) { try { fs.unlinkSync(KEY_FILE); } catch {} return; }
  const file = readKeyFile();
  if (!file?.crmUrl || !file.key) return;
  autoConnecting = true;
  try {
    const crmUrl = Crm.baseUrl(file.crmUrl);
    const fresh = await Crm.fetchConfig(crmUrl, file.key);
    if (configured()) return; // connected by hand meanwhile
    await connectTo(crmUrl, file.key, fresh, file.adminLogin);
    try { fs.unlinkSync(KEY_FILE); } catch {}
    log(`connecté automatiquement au CRM avec la clé de ${fresh.agent.name}`);
  } catch (error) {
    log(`connexion automatique : ${error.status === 401 ? "clé refusée par le CRM (invalide ou révoquée)" : error.message}`);
  } finally {
    autoConnecting = false;
  }
}
async function refreshConfig() {
  if (!configured()) return;
  try {
    const fresh = await Crm.fetchConfig(config.crmUrl, config.key);
    if (fresh.agent?.id && fresh.agent.id !== config.agent.id) return; // a key for another agent: ignore
    config = { ...config, agent: fresh.agent, codes: fresh.codes || [], programs: fresh.programs || [], desk: fresh.desk || {}, reportEveryMinutes: fresh.reportEveryMinutes || 5, syncEveryMinutes: fresh.syncEveryMinutes || 10, configAt: new Date().toISOString() };
    store.writeConfig(config);
    applyConfig();
  } catch (error) {
    if (error.status === 401) reportStatus.revoked = true;
  }
}

// ---------- HTTP ----------
function send(res, status, body, headers = {}) {
  const isBuffer = Buffer.isBuffer(body);
  res.writeHead(status, {
    "Content-Type": isBuffer ? headers["Content-Type"] : "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
    ...headers,
  });
  res.end(isBuffer ? body : JSON.stringify(body));
}
const STATIC = {
  "/": [path.join(PUBLIC, "index.html"), "text/html; charset=utf-8"],
  "/agent.js": [path.join(PUBLIC, "agent.js"), "text/javascript; charset=utf-8"],
  "/agent.css": [path.join(PUBLIC, "agent.css"), "text/css; charset=utf-8"],
  "/desk-messages.js": [path.join(ROOT, "public", "desk-messages.js"), "text/javascript; charset=utf-8"],
  "/desk-ar.js": [path.join(ROOT, "public", "desk-ar.js"), "text/javascript; charset=utf-8"],
  "/desk-ar-words.js": [path.join(ROOT, "public", "desk-ar-words.js"), "text/javascript; charset=utf-8"],
  "/theme.js": [path.join(ROOT, "public", "theme.js"), "text/javascript; charset=utf-8"],
  "/cmcg-logo.png": [path.join(ROOT, "public", "cmcg-logo.png"), "image/png"],
  "/desk-ui.js": [path.join(ROOT, "public", "desk-ui.js"), "text/javascript; charset=utf-8"],
  "/desk.css": [path.join(ROOT, "public", "desk.css"), "text/css; charset=utf-8"],
  "/styles.css": [path.join(ROOT, "public", "styles.css"), "text/css; charset=utf-8"],
};
// The version of the page (its files' dates): an open window running older code
// reloads itself (agent.js), so an update never needs a manual F5.
const BOOT = Date.now().toString(36);
function pageBuild() {
  let newest = 0;
  Object.values(STATIC).forEach(([file]) => { try { newest = Math.max(newest, fs.statSync(file).mtimeMs); } catch { /* missing: 404 */ } });
  return `${BOOT}.${Math.round(newest).toString(36)}`;
}
// Only this laptop's pages may use the app: the Host must be ours (no DNS
// rebinding) and writes need the custom header plus a same-origin Origin (CSRF).
const hostOk = (req) => [`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(String(req.headers.host || ""));
function csrfOk(req) {
  if (req.headers["x-cmcg-desk"] !== "1") return false;
  const origin = req.headers.origin;
  if (!origin || origin === "null") return !origin;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => { size += chunk.length; if (size > limit) { reject(Object.assign(new Error("Requête trop grande"), { status: 413 })); req.destroy(); } else chunks.push(chunk); });
    req.on("end", () => { const text = Buffer.concat(chunks).toString("utf8"); if (!text) return resolve({}); try { resolve(JSON.parse(text)); } catch { reject(Object.assign(new Error("Requête invalide"), { status: 400 })); } });
    req.on("error", reject);
  });
}

function classify(candidate) {
  const lead = candidate.phone ? leadByPhone(candidate.phone) : leadByName(candidate.name);
  // youWrote: she opened WhatsApp on this prospect from the app in the last 24 h, so
  // the chat may be on top of the list because of her own message, not his.
  const youWrote = Boolean(lead?.lastWhatsappAt) && Date.now() - Date.parse(lead.lastWhatsappAt) < 24 * 3600 * 1000;
  const summary = lead ? { id: lead.id, name: lead.name || "", phoneDisplay: Desk.phoneDisplay(lead.phone), status: lead.status, stage: Desk.stageOf(lead), createdAt: lead.createdAt, youWrote } : null;
  if (lead) return { ...candidate, kind: "existing", lead: summary, byName: !candidate.phone };
  if (!candidate.phone) return { ...candidate, kind: "name-only" };
  const check = Desk.phoneCheck(candidate.phone);
  if (check.error) return { ...candidate, kind: "doubtful", warning: check.error };
  const foreign = /étranger/i.test(check.warning || "");
  return { ...candidate, phone: check.phone, phoneDisplay: Desk.phoneDisplay(check.phone), kind: check.warning && !foreign ? "doubtful" : "new", warning: check.warning || "" };
}

// ---------- Logins ----------
// Agents create their own access (the CRM links the username to their agent); the
// admin login (username "admin", set when this PC was connected) opens any account
// of this PC. Passwords are stored as scrypt hashes on this PC only.
const sessions = new Auth.Sessions();
const guard = new Auth.Guard();
const sessionOf = (req) => sessions.get(Auth.tokenOf(req));
const publicUser = (session) => ({ username: session.username, name: session.name, role: session.role, agentId: session.agentId, agentName: agentNameOf(session.agentId) });
const accountOf = (agentId) => state.accounts.find((account) => account.agentId === agentId) || null;
// The agent of the app key, still without an access of her own: the first person to
// create one can say "it's me" and get her prospects.
const canClaim = () => Boolean(config.agent?.id) && !accountOf(config.agent.id);
function startSession(res, data, status = 200, extra = {}) {
  const token = sessions.create(data);
  return send(res, status, { user: publicUser(data), ...extra }, { "Set-Cookie": Auth.cookieFor(token) });
}
async function handleAuth(req, res, url) {
  const method = req.method;
  const sub = url.pathname.slice("/api/auth".length);
  const session = sessionOf(req);
  if (method === "GET" && sub === "/me") {
    return send(res, 200, {
      configured: configured(), needAdmin: configured() && !config.adminLogin, user: session ? publicUser(session) : null,
      keyAgent: configured() ? { name: config.agent.name || "Agent" } : null, canClaim: configured() && canClaim(),
    });
  }
  if (method === "GET" && sub === "/accounts") {
    if (session?.role !== "admin") return send(res, 403, { error: "Réservé à l'administrateur." });
    const leads = (agentId) => state.crmLeads.filter((lead) => lead.desk && lead.agentId === agentId).length;
    return send(res, 200, {
      accounts: laptopAgents().map((agent) => {
        const account = accountOf(agent.id);
        return { agentId: agent.id, name: agent.name, username: account?.username || "", lastLoginAt: account?.lastLoginAt || "", keyAgent: agent.id === config.agent?.id, leads: leads(agent.id) };
      }),
    });
  }
  if (method !== "POST") return send(res, 404, { error: "Route inconnue" });
  const body = await readBody(req, 64 * 1024);
  if (sub === "/logout") {
    sessions.drop(Auth.tokenOf(req));
    return send(res, 200, { ok: true }, { "Set-Cookie": Auth.clearCookie() });
  }
  if (!configured()) return send(res, 409, { error: "Connectez d'abord l'application au CRM.", setup: true });
  if (sub === "/login") {
    const username = Auth.cleanUsername(body.username);
    if (guard.blocked(username)) return send(res, 429, { error: "Trop d'essais : réessayez dans une minute." });
    if (username === Auth.ADMIN) {
      if (!config.adminLogin || !(await Auth.verifyPassword(body.password, config.adminLogin))) { guard.fail(username); return send(res, 401, { error: "Nom d'utilisateur ou mot de passe incorrect." }); }
      guard.success(username);
      log("login: admin");
      return startSession(res, { role: "admin", username, name: "Admin", agentId: activeAgentId() });
    }
    const account = state.accounts.find((item) => item.username === username && item.active !== false);
    if (!account || !(await Auth.verifyPassword(body.password, account))) { guard.fail(username); return send(res, 401, { error: "Nom d'utilisateur ou mot de passe incorrect." }); }
    guard.success(username);
    account.lastLoginAt = new Date().toISOString();
    state.meta.activeAgentId = account.agentId;
    save({ report: false });
    return startSession(res, { role: "agent", username, name: account.name, agentId: account.agentId });
  }
  if (sub === "/register") {
    const username = Auth.cleanUsername(body.username);
    const problem = Auth.usernameError(username) || Auth.passwordError(body.password);
    if (problem) return send(res, 400, { error: problem });
    if (state.accounts.some((account) => account.username === username)) return send(res, 409, { error: "Ce nom d'utilisateur existe déjà sur ce PC : connectez-vous." });
    const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 60);
    let linked;
    try {
      linked = await Crm.registerAgent(config.crmUrl, config.key, { username, name, claim: body.claim === true && canClaim() });
    } catch (error) {
      if (error.status === 401) reportStatus.revoked = true;
      const known = [400, 401, 403].includes(error.status);
      return send(res, known ? error.status : 502, { error: known ? error.message : `CRM injoignable : il faut Internet pour créer un accès (${error.message}).` });
    }
    const agent = linked.agent || {};
    if (!agent.id) return send(res, 502, { error: "Réponse du CRM incomplète." });
    const other = accountOf(agent.id);
    if (other) return send(res, 409, { error: `Cet agent a déjà un accès sur ce PC (« ${other.username} ») : connectez-vous avec.` });
    const now = new Date().toISOString();
    state.accounts.push({ username, name: agent.name || name || username, agentId: agent.id, ...(await Auth.hashPassword(body.password)), createdAt: now, lastLoginAt: now });
    state.meta.activeAgentId = agent.id;
    applyConfig();
    save({ report: false });
    log(`register: ${username} (${linked.linked || "linked"})`);
    return startSession(res, { role: "agent", username, name: agent.name || name || username, agentId: agent.id }, 201, { linked: linked.linked || "" });
  }
  // An app connected before logins existed: the first visit chooses the admin password.
  if (sub === "/admin-init") {
    if (config.adminLogin) return send(res, 409, { error: "Le mot de passe admin existe déjà." });
    const problem = Auth.passwordError(body.password);
    if (problem) return send(res, 400, { error: problem });
    config = { ...config, adminLogin: await Auth.hashPassword(body.password) };
    store.writeConfig(config);
    return startSession(res, { role: "admin", username: Auth.ADMIN, name: "Admin", agentId: activeAgentId() });
  }
  if (session?.role !== "admin") return send(res, 403, { error: "Réservé à l'administrateur." });
  if (sub === "/open") {
    const agentId = String(body.agentId || "");
    if (!laptopAgents().some((agent) => agent.id === agentId)) return send(res, 404, { error: "Compte introuvable sur ce PC." });
    session.agentId = agentId;
    return send(res, 200, { user: publicUser(session) });
  }
  if (sub === "/reset") {
    const account = state.accounts.find((item) => item.username === Auth.cleanUsername(body.username));
    if (!account) return send(res, 404, { error: "Compte introuvable sur ce PC." });
    const problem = Auth.passwordError(body.password);
    if (problem) return send(res, 400, { error: problem });
    Object.assign(account, await Auth.hashPassword(body.password));
    sessions.dropWhere((item) => item.username === account.username);
    save({ report: false });
    return send(res, 200, { ok: true });
  }
  if (sub === "/admin-password") {
    if (!(await Auth.verifyPassword(body.current, config.adminLogin))) return send(res, 401, { error: "Mot de passe actuel incorrect." });
    const problem = Auth.passwordError(body.next);
    if (problem) return send(res, 400, { error: problem });
    config = { ...config, adminLogin: await Auth.hashPassword(body.next) };
    store.writeConfig(config);
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: "Route inconnue" });
}

async function handleDesk(req, res, url, session) {
  if (!configured()) return send(res, 409, { error: "Connectez d'abord l'application au CRM.", setup: true });
  const method = req.method;
  const sub = url.pathname.slice("/api/desk".length);
  const who = actorFor(session);
  const view = (lead) => Desk.leadDetail(state, lead, who);
  try {
    if (method === "GET" && sub === "/data") {
      const payload = Desk.deskPayload(state, who);
      payload.me = { ...payload.me, local: true };
      return send(res, 200, payload);
    }
    if (method === "GET" && sub === "/duplicates") {
      const phone = String(url.searchParams.get("phone") || "").slice(0, 40);
      return send(res, 200, { check: Desk.phoneCheck(phone), duplicates: Desk.findDuplicates(state, phone, { actor: who, excludeId: String(url.searchParams.get("exclude") || "") }) });
    }
    if (method === "GET") {
      const match = sub.match(/^\/leads\/([\w-]{1,80})$/);
      if (match) return send(res, 200, view(Desk.leadForActor(state, match[1], who)));
      return send(res, 404, { error: "Route inconnue" });
    }
    const body = await readBody(req);
    if (sub === "/leads") {
      const result = Desk.createProspect(state, { ...body, capture: body.capture || "manual" }, who);
      if (!result.replay) save();
      return send(res, result.replay ? 200 : 201, { ...view(result.lead), warning: result.warning || "", info: result.info || "", suggestion: result.suggestion || null, replay: Boolean(result.replay) });
    }
    if (sub === "/import") {
      const report = Desk.importPaperRows(state, String(body.text || "").slice(0, 200000), who, { dryRun: body.dryRun === true });
      if (!body.dryRun && report.created) save();
      return send(res, 200, report);
    }
    if (sub === "/notices/read") {
      const ids = new Set(Array.isArray(body.ids) ? body.ids.map(String) : []);
      Desk.noticesFor(state, who).forEach((notice) => { if ((!ids.size || ids.has(notice.id)) && !notice.readAt) notice.readAt = new Date().toISOString(); });
      save({ report: false });
      return send(res, 200, { ok: true });
    }
    // « Marquer comme lu » : the messages she saw on the page (at: the last one it showed; a newer one stays unread).
    if (sub === "/read") {
      const read = (Array.isArray(body.items) ? body.items : []).slice(0, 500).filter((item) => { const lead = mine(item?.id, who); return lead && Desk.readInbox(lead, String(item.at || "").slice(0, 40)); }).length;
      if (read) save({ report: false });
      return send(res, 200, { ok: true, read });
    }
    const leadMatch = sub.match(/^\/leads\/([\w-]{1,80})(?:\/(action|interest|tap))?$/);
    if (leadMatch) {
      const lead = Desk.leadForActor(state, leadMatch[1], who);
      const kind = leadMatch[2] || "";
      let result = null;
      if (method === "PATCH" && !kind) result = Desk.editProspect(state, lead, body, who);
      else if (method === "POST" && kind === "action") result = Desk.applyAction(state, lead, body, who);
      else if (method === "POST" && kind === "interest") result = Desk.addInterest(state, lead, body, who);
      else if (method === "POST" && kind === "tap") result = Desk.logTap(state, lead, String(body.channel || ""), who, { template: String(body.template || ""), label: String(body.label || "") });
      if (!result) return send(res, 404, { error: "Route inconnue" });
      if (kind === "tap" && body.pc === true && body.channel === "whatsapp" && Desk.phoneFor(lead, "wa")) followAsked(lead); // (opened on this PC, not on the phone)
      save();
      return send(res, 200, { ...view(result.joined ? result.lead : lead), info: result.info || "", suggestion: result.suggestion || null, fitCheck: result.fit || null, changed: result.changed || [], ...(result.joined ? { removedId: result.removedId } : {}) });
    }
    const taskMatch = sub.match(/^\/tasks\/([\w-]{1,80})$/);
    if (taskMatch && method === "POST") {
      const task = state.deskTasks.find((item) => item.id === taskMatch[1]);
      if (!task) return send(res, 404, { error: "Tâche introuvable" });
      const result = Desk.updateTask(state, task, body, who);
      save();
      return send(res, 200, { task: result.task, ...view(result.lead) });
    }
    const apptMatch = sub.match(/^\/appointments\/([\w-]{1,80})$/);
    if (apptMatch && method === "POST") {
      const appt = state.deskAppointments.find((item) => item.id === apptMatch[1]);
      if (!appt) return send(res, 404, { error: "RDV introuvable" });
      const result = Desk.updateAppointment(state, appt, body, who);
      save();
      return send(res, 200, { appointment: result.appointment, ...view(result.lead) });
    }
    return send(res, 404, { error: "Route inconnue" });
  } catch (error) {
    if (error instanceof Desk.DeskError) return send(res, error.status, { error: error.message, ...error.extra });
    if (error.status) return send(res, error.status, { error: error.message });
    throw error;
  }
}

// Logged-out callers reach only the status (and the first connection of the PC).
function publicStatus() {
  return { configured: configured(), login: configured(), needAdmin: configured() && !config.adminLogin, adminSet: Boolean(config.adminLogin), version: Report.APP_VERSION, build: pageBuild() };
}
async function handleAgent(req, res, url, session) {
  const method = req.method;
  const who = actorFor(session);
  const pathName = url.pathname;
  if (method === "GET" && pathName === "/api/agent/status") {
    const since = String(url.searchParams.get("since") || "");
    if (url.searchParams.get("busy") === "1") { if (pageBusy.until < Date.now()) pageBusy.since = Date.now(); pageBusy.until = Date.now() + 12 * 1000; }
    else pageBusy.until = 0;
    return send(res, 200, {
      configured: configured(),
      agent: config.agent || null,
      user: publicUser(session),
      sync: { lastSyncAt: syncStatus.lastSyncAt, lastAttemptAt: syncStatus.lastAttemptAt, lastError: syncStatus.lastError, running: syncStatus.running, pending: Sync.changedSince(state, state.meta.syncedUpTo || "").length, everyMinutes: Number(config.syncEveryMinutes || 10) },
      crmHost: config.crmUrl ? new URL(config.crmUrl).host : "",
      codes: codes().length,
      listener: { ...health(), paused: listenerPaused },
      report: { lastSentAt: reportStatus.lastSentAt, lastAttemptAt: reportStatus.lastAttemptAt, lastError: reportStatus.lastError, revoked: reportStatus.revoked },
      changedAt,
      events: events.filter((event) => !since || event.id > since),
      version: Report.APP_VERSION,
      build: pageBuild(),
      dataDir: store.dir,
      backup: { dir: backupStatus.dir, lastAt: backupStatus.lastAt, lastError: backupStatus.lastError },
      media: Media.list(mediaDir()),
      mediaDir: mediaDir(),
      locationVideo: Media.videoInfo(state.locationVideo),
      heard: heard.slice(-30).reverse(),
      seen: listener.seen,
      captureArea: Boolean(Winshot.cleanArea(state.capture.area)),
      lang: langOf(),
      usbCalls: config.usbCalls === true,
      phone: config.usbCalls === true ? phoneState : "", // "ready" | "none" | "unauthorized" | "several" ("" : not looked at yet, or PC mode)
      usbMessages: config.usbMessages !== false, // with the phone on: messages leave through it too, unless switched back to WhatsApp on this PC
      alert: { on: alertOn(), ...alerts.status(), sound: alertSound(), stats: alertStats(), ranking: alertBoard(), callback: { on: callbackOn() }, incoming: { on: config.incomingAlert !== false, ringing: Boolean(ring) }, message: { on: messageOn() } },
      follow: { on: followOn(), state: followed.state, count: followed.count },
    });
  }
  if (method === "GET" && pathName === "/api/agent/report-preview") {
    if (!configured()) return send(res, 409, { error: "Application non connectée." });
    return send(res, 200, currentReport(who.agentId));
  }
  if (method === "GET" && pathName === "/api/capture/imports") return send(res, 200, { imports: Desk.importsFor(state, who) });
  // Updates come from the project's GitHub releases, never from the CRM server (lib/update.js).
  if (method === "GET" && pathName === "/api/agent/update") {
    const { note, ...found } = await Update.check();
    if (found.error) log(`update check: ${found.error}`);
    return send(res, 200, found);
  }
  if (method === "POST" && pathName === "/api/agent/update/install") {
    save({ report: false }); // everything on disk before the installer stops this server
    const result = await Update.install(homeDir());
    log(`update install: ${result.ok ? `version ${result.version} handed to its installer` : result.error}`);
    return send(res, result.ok ? 200 : 409, result);
  }
  if (method === "GET" && pathName === "/api/agent/backup") {
    // Every account of this PC is in it: admin only, and without the password hashes.
    if (session?.role !== "admin") return send(res, 403, { error: "La sauvegarde complète est réservée à l'administrateur." });
    const body = Buffer.from(JSON.stringify({ ...state, accounts: state.accounts.map(({ salt, hash, ...account }) => account) }, null, 1));
    return send(res, 200, body, { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="cmcg-agent-sauvegarde-${Desk.casaDay(Date.now())}.json"` });
  }
  if (method === "GET" && pathName === "/api/agent/reminders") {
    if (!configured()) return send(res, 200, { reminders: [] });
    scanCallbacks(); // a callback whose time has come has its own window
    const found = Desk.collectReminders(state, Date.now(), { agentId: who.agentId });
    if (found.length) save({ report: false });
    const jobs = found.filter((job) => !(job.kind === "due" && callbackWindowFor(job.taskId)));
    return send(res, 200, { reminders: jobs.map((job) => ({ title: job.title, body: job.body, leadId: job.leadId, kind: job.kind })) });
  }
  if (method === "POST" && pathName === "/api/agent/media") { // raw file bytes, not JSON
    const item = await Media.addFromRequest(Media.ensureFolder(mediaDir()), req, { name: url.searchParams.get("name") });
    return send(res, 200, { item, media: Media.list(mediaDir()) });
  }
  const body = await readBody(req);
  if (method === "POST" && ["/api/agent/restore/crm", "/api/agent/restore/file", "/api/agent/backups/now", "/api/agent/backups/open"].includes(pathName)) {
    if (session?.role !== "admin") return send(res, 403, { error: "Réservé à l'administrateur." });
    if (pathName === "/api/agent/backups/now") {
      const status = writeDailyBackup({ force: true });
      return status.lastError ? send(res, 500, { error: status.lastError }) : send(res, 200, status);
    }
    if (pathName === "/api/agent/backups/open") {
      fs.mkdirSync(backupStatus.dir, { recursive: true });
      if (!process.env.CMCG_AGENT_HEADLESS && process.platform === "win32") spawn("explorer.exe", [backupStatus.dir], { detached: true, stdio: "ignore" }).unref();
      return send(res, 200, { dir: backupStatus.dir });
    }
    try {
      const result = pathName.endsWith("/crm") ? await restoreFromCrm() : restoreFrom(body.data, "fichier");
      return send(res, 200, result);
    } catch (error) {
      return send(res, error.status === 401 ? 401 : error.status || 502, { error: error.status === 401 ? "Clé refusée par le CRM." : error.message });
    }
  }
  // The course list of the Formation field: anyone signed in on this PC can change it.
  if (pathName === "/api/agent/courses") {
    const crmNames = (Array.isArray(config.programs) ? config.programs : []).map((program) => program.name).filter(Boolean);
    const view = () => ({ courses: coursesOf(), defaults: DEFAULT_COURSES, crm: crmNames });
    if (method === "GET") return send(res, 200, view());
    if (method === "POST") {
      const courses = body.reset ? DEFAULT_COURSES.slice() : cleanCourses(body.courses);
      if (!courses.length) return send(res, 400, { error: "Keep at least one course." });
      state.meta.courses = courses;
      applyConfig();
      save({ report: false });
      return send(res, 200, view());
    }
    return send(res, 405, { error: "Method not allowed." });
  }
  // The level list of the Niveau / Étude field: same rule as the courses.
  if (pathName === "/api/agent/levels") {
    const crmLevels = () => Desk.normalizeConfig(config.desk || {}).levels;
    const view = () => ({ levels: Desk.configOf(state).levels, defaults: crmLevels(), fixed: Desk.NO_LEVEL });
    if (method === "GET") return send(res, 200, view());
    if (method === "POST") {
      if (body.reset) delete state.meta.levels;
      else {
        if (!cleanCourses(body.levels).length) return send(res, 400, { error: "Keep at least one level." });
        state.meta.levels = cleanLevels(body.levels);
      }
      applyConfig();
      save({ report: false });
      return send(res, 200, view());
    }
    return send(res, 405, { error: "Method not allowed." });
  }
  // The agents' own statuses (status window, « Mes statuts »): anyone signed in on this PC.
  if (pathName === "/api/agent/statuses") {
    const view = () => ({ statuses: Desk.configOf(state).customStatuses });
    if (method === "GET") return send(res, 200, view());
    if (method === "POST") {
      const list = (Array.isArray(body.statuses) ? body.statuses : []).map((item) => ({
        id: /^st_[a-z0-9]{6,16}$/.test(String(item?.id || "")) ? item.id : `st_${crypto.randomBytes(5).toString("hex")}`,
        label: item?.label, days: item?.days,
      }));
      if (list.some((item) => !String(item.label ?? "").trim())) return send(res, 400, { error: "Give every status a name." });
      const statuses = Desk.normalizeConfig({ customStatuses: list }).customStatuses;
      if (statuses.length < list.length) return send(res, 400, { error: list.length > 30 ? "30 statuses at most." : "Two statuses have the same name." });
      state.meta.statuses = statuses;
      applyConfig();
      save({ report: false });
      return send(res, 200, view());
    }
    return send(res, 405, { error: "Method not allowed." });
  }
  // Each agent's own quick messages, kept on this PC (and in its backups).
  if (pathName === "/api/agent/quick" || pathName.startsWith("/api/agent/quick/")) {
    if (!who.agentId) return send(res, 409, { error: "Ouvrez d'abord le compte d'un agent." });
    if (!Array.isArray(state.quickMessages)) state.quickMessages = [];
    // Her own order (hers and the centre's messages), as she arranged them in « Messages
    // rapides ». A message she has not placed yet comes after, by name.
    if (!state.quickOrder || typeof state.quickOrder !== "object" || Array.isArray(state.quickOrder)) state.quickOrder = {};
    const order = () => (Array.isArray(state.quickOrder[who.agentId]) ? state.quickOrder[who.agentId] : []);
    const mine = () => {
      const rank = new Map(order().map((id, index) => [id, index]));
      const at = (item) => (rank.has(item.id) ? rank.get(item.id) : Number.MAX_SAFE_INTEGER);
      return state.quickMessages.filter((item) => item.agentId === who.agentId).sort((a, b) => (at(a) - at(b)) || String(a.label).localeCompare(String(b.label), "fr"));
    };
    const answer = () => ({ messages: mine(), order: order() });
    const line = (value, max) => String(value ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim().slice(0, max);
    if (method === "GET" && pathName === "/api/agent/quick") return send(res, 200, answer());
    if (method === "POST" && pathName === "/api/agent/quick/order") {
      if (!Array.isArray(body.ids)) return send(res, 400, { error: "Ordre illisible." });
      state.quickOrder[who.agentId] = [...new Set(body.ids.map((id) => String(id ?? "")).filter((id) => /^[\w-]{1,80}$/.test(id)))].slice(0, 200);
      save({ report: false });
      return send(res, 200, answer());
    }
    if (method === "POST" && pathName === "/api/agent/quick") {
      const label = line(body.label, 60).replace(/\n/g, " ");
      const text = line(body.text, 2000);
      const files = (Array.isArray(body.files) ? body.files : []).map((name) => line(name, 120).replace(/[\\/:*?"<>|\n]/g, "")).filter(Boolean).slice(0, 5);
      if (!label || (!text && !files.length)) return send(res, 400, { error: "Donnez un nom au message, et un texte ou un fichier." });
      const at = new Date().toISOString();
      const existing = body.id ? state.quickMessages.find((item) => item.id === String(body.id) && item.agentId === who.agentId) : null;
      if (body.id && !existing) return send(res, 404, { error: "Message introuvable." });
      if (!existing && mine().length >= 50) return send(res, 400, { error: "50 messages au plus par agent." });
      if (existing) Object.assign(existing, { label, text, files, updatedAt: at });
      else state.quickMessages.push({ id: `qm_${crypto.randomBytes(6).toString("hex")}`, agentId: who.agentId, label, text, files, createdAt: at, updatedAt: at });
      save({ report: false });
      return send(res, 200, answer());
    }
    const quickMatch = pathName.match(/^\/api\/agent\/quick\/(qm_[a-f0-9]{12})$/);
    if (method === "DELETE" && quickMatch) {
      const before = state.quickMessages.length;
      state.quickMessages = state.quickMessages.filter((item) => !(item.id === quickMatch[1] && item.agentId === who.agentId));
      if (state.quickMessages.length === before) return send(res, 404, { error: "Message introuvable." });
      if (order().includes(quickMatch[1])) state.quickOrder[who.agentId] = order().filter((id) => id !== quickMatch[1]);
      save({ report: false });
      return send(res, 200, answer());
    }
    return send(res, 404, { error: "Route inconnue" });
  }
  const mediaMatch = pathName.match(/^\/api\/agent\/media\/(m_[a-f0-9]{10})$/);
  if (mediaMatch && method === "DELETE") {
    Media.remove(mediaDir(), mediaMatch[1]);
    return send(res, 200, { media: Media.list(mediaDir()) });
  }
  if (method === "POST" && pathName === "/api/agent/media/clipboard") return send(res, 200, { items: await Media.toClipboard(mediaDir(), body.ids) });
  if (method === "POST" && pathName === "/api/agent/media/open") { Media.openFolder(Media.ensureFolder(mediaDir())); return send(res, 200, { ok: true }); }
  // The location video: one file of this PC, linked by its path (typed, or chosen in Windows' own window).
  if (method === "POST" && pathName === "/api/agent/location-video") {
    let chosen = body.path;
    if (body.pick === true) {
      chosen = await Media.pickVideo(state.locationVideo ? path.dirname(state.locationVideo) : mediaDir());
      if (!chosen) return send(res, 200, { cancelled: true, locationVideo: Media.videoInfo(state.locationVideo) });
    }
    state.locationVideo = Media.linkVideo(chosen);
    save({ report: false });
    log(`location video: ${state.locationVideo ? "linked" : "unlinked"}`);
    return send(res, 200, { locationVideo: Media.videoInfo(state.locationVideo) });
  }
  if (method === "POST" && pathName === "/api/agent/media/folder") {
    state.mediaDir = Media.ensureFolder(String(body.path || "").trim());
    save({ report: false });
    return send(res, 200, { mediaDir: state.mediaDir, media: Media.list(state.mediaDir) });
  }
  // A saved contact heard by the listener: the agent types the number once.
  const heardMatch = pathName.match(/^\/api\/agent\/heard\/(h[a-z0-9]{1,20})\/add$/);
  if (heardMatch && method === "POST") {
    if (!configured()) return send(res, 409, { error: "Connectez d'abord l'application au CRM." });
    const item = heard.find((entry) => entry.id === heardMatch[1]);
    if (!item) return send(res, 404, { error: "Message trop ancien : ajoutez le prospect à la main." });
    const phone = Desk.phoneCheck(body.phone);
    if (!phone.phone || phone.error) return send(res, 400, { error: phone.error || "Numéro invalide." });
    // Already a prospect under her WhatsApp name: the number goes on that file (never a second one).
    const named = item.leadId ? mine(item.leadId, who) : null;
    if (named && !Desk.phoneFor(named, "wa")) {
      const result = Desk.editProspect(state, named, { phone: body.phone, rev: named.rev }, who);
      item.outcome = "added";
      item.leadId = result.lead.id;
      save();
      return send(res, 200, { leadId: result.lead.id, existing: result.joined === true });
    }
    const existing = leadByPhone(phone.phone);
    if (existing) {
      if (item.code) Desk.setAdCode(state, existing, item.code, who, { capture: "listener" });
      const done = Desk.recordRecontact(state, existing, { at: item.at, message: item.preview, capture: "listener" }, who);
      item.outcome = done.recorded ? "recontact" : "known";
      item.leadId = existing.id;
      save();
      return send(res, 200, { leadId: existing.id, existing: true });
    }
    const result = Desk.createProspect(state, {
      phone: phone.phone, name: item.who, channel: "WhatsApp", adCode: item.code, receivedAt: item.at, firstMessage: item.preview,
      capture: "listener", clientRef: `wa:${phone.phone}`,
    }, who);
    item.outcome = "added";
    item.leadId = result.lead.id;
    save();
    return send(res, 200, { leadId: result.lead.id, existing: false });
  }
  // « Nouveau prospect : appeler maintenant » : on or off for this PC, and a try of the window
  // (the try calls nobody, whatever is answered).
  if (method === "POST" && pathName === "/api/agent/alert") {
    config.newLeadAlert = body.on === true;
    store.writeConfig(config);
    changedAt = Date.now();
    log(`new prospect window: ${alertOn() ? "on" : "off"}`);
    return send(res, 200, { on: alertOn() });
  }
  // Its sound: the app's own, one sound file of this PC (chosen in Windows' own window, or its path), or none.
  if (method === "POST" && pathName === "/api/agent/alert/sound") {
    let chosen = body.none === true ? Alert.NO_SOUND : body.builtin === true ? "" : body.path;
    if (body.pick === true) {
      const linked = Alert.soundInfo(state.alertSound);
      chosen = await Media.pickFile({ startDir: linked.kind === "file" ? path.dirname(linked.path) : "", title: "CMCG Agent - choose the sound of a new lead", label: "Sounds", exts: Alert.SOUND_EXTS });
      if (!chosen) return send(res, 200, { cancelled: true, sound: alertSound() });
    }
    state.alertSound = Alert.linkSound(chosen);
    save({ report: false });
    log(`new prospect window: sound ${alertSound().kind}`);
    return send(res, 200, { sound: alertSound() });
  }
  // « C'est l'heure de rappeler » : on or off for this PC, and a try of the window (it calls nobody and moves no callback).
  if (method === "POST" && pathName === "/api/agent/alert/callback") {
    config.callbackAlert = body.on === true;
    store.writeConfig(config);
    changedAt = Date.now();
    log(`callback window: ${callbackOn() ? "on" : "off"}`);
    return send(res, 200, { on: callbackOn() });
  }
  // « Vous a réécrit » : on or off for this PC, and a try of the window (nothing is opened, nobody is called).
  if (method === "POST" && pathName === "/api/agent/alert/message") {
    config.messageAlert = body.on === true;
    store.writeConfig(config);
    changedAt = Date.now();
    log(`message window: ${messageOn() ? "on" : "off"}`);
    return send(res, 200, { on: messageOn() });
  }
  if (method === "POST" && pathName === "/api/agent/alert/message/test") {
    const answer = await messages.test({ name: "Prospect d'essai", phone: "06 00 00 00 00", number: "212600000000", status: "Intéressé", formation: "", message: "Bonjour, je suis toujours intéressé. Vous avez encore une place ?", quietMs: 12 * 24 * 3600 * 1000 });
    log(`message window: test (${answer})`);
    return send(res, 200, { answer });
  }
  // WhatsApp on this PC followed, or not.
  if (method === "POST" && pathName === "/api/agent/follow") {
    config.followChats = body.on === true;
    store.writeConfig(config);
    changedAt = Date.now();
    log(`whatsapp: following ${followOn() ? "on" : "off"}`);
    followSwitch();
    return send(res, 200, { on: followOn() });
  }
  // « Appel entrant » : on or off for this PC (it needs the phone on the USB cable), and a try of the window (nothing is answered).
  if (method === "POST" && pathName === "/api/agent/alert/incoming") {
    config.incomingAlert = body.on === true;
    store.writeConfig(config);
    changedAt = Date.now();
    log(`incoming call window: ${config.incomingAlert !== false ? "on" : "off"}`);
    return send(res, 200, { on: config.incomingAlert !== false });
  }
  if (method === "POST" && pathName === "/api/agent/alert/incoming/test") {
    const answer = await alerts.test({ kind: "sim", name: "Prospect d'essai", phone: "06 00 00 00 00", status: "À rappeler", formation: "", known: true, open: path.join(__dirname, "open.vbs") }, "incoming");
    log(`incoming call window: test (${answer})`);
    return send(res, 200, { answer });
  }
  if (method === "POST" && pathName === "/api/agent/alert/callback/test") {
    const at = Date.now() - 20 * 1000;
    const answer = await alerts.test({ name: "Prospect d'essai", phone: "06 00 00 00 00", code: "", formation: "", dueAt: new Date(at).toISOString(), time: Desk.casaTime(at),
      note: "Rappeler à cette heure : il veut les prix", usb: config.usbCalls === true, channel: "whatsapp", alt: config.usbCalls === true }, "callback");
    return send(res, 200, { answer });
  }
  if (method === "POST" && pathName === "/api/agent/alert/test") {
    const answer = await alerts.test({ name: "Prospect d'essai", phone: "06 00 00 00 00", code: "", message: "Bonjour, je voudrais des informations sur vos formations.", at: new Date().toISOString(), usb: config.usbCalls === true });
    return send(res, 200, { answer });
  }
  // Calls through the phone on the USB cable (lib/adb.js): the PC dials, the phone talks.
  if (method === "GET" && pathName === "/api/agent/usb") return send(res, 200, { on: config.usbCalls === true, ...(await Adb.status(homeDir())) });
  if (method === "POST" && pathName === "/api/agent/usb") {
    if (body.on === true) { const ready = await Adb.setup(homeDir()); if (!ready.ok) return send(res, 409, { error: ready.error }); }
    config.usbCalls = body.on === true;
    store.writeConfig(config);
    changedAt = Date.now();
    const found = await Adb.status(homeDir());
    if (config.usbCalls) phoneIs(found); else phoneState = "";
    log(`mode: ${config.usbCalls ? "phone (USB cable)" : "this PC"}`);
    return send(res, 200, { on: config.usbCalls, ...found });
  }
  if (method === "POST" && pathName === "/api/agent/usb/reconnect") {
    if (config.usbCalls !== true) return send(res, 409, { error: "Le mode Téléphone n'est pas activé." });
    const found = await Adb.reconnect(homeDir());
    return send(res, 200, { phone: phoneIs(found) });
  }
  // Messages (texts, files, the message of an RDV) through the phone too, or through WhatsApp on this PC.
  if (method === "POST" && pathName === "/api/agent/usb/messages") {
    config.usbMessages = body.on === true;
    store.writeConfig(config);
    changedAt = Date.now();
    log(`messages: ${config.usbMessages ? "through the phone" : "through WhatsApp on this PC"}`);
    return send(res, 200, { on: config.usbMessages });
  }
  if (method === "POST" && pathName === "/api/agent/usb/hangup") {
    return send(res, 200, await hangUp("app"));
  }
  if (method === "POST" && pathName === "/api/agent/lang") {
    const lang = body.lang === "ar" ? "ar" : "fr";
    const agentId = activeAgentId();
    if (!state.langs || typeof state.langs !== "object" || Array.isArray(state.langs)) state.langs = {};
    if (agentId && agentId !== "__proto__") { state.langs[agentId] = lang; save({ report: false }); }
    return send(res, 200, { lang });
  }
  // Asked every second and a half by the page: is there a call that Space would hang up?
  if (method === "GET" && pathName === "/api/agent/call") return send(res, 200, { call: liveShown() });
  // The phone's own position, or a voice message it records, sent in WhatsApp by the
  // phone itself. Noted in the prospect's history only when WhatsApp took it.
  if (method === "POST" && (pathName === "/api/agent/usb/location" || pathName === "/api/agent/usb/voice")) {
    const lead = mine(body.leadId, who);
    if (!lead) return send(res, 404, { error: "Prospect introuvable." });
    if (lead.doNotContact) return send(res, 409, { error: "Ce prospect ne veut plus être contacté." });
    const number = numberOf(res, lead, "wa");
    if (!number) return;
    if (pathName.endsWith("/location")) {
      const result = await Adb.sendLocation(homeDir(), number);
      if (result.sent) { Desk.logTap(state, lead, "whatsapp", who, { template: "position" }); save({ report: true }); }
      log(`usb location: ${result.sent ? "sent by the phone" : result.message || "not sent"}`);
      return send(res, 200, { ...result, ...(result.sent ? Desk.leadDetail(state, lead, who) : {}) });
    }
    const action = ["start", "pause", "resume", "send", "cancel"].includes(body.action) ? body.action : "";
    if (!action) return send(res, 400, { error: "Action inconnue." });
    const result = await Adb.voice(homeDir(), number, action);
    // The recording belongs to the prospect it was started for, whatever window asks to send it.
    if (action === "start" && result.state === "recording") usbVoiceLead = lead.id;
    const owner = (result.state === "sent" && usbVoiceLead && mine(usbVoiceLead, who)) || lead;
    if (result.state === "sent") { Desk.logTap(state, owner, "whatsapp", who, { template: "vocal" }); save({ report: true }); }
    if (result.state === "sent" || result.state === "none") usbVoiceLead = "";
    log(`usb voice ${action}: ${result.ok ? result.state : result.message}${result.ok && result.message ? " (not done)" : ""}`);
    return send(res, 200, { ...result, ...(result.state === "sent" ? Desk.leadDetail(state, owner, who) : {}) });
  }
  if (method === "POST" && pathName === "/api/agent/usb/call") {
    const lead = mine(body.leadId, who);
    if (!lead) return send(res, 404, { error: "Prospect introuvable." });
    if (lead.doNotContact) return send(res, 409, { error: "Ce prospect ne veut plus être contacté." });
    // A WhatsApp call goes to her WhatsApp number, a normal call to her call number.
    const number = numberOf(res, lead, body.whatsapp === true ? "wa" : "call");
    if (!number) return;
    callAsked(lead);
    const result = body.whatsapp === true ? await Adb.openWhatsApp(homeDir(), number) : await Adb.dial(homeDir(), number);
    log(`usb ${body.whatsapp === true ? "whatsapp" : "call"}: ${result.ok ? "sent to the phone" : result.message}`);
    return send(res, 200, result);
  }
  // « Discussion »: the chat on the phone's screen, and nothing else (the agent reads and writes there).
  if (method === "POST" && pathName === "/api/agent/usb/chat") {
    const lead = mine(body.leadId, who);
    if (!lead) return send(res, 404, { error: "Prospect introuvable." });
    if (lead.doNotContact) return send(res, 409, { error: "Ce prospect ne veut plus être contacté." });
    const number = numberOf(res, lead, "wa");
    if (!number) return;
    const result = await Adb.openChat(homeDir(), number);
    log(`usb chat: ${result.ok ? "opened on the phone" : result.message}`);
    return send(res, 200, result);
  }
  // One-click WhatsApp call: the number comes from the local lead, never from the page.
  if (method === "POST" && pathName === "/api/agent/wacall") {
    const lead = mine(body.leadId, who);
    if (!lead) return send(res, 404, { error: "Prospect introuvable." });
    if (lead.doNotContact) return send(res, 409, { error: "Ce prospect ne veut plus être contacté." });
    // A contact saved in WhatsApp under another name: the chat name seen when the
    // app first recognised it is kept on this laptop (never reported), for next time.
    const number = numberOf(res, lead, "wa");
    if (!number) return;
    state.waNames = state.waNames || {};
    const { chat, ...result } = await WaCall.callWhatsApp({ phone: number, name: lead.name, known: state.waNames[lead.id] || "", dryRun: body.test === true });
    if (chat && (result.called || result.confirmed) && state.waNames[lead.id] !== chat) { state.waNames[lead.id] = chat; save({ report: false }); }
    if (body.test !== true) pcCallStarted(lead, result);
    log(`wacall: ${result.called ? `called (${result.verified})` : `not called (${result.reason}${result.verified ? `, ${result.verified}` : ""})`}`);
    return send(res, 200, result);
  }
  // The ad's "Ref:" of a prospect whose message came while this PC was off (no
  // notification): the app opens the chat, checks on screen that it is this prospect
  // and reads the chat. Nothing is clicked or typed; only the code is kept.
  if (method === "POST" && pathName === "/api/agent/waread") {
    const lead = mine(body.leadId, who);
    if (!lead) return send(res, 404, { error: "Prospect introuvable." });
    if (lead.adCode) return send(res, 200, { code: lead.adCode, applied: false, message: `Ce prospect a déjà le code pub ${lead.adCode}.` });
    if (!Desk.phoneFor(lead, "wa")) return send(res, 200, { code: "", applied: false, message: Desk.NO_NUMBER });
    state.waNames = state.waNames || {};
    const { chat, lines, ...result } = await WaCall.readChat({ phone: Desk.phoneFor(lead, "wa"), name: lead.name, known: state.waNames[lead.id] || "" });
    const code = result.read ? Capture.refCode(lines.join("\n"), codes(), { ocr: true }) : "";
    const applied = Boolean(code) && Desk.setAdCode(state, lead, code, who, { capture: "chat" });
    const learned = result.read && chat && state.waNames[lead.id] !== chat;
    if (learned) state.waNames[lead.id] = chat;
    if (applied || learned) save({ report: applied });
    log(`waread: ${result.read ? (code ? "ref read" : "no ref") : `not read (${result.reason})`}`);
    if (!result.read) return send(res, 200, { code: "", applied: false, message: result.message });
    if (!code) return send(res, 200, { code: "", applied: false, message: "Aucune « Ref: » visible dans la discussion. Le premier message doit être à l'écran dans WhatsApp : faites défiler jusqu'à lui, puis recommencez." });
    return send(res, 200, { code, applied, known: codes().some((item) => String(item.code || "").toUpperCase() === code) });
  }
  // The RDV confirmation, sent by the app itself in WhatsApp: the text, then the
  // centre's files. The number comes from the local lead; the chat is verified on
  // screen before any key is pressed (wacall.ps1 -Send).
  // A message (text, files of the media folder, location video) through WhatsApp on this PC
  // (/wasend) or through the phone on the USB cable (/usb/message): same checks, same history.
  if (method === "POST" && (pathName === "/api/agent/wasend" || pathName === "/api/agent/usb/message")) {
    const byPhone = pathName === "/api/agent/usb/message";
    const lead = mine(body.leadId, who);
    if (!lead) return send(res, 404, { error: "Prospect introuvable." });
    if (lead.doNotContact) return send(res, 409, { error: "Ce prospect ne veut plus être contacté." });
    const number = numberOf(res, lead, "wa");
    if (!number) return;
    const ids = Array.isArray(body.fileIds) ? body.fileIds.slice(0, 5).map(String) : [];
    const items = ids.length ? Media.resolve(mediaDir(), ids) : [];
    const big = items.find((item) => item.tooBig);
    if (big) return send(res, 413, { error: `« ${big.name} » dépasse 100 Mo : WhatsApp le refusera.` });
    // « Vidéo de localisation »: the file linked on this PC, after the others. Not linked
    // or gone: nothing leaves at all (a text that announces a video without it is worse).
    const paths = items.map((item) => item.path);
    if (body.locationVideo === true) {
      const video = Media.videoToSend(state.locationVideo);
      if (!paths.some((file) => file.toLowerCase() === video.path.toLowerCase())) paths.push(video.path);
    }
    if (byPhone) {
      // The files stay on this PC: each is copied to the phone over the cable and shared to
      // this prospect's chat by WhatsApp itself. Nothing is picked in the phone's gallery.
      if (!String(body.text || "").trim() && !paths.length) return send(res, 400, { error: "Rien à envoyer." });
      const result = await Adb.sendMessage(homeDir(), number, { text: String(body.text || ""), files: paths });
      if (result.sent) Desk.logTap(state, lead, "whatsapp", who, { template: String(body.template || ""), label: String(body.label || ""), auto: { text: result.text, files: result.files, filesSeen: result.filesSeen, via: "phone" } });
      save({ report: result.sent === true });
      log(`usb message: ${result.sent ? `sent by the phone (text ${result.text}, files ${result.files}/${paths.length})${result.message ? `, then stopped at ${result.stage || "?"}` : ""}` : `not sent (${result.message || "?"})`}`);
      return send(res, 200, { ...result, verified: "phone", ...(result.sent ? Desk.leadDetail(state, lead, who) : {}) });
    }
    state.waNames = state.waNames || {};
    const { chat, ...result } = await WaCall.sendWhatsApp({
      phone: number, name: lead.name, known: state.waNames[lead.id] || "", text: String(body.text || ""),
      files: paths, dryRun: body.test === true,
    });
    if (chat && (result.sent || result.confirmed)) state.waNames[lead.id] = chat;
    if (result.sent) Desk.logTap(state, lead, "whatsapp", who, { template: String(body.template || ""), label: String(body.label || ""), auto: { text: result.text, files: result.files, filesSeen: result.filesSeen } });
    save({ report: result.sent });
    log(`wasend: ${result.sent ? `sent (${result.verified}, text ${result.text}${result.text && !result.textSeen ? " unconfirmed" : ""}, files ${result.files}${result.files && !result.filesSeen ? " unconfirmed" : ""}${result.reason ? `, then ${result.reason}` : ""})` : `not sent (${result.reason})`}${result.stage ? ` at ${result.stage}` : ""}${result.front ? `, in front: ${result.front}` : ""}${result.regained ? `, brought back ${result.regained}x` : ""}`);
    return send(res, 200, { ...result, ...(result.sent ? Desk.leadDetail(state, lead, who) : {}) });
  }
  if (method === "POST" && pathName === "/api/agent/setup") {
    // Once connected, only the admin may connect this PC again (another CRM or key).
    if (configured() && session?.role !== "admin") return send(res, 403, { error: "Seul l'administrateur peut reconnecter ce PC." });
    // The first connection also chooses the admin password of this PC.
    const firstAdmin = !config.adminLogin;
    if (firstAdmin) { const problem = Auth.passwordError(body.adminPassword); if (problem) return send(res, 400, { error: `Mot de passe admin : ${problem.replace(/^Mot de passe : /, "")}`, field: "adminPassword" }); }
    const crmUrl = Crm.baseUrl(body.crmUrl);
    const key = String(body.key || "").trim();
    if (!key) return send(res, 400, { error: "Collez la clé de l'application (donnée par l'administrateur)." });
    let fresh;
    try { fresh = await Crm.fetchConfig(crmUrl, key); } catch (error) {
      return send(res, error.status === 401 ? 401 : 502, { error: error.status === 401 ? "Clé refusée par le CRM (invalide ou révoquée)." : `CRM injoignable : ${error.message}` });
    }
    if (config.agent?.id && fresh.agent.id !== config.agent.id && deskLeads().length) {
      return send(res, 409, { error: `Cette clé appartient à ${fresh.agent.name}, mais ce PC contient les prospects de ${config.agent.name}. Utilisez la clé de ${config.agent.name}.` });
    }
    await connectTo(crmUrl, key, fresh, firstAdmin ? await Auth.hashPassword(body.adminPassword) : null);
    // Another CRM or key: its ranking, asked now.
    Object.assign(rankingStatus, { rows: [], day: "", at: "", error: "", crm: null, retryAt: 0 });
    scheduleRanking(0);
    const payload = { ok: true, agent: config.agent, report: reportStatus };
    // Whoever connected this PC is its admin in this window.
    if (!session) return startSession(res, { role: "admin", username: Auth.ADMIN, name: "Admin", agentId: activeAgentId() }, 200, payload);
    return send(res, 200, payload);
  }
  if (method === "POST" && pathName === "/api/agent/sync") {
    await refreshConfig();
    rankingStatus.retryAt = 0; // asked by hand: the ranking too, even from a CRM that did not have it a moment ago
    scheduleRanking(0);
    const report = await sendReport();
    return send(res, 200, { report, sync: await runSync() });
  }
  if (method === "POST" && pathName === "/api/agent/listener") {
    listenerPaused = body.paused === true;
    state.listener.paused = listenerPaused;
    if (listenerPaused) listener.stop(); else if (configured()) listener.start();
    save();
    return send(res, 200, { paused: listenerPaused });
  }
  if (method === "POST" && pathName === "/api/capture/ocr") {
    if (!configured()) return send(res, 409, { error: "Connectez d'abord l'application au CRM." });
    const ocr = await runOcr(body.image);
    const candidates = Capture.parseChatList(ocr, codes(), Date.now()).map(classify);
    return send(res, 200, { candidates, lines: ocr.lines.length });
  }
  // Built-in capture: reads the WhatsApp window itself. Without a saved frame (or
  // with full: true) it returns the whole window once so the agent can draw it.
  if (method === "POST" && pathName === "/api/capture/window") {
    if (!configured()) return send(res, 409, { error: "Connectez d'abord l'application au CRM." });
    const area = body.full === true ? null : Winshot.cleanArea(state.capture.area);
    let shot;
    try { shot = await Winshot.captureWindow({ area, full: !area }); } catch (error) { return send(res, 422, { error: error.message }); }
    try {
      const info = { title: shot.title, width: shot.width, height: shot.height, minimized: shot.minimized === true, area: Winshot.cleanArea(state.capture.area) };
      if (!area || !shot.crop) return send(res, 200, { ...info, needArea: true, image: shot.full ? Winshot.dataUrl(shot.full) : "" });
      const ocr = Winshot.scaleOcr(await runOcrFile(shot.crop), shot.scale);
      const candidates = Capture.parseChatList(ocr, codes(), Date.now()).map(classify);
      return send(res, 200, { ...info, crop: Winshot.dataUrl(shot.crop), candidates, lines: ocr.lines.length });
    } finally {
      shot.cleanup();
    }
  }
  if (method === "POST" && pathName === "/api/capture/area") {
    const area = Winshot.cleanArea(body);
    if (!area) return send(res, 400, { error: "Cadre invalide : tracez un rectangle autour de la liste des discussions." });
    state.capture.area = { ...area, savedAt: new Date().toISOString() };
    save({ report: false });
    return send(res, 200, { area });
  }
  // Old WhatsApp lists (Business labels "RDV", "Paid"): see Desk.importWhatsAppList.
  if (method === "POST" && pathName === "/api/capture/import") {
    if (!configured()) return send(res, 409, { error: "Connectez d'abord l'application au CRM." });
    const dryRun = body.dryRun === true;
    const report = Desk.importWhatsAppList(state, body, who, { dryRun });
    if (!dryRun) { save(); pushEvent("import", null, { kind: report.kind, label: report.label, created: report.created, tagged: report.tagged }); }
    return send(res, 200, report);
  }
  const undoMatch = pathName.match(/^\/api\/capture\/imports\/([\w-]+)\/undo$/);
  if (method === "POST" && undoMatch) {
    const result = Desk.undoImport(state, undoMatch[1], who);
    save();
    return send(res, 200, result);
  }
  // Names shown by WhatsApp -> numbers, from the phone's contacts file. The file is
  // read here in memory and dropped: only the numbers of these names go back.
  if (method === "POST" && pathName === "/api/capture/contacts") {
    const contacts = Contacts.parseContacts(String(body.text || ""));
    if (!contacts.length) return send(res, 400, { error: "Aucun contact avec numéro dans ce fichier. Exportez les contacts du téléphone au format .vcf (ou CSV Google Contacts)." });
    const names = Array.isArray(body.names) ? body.names.slice(0, 2000).map((item) => String(item || "").slice(0, 120)) : [];
    return send(res, 200, { contacts: contacts.length, ...Contacts.matchNames(contacts, names) });
  }
  if (method === "POST" && pathName === "/api/capture/add") {
    if (!configured()) return send(res, 409, { error: "Connectez d'abord l'application au CRM." });
    const items = Array.isArray(body.items) ? body.items.slice(0, 300) : [];
    const result = { created: 0, recontacts: 0, coded: 0, skipped: 0, errors: [] };
    items.forEach((item) => {
      try {
        const phone = item.phone ? Desk.phoneCheck(item.phone) : null;
        const existing = phone?.phone ? leadByPhone(phone.phone) : item.leadId ? deskLeads().find((lead) => lead.id === item.leadId) : null;
        if (existing) {
          if (item.recontact === false) { result.skipped += 1; return; }
          if (item.code && Desk.setAdCode(state, existing, item.code, who, { capture: "sweep" })) result.coded += 1;
          const done = Desk.recordRecontact(state, existing, { at: item.receivedAt, message: item.preview, capture: "sweep" }, who);
          if (done.recorded) result.recontacts += 1; else result.skipped += 1;
          return;
        }
        if (!phone || phone.error) { result.errors.push({ phone: item.phone || item.name || "", error: phone?.error || "Numéro manquant" }); return; }
        Desk.createProspect(state, {
          phone: phone.phone, name: String(item.name || "").slice(0, 80), channel: "WhatsApp", adCode: item.code || Capture.extractCode(item.preview, codes(), { ocr: true }),
          receivedAt: item.receivedAt, receivedApprox: item.receivedApprox === true, firstMessage: item.preview, capture: "sweep", clientRef: `sweep:${phone.phone}`,
        }, who);
        result.created += 1;
      } catch (error) {
        result.errors.push({ phone: item.phone || "", error: error.message });
      }
    });
    state.meta.lastSweepAt = new Date().toISOString();
    save();
    if (result.created || result.recontacts) pushEvent("sweep", null, { created: result.created, recontacts: result.recontacts });
    return send(res, 200, result);
  }
  return send(res, 404, { error: "Route inconnue" });
}

const server = http.createServer(async (req, res) => {
  try {
    if (!hostOk(req)) return send(res, 403, { error: "Accès refusé" });
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === "GET" && STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      if (!fs.existsSync(file)) return send(res, 404, { error: "Fichier manquant" });
      return send(res, 200, fs.readFileSync(file), { "Content-Type": type });
    }
    if (!url.pathname.startsWith("/api/")) return send(res, 404, { error: "Page inconnue" });
    if (req.method !== "GET" && !csrfOk(req)) return send(res, 403, { error: "Requête refusée (protection CSRF). Rechargez la page." });
    if (url.pathname.startsWith("/api/auth/")) return await handleAuth(req, res, url);
    // Everything else needs a login, except the first connection of this PC to the CRM.
    const session = sessionOf(req);
    if (!session) {
      if (req.method === "GET" && url.pathname === "/api/agent/status") return send(res, 200, publicStatus());
      if (req.method === "POST" && url.pathname === "/api/agent/setup" && !configured()) return await handleAgent(req, res, url, null);
      return send(res, configured() ? 401 : 409, configured() ? { error: "Connectez-vous à CMCG Agent.", login: true } : { error: "Connectez d'abord l'application au CRM.", setup: true });
    }
    if (url.pathname.startsWith("/api/desk/")) return await handleDesk(req, res, url, session);
    if (url.pathname.startsWith("/api/agent/") || url.pathname.startsWith("/api/capture/")) return await handleAgent(req, res, url, session);
    return send(res, 404, { error: "Route inconnue" });
  } catch (error) {
    log(`error: ${error.message}`);
    if (!res.headersSent) send(res, error.status || 500, { error: error.status ? error.message : "Erreur de l'application" });
  }
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") { log(`CMCG Agent est déjà lancé (port ${PORT}).`); process.exit(0); }
  throw error;
});
server.listen(PORT, HOST, () => {
  log(`CMCG Agent prêt : http://${HOST}:${PORT} (données : ${store.dir})`);
  // The listener starts once the app is connected: before that there is no agent
  // to give prospects to, and its first run picks up the last 12 hours anyway.
  if (!listenerPaused && configured()) listener.start();
  if (configured()) refreshConfig().then(() => sendReport()).then(() => sendRanking()).catch(() => {});
  // The day's backup files: now, then every hour (rewritten only after a change).
  writeDailyBackup();
  setInterval(() => writeDailyBackup(), 60 * 60 * 1000).unref();
  // A key file from the installer: connect now, and retry every minute (no internet yet).
  autoConnect().catch(() => {});
  const retry = setInterval(() => { if (configured()) clearInterval(retry); else autoConnect().catch(() => {}); }, 60 * 1000);
  retry.unref();
  // Detailed sync: 30 s after start, then every 10 minutes (does nothing until connected).
  scheduleSync(30 * 1000);
  // Both do nothing until the app is connected to the CRM.
  setInterval(() => { sendReport().catch(() => {}); }, Math.max(1, Number(config.reportEveryMinutes || 5)) * 60 * 1000).unref();
  setInterval(() => { sendRanking().catch(() => {}); }, RANKING_EVERY_MS).unref();
  setTimeout(() => { scanCallbacks(); setInterval(scanCallbacks, CALLBACK_SCAN_MS).unref(); }, CALLBACK_START_MS).unref();
  setInterval(() => { scanRing().catch(() => {}); }, RING_SCAN_MS).unref();
  // (looked at again: the app may be connected to the CRM later, or switched)
  setTimeout(() => { followSwitch(); setInterval(followSwitch, 15 * 1000).unref(); setInterval(followTick, FOLLOW_TICK_MS).unref(); }, FOLLOW_START_MS).unref();
  process.on("exit", () => { if (follower) follower.stop(); });
  scanPhone();
  setInterval(() => { scanPhone(); }, PHONE_SCAN_MS).unref();
  setInterval(() => { refreshConfig().catch(() => {}); }, 60 * 60 * 1000).unref();
});

module.exports = { server };
