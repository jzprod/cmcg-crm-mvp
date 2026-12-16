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
  events.push({ id: `${Date.now()}-${events.length}`, at: new Date().toISOString(), type, leadId: lead?.id || "", label: lead ? (lead.name || Desk.phoneDisplay(lead.phone)) : "", ...extra });
  if (events.length > 50) events.splice(0, events.length - 50);
};
const fold = (value) => String(value || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const deskLeads = () => state.crmLeads.filter((lead) => lead.desk);
// A prospect of the account open in this window (same answer for missing and not yours).
const mine = (leadId, who) => { const lead = deskLeads().find((item) => item.id === String(leadId || "")); return lead && Desk.canSeeLead(lead, who) ? lead : null; };
const leadByPhone = (phone) => deskLeads().find((lead) => lead.phone === phone) || null;
const leadByName = (name) => { const key = fold(name); if (!key) return null; const found = deskLeads().filter((lead) => fold(lead.name) === key); return found.length === 1 ? found[0] : null; };

// ---------- WhatsApp listener ----------
const listener = new Listener({
  appPattern: process.env.CMCG_AGENT_TEST_APP ? new RegExp(process.env.CMCG_AGENT_TEST_APP, "i") : null,
  getCursor: () => state.listener.cursor || null,
  setCursor: (cursor) => { state.listener.cursor = cursor; },
  log,
  onMessage: (message) => {
    if (!configured()) return;
    if (message.phone) {
      const existing = leadByPhone(message.phone);
      if (existing) {
        const coded = Desk.setAdCode(state, existing, Capture.extractCode(message.body, codes()), actor(), { capture: "listener" });
        const result = Desk.recordRecontact(state, existing, { at: message.at, message: message.body, capture: "listener" }, actor());
        if (result.recorded || coded) save();
        if (result.recorded) pushEvent("recontact", existing);
        hear(message, result.recorded ? "recontact" : "known", existing);
        return;
      }
      const result = Desk.createProspect(state, {
        phone: message.phone, channel: "WhatsApp", adCode: Capture.extractCode(message.body, codes()),
        receivedAt: message.at, firstMessage: message.body, capture: "listener", clientRef: `wa:${message.phone}`,
      }, actor());
      save();
      pushEvent("new", result.lead, { code: result.lead.adCode || "" });
      hear(message, "new", result.lead);
      log("listener: new WhatsApp prospect captured");
      return;
    }
    // Saved contact (a name in the title, no number): only an exact match with one
    // prospect. Otherwise it is listed so the agent can add it with its number.
    const byName = leadByName(message.title);
    if (byName) {
      const coded = Desk.setAdCode(state, byName, Capture.extractCode(message.body, codes()), actor(), { capture: "listener" });
      const result = Desk.recordRecontact(state, byName, { at: message.at, message: message.body, capture: "listener" }, actor());
      if (result.recorded || coded) save();
      if (result.recorded) pushEvent("recontact", byName);
      hear(message, result.recorded ? "recontact" : "known", byName);
      return;
    }
    hear(message, "saved");
    pushEvent("saved", null, { label: message.title });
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
      save();
      return send(res, 200, { ...view(lead), info: result.info || "", suggestion: result.suggestion || null, fitCheck: result.fit || null, changed: result.changed || [] });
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
      heard: heard.slice(-30).reverse(),
      seen: listener.seen,
      captureArea: Boolean(Winshot.cleanArea(state.capture.area)),
      usbCalls: config.usbCalls === true,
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
    return send(res, 200, found);
  }
  if (method === "POST" && pathName === "/api/agent/update/install") {
    save({ report: false }); // everything on disk before the installer stops this server
    const result = await Update.install(homeDir());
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
    const jobs = Desk.collectReminders(state, Date.now(), { agentId: who.agentId });
    if (jobs.length) save({ report: false });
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
    const mine = () => state.quickMessages.filter((item) => item.agentId === who.agentId).sort((a, b) => String(a.label).localeCompare(String(b.label), "fr"));
    const line = (value, max) => String(value ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim().slice(0, max);
    if (method === "GET" && pathName === "/api/agent/quick") return send(res, 200, { messages: mine() });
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
      return send(res, 200, { messages: mine() });
    }
    const quickMatch = pathName.match(/^\/api\/agent\/quick\/(qm_[a-f0-9]{12})$/);
    if (method === "DELETE" && quickMatch) {
      const before = state.quickMessages.length;
      state.quickMessages = state.quickMessages.filter((item) => !(item.id === quickMatch[1] && item.agentId === who.agentId));
      if (state.quickMessages.length === before) return send(res, 404, { error: "Message introuvable." });
      save({ report: false });
      return send(res, 200, { messages: mine() });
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
  // Calls through the phone on the USB cable (lib/adb.js): the PC dials, the phone talks.
  if (method === "GET" && pathName === "/api/agent/usb") return send(res, 200, { on: config.usbCalls === true, ...(await Adb.status(homeDir())) });
  if (method === "POST" && pathName === "/api/agent/usb") {
    if (body.on === true) { const ready = await Adb.setup(homeDir()); if (!ready.ok) return send(res, 409, { error: ready.error }); }
    config.usbCalls = body.on === true;
    store.writeConfig(config);
    changedAt = Date.now();
    return send(res, 200, { on: config.usbCalls, ...(await Adb.status(homeDir())) });
  }
  if (method === "POST" && pathName === "/api/agent/usb/hangup") {
    const result = await Adb.hangUp(homeDir());
    log(`usb hangup: ${result.ok ? `ended (${result.call || "call"})` : result.message || "nothing to end"}`);
    return send(res, 200, result);
  }
  // The phone's own position, or a voice message it records, sent in WhatsApp by the
  // phone itself. Noted in the prospect's history only when WhatsApp took it.
  if (method === "POST" && (pathName === "/api/agent/usb/location" || pathName === "/api/agent/usb/voice")) {
    const lead = mine(body.leadId, who);
    if (!lead) return send(res, 404, { error: "Prospect introuvable." });
    if (lead.doNotContact) return send(res, 409, { error: "Ce prospect ne veut plus être contacté." });
    if (pathName.endsWith("/location")) {
      const result = await Adb.sendLocation(homeDir(), lead.phone);
      if (result.sent) { Desk.logTap(state, lead, "whatsapp", who, { template: "position" }); save({ report: true }); }
      log(`usb location: ${result.sent ? "sent by the phone" : result.message || "not sent"}`);
      return send(res, 200, { ...result, ...(result.sent ? Desk.leadDetail(state, lead, who) : {}) });
    }
    const action = ["start", "pause", "resume", "send", "cancel"].includes(body.action) ? body.action : "";
    if (!action) return send(res, 400, { error: "Action inconnue." });
    const result = await Adb.voice(homeDir(), lead.phone, action);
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
    const result = body.whatsapp === true ? await Adb.openWhatsApp(homeDir(), lead.phone) : await Adb.dial(homeDir(), lead.phone);
    log(`usb ${body.whatsapp === true ? "whatsapp" : "call"}: ${result.ok ? "sent to the phone" : result.message}`);
    return send(res, 200, result);
  }
  // One-click WhatsApp call: the number comes from the local lead, never from the page.
  if (method === "POST" && pathName === "/api/agent/wacall") {
    const lead = mine(body.leadId, who);
    if (!lead) return send(res, 404, { error: "Prospect introuvable." });
    if (lead.doNotContact) return send(res, 409, { error: "Ce prospect ne veut plus être contacté." });
    // A contact saved in WhatsApp under another name: the chat name seen when the
    // app first recognised it is kept on this laptop (never reported), for next time.
    state.waNames = state.waNames || {};
    const { chat, ...result } = await WaCall.callWhatsApp({ phone: lead.phone, name: lead.name, known: state.waNames[lead.id] || "", dryRun: body.test === true });
    if (chat && (result.called || result.confirmed) && state.waNames[lead.id] !== chat) { state.waNames[lead.id] = chat; save({ report: false }); }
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
    state.waNames = state.waNames || {};
    const { chat, lines, ...result } = await WaCall.readChat({ phone: lead.phone, name: lead.name, known: state.waNames[lead.id] || "" });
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
  if (method === "POST" && pathName === "/api/agent/wasend") {
    const lead = mine(body.leadId, who);
    if (!lead) return send(res, 404, { error: "Prospect introuvable." });
    if (lead.doNotContact) return send(res, 409, { error: "Ce prospect ne veut plus être contacté." });
    const ids = Array.isArray(body.fileIds) ? body.fileIds.slice(0, 5).map(String) : [];
    const items = ids.length ? Media.resolve(mediaDir(), ids) : [];
    const big = items.find((item) => item.tooBig);
    if (big) return send(res, 413, { error: `« ${big.name} » dépasse 100 Mo : WhatsApp le refusera.` });
    state.waNames = state.waNames || {};
    const { chat, ...result } = await WaCall.sendWhatsApp({
      phone: lead.phone, name: lead.name, known: state.waNames[lead.id] || "", text: String(body.text || ""),
      files: items.map((item) => item.path), dryRun: body.test === true,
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
    const payload = { ok: true, agent: config.agent, report: reportStatus };
    // Whoever connected this PC is its admin in this window.
    if (!session) return startSession(res, { role: "admin", username: Auth.ADMIN, name: "Admin", agentId: activeAgentId() }, 200, payload);
    return send(res, 200, payload);
  }
  if (method === "POST" && pathName === "/api/agent/sync") {
    await refreshConfig();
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
  if (configured()) refreshConfig().then(() => sendReport()).catch(() => {});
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
  setInterval(() => { refreshConfig().catch(() => {}); }, 60 * 60 * 1000).unref();
});

module.exports = { server };
