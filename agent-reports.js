"use strict";
// Agent app: each agent laptop runs the local CMCG Agent app (agent-app/), where the
// prospects are worked. The CRM receives two things:
// - the COUNTS report, per day and per ad tracking code (numbers, dates, known codes
//   and known reasons only: anything else is refused), turned into anonymous CRM
//   outcomes so the Overview / Performance / quality scores include the agents' RDV,
//   visits and registrations;
// - the detailed sync (applySync): every prospect with its RDV and reminders, copied
//   read-only into the CRM's own tables.
// It also links the usernames the agents create in the app to CRM agents.
const crypto = require("crypto");

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const CODE_RE = /^[A-Z0-9]{0,4}$/;
const ACTIVITY_FIELDS = [
  "leads", "listener", "sweep", "manual", "recontacts",
  "contacted", "reached", "attempts", "callTaps", "waTaps",
  "booked", "visits", "noShows", "registered",
  "notInterested", "otherCity", "wrongNumber", "notQualified",
  "firstResponseCount", "firstResponseMinutesSum", "firstResponseWithin15",
];
const OUTCOME_TYPES = new Set(["booked", "showed", "registered"]);
const SNAPSHOT_FIELDS = ["openLeads", "awaitingFirstContact", "overdueCallbacks", "unscheduledCallbacks", "pendingRegistrations"];
const LISTENER_STATES = new Set(["on", "off", "error", "unsupported", "paused"]);
const ERROR_CODES = new Set(["", "db-missing", "db-locked", "db-read", "no-whatsapp-seen", "not-configured", "crm-unreachable"]);
const MAX_ROWS = 5000;
const MAX_WINDOW_DAYS = 200;
const KEY_PREFIX = "cmcg_";

class ReportError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const nowIso = () => new Date().toISOString();
const newId = (prefix) => `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");
const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);

function normalizeAgentReports(state) {
  if (!state.agentReports || typeof state.agentReports !== "object" || Array.isArray(state.agentReports)) state.agentReports = {};
  return state;
}

// ---------- App keys (one per agent laptop) ----------
// The key is shown once to the admin; only its SHA-256 is stored.
function createAppKey(state, agentId) {
  const agent = (state.agents || []).find((item) => item.id === agentId);
  if (!agent) throw new ReportError(404, "Agent not found");
  const key = `${KEY_PREFIX}${crypto.randomBytes(24).toString("base64url")}`;
  agent.appKeyHash = sha256(key);
  agent.appKeyCreatedAt = nowIso();
  agent.appKeyLastUsedAt = "";
  return { key, agent };
}
function revokeAppKey(state, agentId) {
  const agent = (state.agents || []).find((item) => item.id === agentId);
  if (!agent) throw new ReportError(404, "Agent not found");
  const had = Boolean(agent.appKeyHash);
  delete agent.appKeyHash;
  agent.appKeyCreatedAt = "";
  return { revoked: had };
}
function agentForKey(state, key) {
  const text = String(key || "").trim();
  if (!text.startsWith(KEY_PREFIX) || text.length > 100) return null;
  const hash = Buffer.from(sha256(text));
  return (state.agents || []).find((agent) => {
    if (!agent.appKeyHash || agent.active === false) return false;
    const stored = Buffer.from(String(agent.appKeyHash));
    return stored.length === hash.length && crypto.timingSafeEqual(stored, hash);
  }) || null;
}
function bearerKey(req) {
  const header = String(req.headers.authorization || "");
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

// ---------- What the app needs (no personal data either way) ----------
function knownCodes(state) {
  const programs = new Map((state.programs || []).map((program) => [program.id, program.name]));
  const adSets = new Map((state.adSets || []).map((item) => [item.id, item]));
  const campaigns = new Map((state.campaigns || []).map((item) => [item.id, item]));
  return (state.creatives || [])
    .filter((creative) => creative.code && CODE_RE.test(String(creative.code).toUpperCase()))
    .map((creative) => {
      const campaign = campaigns.get(adSets.get(creative.adSetId)?.campaignId);
      return { code: String(creative.code).toUpperCase(), label: programs.get(campaign?.programId) || "" };
    });
}
function configFor(state, agent, deskConfig) {
  return {
    agent: { id: agent.id, name: agent.name || "Agent" },
    codes: knownCodes(state),
    programs: (state.programs || []).filter((program) => program.active !== false).map((program) => ({ id: program.id, name: program.name, active: true })),
    desk: deskConfig,
    reportEveryMinutes: 5,
    syncEveryMinutes: 10,
    serverTime: nowIso(),
  };
}

// ---------- Logins created on the laptops ----------
// An agent creates her own access in the app; her username is how the CRM knows her.
// The app asks the CRM to link that username to an agent: the one who already has
// it, the laptop's own agent ("it's me"), an agent of the same name without a
// username, or else a new agent. A new agent never joins the automatic distribution
// of Meta leads (nor the thank-you page rotation) by herself: the admin decides.
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/;
const fold = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const cleanText = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

// Agents a laptop key may act for: its own agent and every agent with a username.
function laptopAgents(state, keyAgent) {
  return (state.agents || []).filter((agent) => agent.active !== false && (agent.id === keyAgent.id || agent.username));
}
function agentForApp(state, keyAgent, agentId) {
  if (!agentId || agentId === keyAgent.id) return keyAgent;
  const agent = laptopAgents(state, keyAgent).find((item) => item.id === agentId);
  if (!agent) throw new ReportError(403, "Agent inconnu pour cette clé.");
  return agent;
}
function registerAgent(state, keyAgent, body = {}) {
  const username = cleanText(body.username, 40).toLowerCase();
  if (!USERNAME_RE.test(username) || username === "admin") throw new ReportError(400, "Nom d'utilisateur invalide.");
  const name = cleanText(body.name, 60);
  state.agents = Array.isArray(state.agents) ? state.agents : [];
  const agents = state.agents;
  const linked = (agent, how) => ({ agent: { id: agent.id, name: agent.name || username, username: agent.username }, linked: how });
  const owner = agents.find((agent) => String(agent.username || "").toLowerCase() === username);
  if (owner) {
    if (owner.active === false) throw new ReportError(403, "Ce compte est désactivé dans le CRM : voyez avec l'administrateur.");
    return linked(owner, "username");
  }
  if (body.claim === true && !keyAgent.username) { keyAgent.username = username; return linked(keyAgent, "laptop"); }
  const sameName = agents.find((agent) => !agent.username && agent.active !== false && [username, name].filter(Boolean).some((value) => fold(agent.name) === fold(value)));
  if (sameName) { sameName.username = username; return linked(sameName, "name"); }
  const taken = (value) => agents.some((agent) => fold(agent.name) === fold(value));
  const agent = {
    id: newId("agt"), name: name && !taken(name) ? name : taken(username) ? `${username} (PC)` : username, username,
    whatsapp: "", aliases: [], code: "", active: true, createdAt: nowIso(), createdVia: "laptop",
  };
  agents.push(agent);
  state.settings = state.settings && typeof state.settings === "object" ? state.settings : {};
  const dist = state.settings.leadDistribution && typeof state.settings.leadDistribution === "object" ? state.settings.leadDistribution : {};
  state.settings.leadDistribution = dist;
  dist.agents = dist.agents && typeof dist.agents === "object" ? dist.agents : {};
  dist.agents[agent.id] = { ...(dist.agents[agent.id] || {}), active: false, weight: 1 };
  return linked(agent, "created");
}

// ---------- Detailed sync: the laptops' prospects in the CRM's own tables ----------
// Every 10 minutes each laptop sends what changed: its prospects (all fields,
// history, notes, first message), their reminders and their RDV. They are stored in
// crmLeads / deskTasks / deskAppointments (no parallel table), marked origin
// "laptop", read-only in the CRM (the laptop is where they are worked). Never sent
// to Meta: no Meta ids, source "desk" (integrations skip Desk prospects), and no
// lead outcomes (leads.js): the counts report already gives the ad results.
const SYNC_MAX_LEADS = 300;
const SYNC_MAX_ROWS = 6000;
const LEAD_ID_RE = /^lea_[a-z0-9]{6,40}$/i;
const TASK_ID_RE = /^tsk_[a-z0-9]{6,40}$/i;
const APPT_ID_RE = /^rdv_[a-z0-9]{6,40}$/i;
const SYNC_STATUSES = new Set(["new", "no_answer", "callback", "contacted", "booked", "visited", "registered", "not_interested", "other_city", "not_qualified", "wrong_number"]);
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
// Plain JSON only: short strings, small lists, shallow objects.
function plainData(value, depth = 0) {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return value.slice(0, 4000);
  if (depth >= 6 || typeof value !== "object") return undefined;
  // A very long list keeps its beginning and its end: the newest lines of a history
  // (an RDV cancelled yesterday) are never the ones dropped.
  if (Array.isArray(value)) return (value.length > 400 ? [...value.slice(0, 100), ...value.slice(-300)] : value).map((item) => plainData(item, depth + 1)).filter((item) => item !== undefined);
  const out = {};
  Object.keys(value).slice(0, 120).forEach((key) => {
    if (!FIELD_RE.test(key) || FORBIDDEN_KEYS.has(key)) return;
    const item = plainData(value[key], depth + 1);
    if (item !== undefined) out[key] = item;
  });
  return out;
}
function syncList(value, label, max) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ReportError(400, `${label} must be a list`);
  if (value.length > max) throw new ReportError(400, `${label}: at most ${max} per request`);
  return value;
}
function upsertRows(rows, input, idRe, leadOf, shape, counter) {
  const position = new Map(rows.map((row, index) => [row.id, index]));
  input.forEach((raw) => {
    const item = plainData(raw);
    const lead = item && idRe.test(String(item.id || "")) ? leadOf(String(item.leadId || "")) : null;
    const copy = lead ? shape(item, lead) : null;
    if (!copy) { counter.skipped += 1; return; }
    const index = position.get(copy.id);
    if (index !== undefined && rows[index].origin !== "laptop") { counter.skipped += 1; return; } // a CRM record is never overwritten
    if (index !== undefined) { rows[index] = copy; counter.updated += 1; } else { position.set(copy.id, rows.push(copy) - 1); counter.created += 1; }
  });
}
function applySync(state, keyAgent, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ReportError(400, "Invalid sync");
  if (body.version !== 1) throw new ReportError(400, "Unsupported sync version");
  const laptopId = String(body.laptopId || "");
  if (!/^[a-z0-9-]{8,40}$/i.test(laptopId)) throw new ReportError(400, "Invalid laptop id");
  const leadsIn = syncList(body.leads, "leads", SYNC_MAX_LEADS);
  const tasksIn = syncList(body.tasks, "tasks", SYNC_MAX_ROWS);
  const apptsIn = syncList(body.appointments, "appointments", SYNC_MAX_ROWS);
  const removedIn = syncList(body.removed, "removed", SYNC_MAX_ROWS);
  const allowed = new Set(laptopAgents(state, keyAgent).map((agent) => agent.id));
  const at = nowIso();
  ["crmLeads", "deskTasks", "deskAppointments"].forEach((key) => { if (!Array.isArray(state[key])) state[key] = []; });
  const out = { leads: { created: 0, updated: 0, skipped: 0 }, tasks: { created: 0, updated: 0, skipped: 0 }, appointments: { created: 0, updated: 0, skipped: 0 }, removed: 0 };
  // Removed on the laptop (an import undone): its own copies go, with their reminders
  // and RDV; never a record of the CRM, of another laptop, or a checked registration.
  const gone = new Set(removedIn.map(String).filter((id) => LEAD_ID_RE.test(id)));
  const drop = new Set(state.crmLeads.filter((lead) => gone.has(lead.id) && lead.origin === "laptop" && lead.laptopId === laptopId
    && !(lead.registration && ["verified", "rejected"].includes(lead.registration.status))).map((lead) => lead.id));
  if (drop.size) {
    state.crmLeads = state.crmLeads.filter((lead) => !drop.has(lead.id));
    state.deskTasks = state.deskTasks.filter((task) => !(task.origin === "laptop" && drop.has(task.leadId)));
    state.deskAppointments = state.deskAppointments.filter((appt) => !(appt.origin === "laptop" && drop.has(appt.leadId)));
    out.removed = drop.size;
  }
  const position = new Map(state.crmLeads.map((lead, index) => [lead.id, index]));
  leadsIn.forEach((raw) => {
    const lead = plainData(raw);
    // A number, or (she wrote on WhatsApp without showing one) the name WhatsApp gives her.
    const numbered = /^\d{6,15}$/.test(String(lead?.phone || ""));
    const nameOnly = !numbered && lead?.phone === "" && typeof lead.waName === "string" && Boolean(lead.waName.trim());
    const valid = lead && LEAD_ID_RE.test(String(lead.id || "")) && allowed.has(String(lead.agentId || ""))
      && (numbered || nameOnly) && SYNC_STATUSES.has(lead.status);
    if (!valid) { out.leads.skipped += 1; return; }
    // The second number and what each number serves: kept only when well formed.
    if (lead.phone2 !== undefined && !(numbered && /^\d{6,15}$/.test(String(lead.phone2)) && lead.phone2 !== lead.phone)) { delete lead.phone2; delete lead.phone2Raw; }
    if (lead.waName !== undefined) lead.waName = String(lead.waName).slice(0, 80);
    if (lead.phoneUse !== undefined) {
      const use = {};
      ["wa", "call"].forEach((channel) => { const pick = Number(lead.phoneUse?.[channel]); if (pick === 1 || (pick === 2 && lead.phone2)) use[channel] = pick; });
      if (Object.keys(use).length) lead.phoneUse = use; else delete lead.phoneUse;
    }
    const index = position.get(lead.id);
    const existing = index === undefined ? null : state.crmLeads[index];
    if (existing && existing.origin !== "laptop") { out.leads.skipped += 1; return; }
    const copy = {
      ...lead, desk: true, demo: false, source: "desk", origin: "laptop", laptopId, syncedAt: at,
      externalId: "", creativeId: "", adSetId: "", campaignId: "", attributionSource: "",
    };
    delete copy.meta;
    // Decided in the CRM, kept: a registration checked by the admin and its student file.
    const decided = existing?.registration && ["verified", "rejected"].includes(existing.registration.status);
    if (decided) {
      copy.registration = existing.registration;
      if (existing.studentId) copy.studentId = existing.studentId; else delete copy.studentId;
      if (existing.registration.status === "verified") copy.status = "registered";
    } else {
      delete copy.studentId;
      // Only the CRM checks a registration: a laptop never sends one as already decided.
      if (copy.registration && typeof copy.registration === "object" && ["verified", "rejected"].includes(copy.registration.status)) copy.registration = { ...copy.registration, status: "pending" };
    }
    if (existing) { state.crmLeads[index] = copy; out.leads.updated += 1; } else { position.set(copy.id, state.crmLeads.push(copy) - 1); out.leads.created += 1; }
  });
  const leadOf = (leadId) => {
    const index = position.get(leadId);
    const lead = index === undefined ? null : state.crmLeads[index];
    return lead && lead.origin === "laptop" && lead.laptopId === laptopId ? lead : null;
  };
  const stamp = { origin: "laptop", laptopId, syncedAt: at };
  upsertRows(state.deskTasks, tasksIn, TASK_ID_RE, leadOf, (task, lead) => ({ ...task, leadId: lead.id, agentId: lead.agentId, ...stamp }), out.tasks);
  upsertRows(state.deskAppointments, apptsIn, APPT_ID_RE, leadOf, (appt, lead) => {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(appt.local || "")) || !Number.isFinite(Date.parse(appt.startAt || ""))) return null;
    return { ...appt, leadId: lead.id, agentId: lead.agentId, ...stamp };
  }, out.appointments);
  state.agentSync = state.agentSync && typeof state.agentSync === "object" && !Array.isArray(state.agentSync) ? state.agentSync : {};
  state.agentSync[laptopId] = {
    laptopId, name: cleanText(body.laptopName, 60), keyAgentId: keyAgent.id, lastSyncAt: at, app: cleanText(body.app, 20),
    leads: state.crmLeads.filter((lead) => lead.origin === "laptop" && lead.laptopId === laptopId).length,
  };
  keyAgent.appKeyLastUsedAt = at;
  return { ok: true, at, ...out };
}

// ---------- Putting a laptop back (new PC, lost data) ----------
// What this key's laptops sent: the copies of its own agent, and those that came
// from a laptop connected with this key (agents who made an access on it). Never
// another agent's PC. With the reminders and RDV of those prospects.
function laptopCopiesFor(state, agentIds = [], laptopIds = []) {
  const agents = new Set(agentIds);
  const laptops = new Set(laptopIds);
  const strip = ({ origin, laptopId, syncedAt, ...row }) => row;
  const leads = (state.crmLeads || []).filter((lead) => lead.origin === "laptop" && (agents.has(lead.agentId) || laptops.has(lead.laptopId)));
  const ids = new Set(leads.map((lead) => lead.id));
  const mine = (row) => row.origin === "laptop" && ids.has(row.leadId);
  return {
    leads: leads.map(strip),
    tasks: (state.deskTasks || []).filter(mine).map(strip),
    appointments: (state.deskAppointments || []).filter(mine).map(strip),
  };
}
function restoreFor(state, keyAgent) {
  const laptops = Object.values(state.agentSync && typeof state.agentSync === "object" ? state.agentSync : {})
    .filter((item) => item && item.keyAgentId === keyAgent.id).map((item) => item.laptopId);
  const data = laptopCopiesFor(state, [keyAgent.id], laptops);
  const ids = new Set(data.leads.map((lead) => lead.agentId));
  return { ...data, agents: (state.agents || []).filter((agent) => ids.has(agent.id)).map((agent) => ({ id: agent.id, name: agent.name, username: agent.username || "" })), at: nowIso() };
}

// ---------- Validation: only numbers, dates, known codes and known reasons ----------
function count(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 100000) throw new ReportError(400, "Counts must be whole numbers between 0 and 100000");
  return number;
}
function day(value, label) {
  const text = String(value || "");
  if (!DAY_RE.test(text) || !Number.isFinite(dayMs(text))) throw new ReportError(400, `${label} must be a date (YYYY-MM-DD)`);
  return text;
}
function onlyKeys(object, allowed, label) {
  if (!object || typeof object !== "object" || Array.isArray(object)) throw new ReportError(400, `${label} must be an object`);
  const extra = Object.keys(object).filter((key) => !allowed.includes(key));
  if (extra.length) throw new ReportError(400, `${label}: unexpected field(s) ${extra.slice(0, 5).join(", ")}`);
}
function validateReport(state, body, reasons) {
  onlyKeys(body, ["version", "app", "generatedAt", "from", "to", "activity", "outcomes", "lostReasons", "snapshot", "health"], "Report");
  if (body.version !== 1) throw new ReportError(400, "Unsupported report version");
  const app = String(body.app || "");
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(app)) throw new ReportError(400, "Invalid app version");
  const from = day(body.from, "from");
  const to = day(body.to, "to");
  if (dayMs(to) < dayMs(from) || (dayMs(to) - dayMs(from)) / 86400000 > MAX_WINDOW_DAYS) throw new ReportError(400, `The window must be ${MAX_WINDOW_DAYS} days or less`);
  const inWindow = (value) => value >= from && value <= to;
  const codes = new Set(knownCodes(state).map((item) => item.code));
  const code = (value) => {
    const text = String(value ?? "").toUpperCase();
    if (!CODE_RE.test(text)) throw new ReportError(400, "Invalid ad code");
    return codes.has(text) ? text : ""; // unknown code: counted as "no code", never stored as free text
  };
  const list = (value, label) => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new ReportError(400, `${label} must be a list`);
    if (value.length > MAX_ROWS) throw new ReportError(400, `${label}: at most ${MAX_ROWS} rows`);
    return value;
  };
  const activity = new Map();
  list(body.activity, "activity").forEach((row) => {
    onlyKeys(row, ["day", "code", ...ACTIVITY_FIELDS], "activity row");
    const key = `${day(row.day, "activity day")}|${code(row.code)}`;
    if (!inWindow(row.day)) throw new ReportError(400, "Activity outside the report window");
    const target = activity.get(key) || { day: row.day, code: key.split("|")[1], ...Object.fromEntries(ACTIVITY_FIELDS.map((field) => [field, 0])) };
    ACTIVITY_FIELDS.forEach((field) => { target[field] += count(row[field] ?? 0); });
    activity.set(key, target);
  });
  const outcomes = new Map();
  list(body.outcomes, "outcomes").forEach((row) => {
    onlyKeys(row, ["date", "sourceDate", "code", "type", "count"], "outcome row");
    if (!OUTCOME_TYPES.has(row.type)) throw new ReportError(400, "Outcome type must be booked, showed or registered");
    const date = day(row.date, "outcome date");
    if (!inWindow(date)) throw new ReportError(400, "Outcome outside the report window");
    const sourceDate = row.sourceDate ? day(row.sourceDate, "outcome sourceDate") : "";
    const key = `${date}|${sourceDate}|${code(row.code)}|${row.type}`;
    outcomes.set(key, (outcomes.get(key) || 0) + count(row.count));
  });
  const allowedReasons = new Set(reasons);
  const lost = new Map();
  list(body.lostReasons, "lostReasons").forEach((row) => {
    onlyKeys(row, ["day", "reason", "count"], "lost reason row");
    const reason = allowedReasons.has(String(row.reason)) ? String(row.reason) : "Autre";
    const key = `${day(row.day, "lost reason day")}|${reason}`;
    if (!inWindow(row.day)) throw new ReportError(400, "Lost reason outside the report window");
    lost.set(key, (lost.get(key) || 0) + count(row.count));
  });
  const snapshot = {};
  if (body.snapshot !== undefined) {
    onlyKeys(body.snapshot, SNAPSHOT_FIELDS, "snapshot");
    SNAPSHOT_FIELDS.forEach((field) => { snapshot[field] = count(body.snapshot[field] ?? 0); });
  }
  const health = { listener: "off", listenerCheckedAt: "", lastWhatsappAt: "", lastSweepAt: "", lastError: "" };
  if (body.health !== undefined) {
    onlyKeys(body.health, Object.keys(health), "health");
    if (body.health.listener !== undefined) {
      if (!LISTENER_STATES.has(body.health.listener)) throw new ReportError(400, "Unknown listener state");
      health.listener = body.health.listener;
    }
    ["listenerCheckedAt", "lastWhatsappAt", "lastSweepAt"].forEach((field) => {
      const value = body.health[field];
      if (value === undefined || value === "") return;
      if (typeof value !== "string" || value.length > 40 || !Number.isFinite(Date.parse(value))) throw new ReportError(400, `health.${field} must be a date-time`);
      health[field] = new Date(value).toISOString();
    });
    if (body.health.lastError !== undefined) {
      if (!ERROR_CODES.has(body.health.lastError)) throw new ReportError(400, "Unknown health error code");
      health.lastError = body.health.lastError;
    }
  }
  return {
    app, from, to,
    activity: [...activity.values()],
    outcomes: [...outcomes.entries()].map(([key, total]) => { const [date, sourceDate, code_, type] = key.split("|"); return { date, sourceDate, code: code_, type, count: total }; }).filter((row) => row.count > 0),
    lostReasons: [...lost.entries()].map(([key, total]) => { const [d, reason] = key.split("|"); return { day: d, reason, count: total }; }).filter((row) => row.count > 0),
    snapshot,
    health,
  };
}

// ---------- Store + anonymous outcomes ----------
function outcomeTarget(state, agent, code) {
  const creative = code ? (state.creatives || []).find((item) => String(item.code || "").toUpperCase() === code) : null;
  if (!creative) return { assignmentLevel: "agent", targetId: agent.id, creativeId: "", adSetId: "", campaignId: "", agentId: agent.id };
  const adSet = (state.adSets || []).find((item) => item.id === creative.adSetId);
  const campaign = (state.campaigns || []).find((item) => item.id === adSet?.campaignId);
  // The agent who answered the conversation gets the outcome (her own WhatsApp number).
  return { assignmentLevel: "ad", targetId: creative.id, creativeId: creative.id, adSetId: adSet?.id || "", campaignId: campaign?.id || "", agentId: agent.id };
}
function applyReport(state, agent, report) {
  normalizeAgentReports(state);
  const previous = state.agentReports[agent.id] || { activity: [], lostReasons: [] };
  const outside = (row) => row.day < report.from || row.day > report.to;
  const entry = {
    receivedAt: nowIso(),
    app: report.app,
    from: report.from,
    to: report.to,
    activity: [...(previous.activity || []).filter(outside), ...report.activity].sort((a, b) => a.day.localeCompare(b.day) || a.code.localeCompare(b.code)),
    lostReasons: [...(previous.lostReasons || []).filter(outside), ...report.lostReasons],
    snapshot: report.snapshot,
    health: report.health,
  };
  if (previous.callNow) entry.callNow = previous.callNow; // sent apart (applyCallNow): a counts report does not erase it
  state.agentReports[agent.id] = entry;
  // Replace this agent's app outcomes inside the window (the app always resends the
  // whole window, so corrections and later registrations stay exact).
  state.outcomes = (state.outcomes || []).filter((outcome) => !(outcome.source === "agent_app" && outcome.agentId === agent.id && outcome.date >= report.from && outcome.date <= report.to));
  let created = 0;
  report.outcomes.forEach((row) => {
    const target = outcomeTarget(state, agent, row.code);
    for (let index = 0; index < Math.min(row.count, 2000); index += 1) {
      state.outcomes.push({
        id: newId("out"), type: row.type, ...target,
        personName: "", phone: "",
        date: row.date, sourceDate: row.sourceDate,
        notes: `Agent app · ${agent.name || "agent"}${row.code ? ` · code ${row.code}` : " · sans code"}`,
        source: "agent_app", auto: true, createdAt: entry.receivedAt,
      });
      created += 1;
    }
  });
  agent.appKeyLastUsedAt = entry.receivedAt;
  return { stored: true, activityRows: report.activity.length, outcomes: created };
}

// ---------- « Appeler maintenant » : the day's ranking between agents ----------
// The laptop app shows a window when a new prospect arrives; each agent's answers to it are
// counted on her laptop (agent-app/lib/alert.js): per prospect, called at once (now), put
// off (later), closed, or left unanswered (missed), plus her series of « now » in a row.
// A laptop sends those counts for its agents (numbers and a day, nothing else) and gets the
// day's rows of every agent back, to rank them by the share called at once.
const CALL_NOW_FIELDS = ["now", "later", "closed", "missed", "streak", "best"];
const CALL_NOW_MAX_AGENTS = 30;
function callNowRanking(state, today) {
  normalizeAgentReports(state);
  return (state.agents || []).filter((agent) => agent.active !== false).map((agent) => ({ agent, row: state.agentReports[agent.id]?.callNow }))
    .filter(({ row }) => row && row.day === today)
    .map(({ agent, row }) => ({ agentId: agent.id, name: cleanText(agent.name, 40) || "Agent", ...Object.fromEntries(CALL_NOW_FIELDS.map((field) => [field, row[field] || 0])), at: row.at || "" }));
}
function applyCallNow(state, keyAgent, body) {
  onlyKeys(body, ["version", "day", "agents"], "Ranking");
  if (body.version !== 1) throw new ReportError(400, "Unsupported ranking version");
  const today = day(body.day, "day");
  const rows = body.agents === undefined ? [] : body.agents;
  if (!Array.isArray(rows)) throw new ReportError(400, "agents must be a list");
  if (rows.length > CALL_NOW_MAX_AGENTS) throw new ReportError(400, `agents: at most ${CALL_NOW_MAX_AGENTS} per request`);
  normalizeAgentReports(state);
  const at = nowIso();
  // changed: something to store (the laptops ask often, to see the others' numbers).
  let changed = false;
  rows.forEach((row) => {
    onlyKeys(row, ["agentId", ...CALL_NOW_FIELDS], "ranking row");
    const agent = agentForApp(state, keyAgent, typeof row.agentId === "string" ? row.agentId : "");
    const counts = Object.fromEntries(CALL_NOW_FIELDS.map((field) => [field, count(row[field] ?? 0)]));
    counts.best = Math.max(counts.best, counts.streak);
    const before = state.agentReports[agent.id]?.callNow;
    if (before && before.day === today && CALL_NOW_FIELDS.every((field) => before[field] === counts[field])) return;
    const entry = state.agentReports[agent.id] || (state.agentReports[agent.id] = { activity: [], lostReasons: [] });
    entry.callNow = { day: today, ...counts, at };
    changed = true;
  });
  return { day: today, ranking: callNowRanking(state, today), changed };
}

// ---------- Admin view ----------
function reportsView(state, { from = "", to = "" } = {}) {
  normalizeAgentReports(state);
  const inRange = (value) => (!from || value >= from) && (!to || value <= to);
  const agents = (state.agents || []).map((agent) => {
    const entry = state.agentReports[agent.id] || null;
    return {
      id: agent.id, name: agent.name, active: agent.active !== false,
      hasKey: Boolean(agent.appKeyHash), keyCreatedAt: agent.appKeyCreatedAt || "", lastReportAt: entry?.receivedAt || "",
      app: entry?.app || "", health: entry?.health || null, snapshot: entry?.snapshot || null,
      callNow: entry?.callNow || null,
    };
  });
  const activity = [];
  const lostReasons = [];
  Object.entries(state.agentReports).forEach(([agentId, entry]) => {
    (entry.activity || []).filter((row) => inRange(row.day)).forEach((row) => activity.push({ agentId, ...row }));
    (entry.lostReasons || []).filter((row) => inRange(row.day)).forEach((row) => lostReasons.push({ agentId, ...row }));
  });
  return { agents, activity, lostReasons, codes: knownCodes(state), fields: ACTIVITY_FIELDS };
}

module.exports = {
  ReportError, ACTIVITY_FIELDS, SNAPSHOT_FIELDS, KEY_PREFIX,
  normalizeAgentReports, createAppKey, revokeAppKey, agentForKey, bearerKey, sha256,
  knownCodes, configFor, validateReport, applyReport, reportsView, applyCallNow, callNowRanking,
  registerAgent, laptopAgents, agentForApp, applySync, plainData, laptopCopiesFor, restoreFor,
};
