// CMCG Sales Desk: the sales agents' replacement for the printed A4 lead sheet
// (N° | Téléphone | Nom | Niveau | Formation | Ville | Statut).
//
// Scope: prospects the agents enter themselves (incoming calls, WhatsApp chats,
// walk-ins, referrals, paper backfill). Google-Sheet / Meta form leads stay on the
// existing Leads page. Desk prospects live in the same table as every other lead
// (state.crmLeads, flagged `desk: true`), so there is one lead record per person.
// Callbacks/reminders (state.deskTasks) and appointments (state.deskAppointments)
// are separate records that point at the lead.
//
// Four separate concepts are stored on the lead and kept in step by `applyAction`:
//   stage          lead.status (the existing CRM statuses) + lead.registration
//   contact outcome lead.outcome  { code, at, by }  (latest attempt only; every
//                  attempt is also an "attempt" event in lead.history)
//   qualification  lead.qualification { code, reason, at, by }
//   next action    lead.nextAction { type, dueAt, taskId, appointmentId }
//
// Times: stored as UTC ISO strings. Entered and displayed in Africa/Casablanca
// (local strings "YYYY-MM-DDTHH:MM"). lead.appointmentAt / lead.callbackAt keep
// the local format the rest of the CRM already uses.
//
// Nothing here sends a message to a prospect. Taps on Appeler / WhatsApp are logged
// as "tap" events and never count as a conversation.
"use strict";

const crypto = require("crypto");
const Leads = require("./leads");
const DeskMessages = require("./public/desk-messages");

// ---------------------------------------------------------------- helpers
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const pad = (n) => String(n).padStart(2, "0");
const newId = (prefix) => `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
const nowIso = (ms) => new Date(ms === undefined ? Date.now() : ms).toISOString();
function clean(value, max = 200) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
function cleanNote(value, max = 2000) {
  return String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
}
function fold(value) {
  return clean(value).toLocaleLowerCase("fr").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9؀-ۿ]+/g, " ").trim();
}
function uniqueList(values, max = 80, len = 60) {
  const seen = new Set();
  const out = [];
  (Array.isArray(values) ? values : String(values || "").split(/\n|,/)).forEach((value) => {
    const text = clean(value, len);
    const key = fold(text);
    if (!text || seen.has(key)) return;
    seen.add(key);
    out.push(text);
  });
  return out.slice(0, max);
}

class DeskError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// ---------------------------------------------------------------- time (Africa/Casablanca)
const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
function casaLocal(value) {
  const ms = typeof value === "number" ? value : Date.parse(value || "");
  if (!Number.isFinite(ms)) return "";
  const p = Leads.moroccoParts(ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}
function casaDay(value) { return casaLocal(value).slice(0, 10); }
function casaTime(value) { return casaLocal(value).slice(11, 16); }
// "2026-12-11T15:30" (Casablanca) -> UTC ISO. "" when the text is not a real time.
function casaToUtc(local) {
  const match = String(local || "").match(LOCAL_RE);
  if (!match) return "";
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day || hour > 23 || minute > 59) return "";
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let ms = wanted;
  for (let i = 0; i < 3; i += 1) {
    const seen = Leads.moroccoParts(ms);
    ms += wanted - Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute);
  }
  return new Date(ms).toISOString();
}
function addDays(day, count) {
  const [y, m, d] = String(day).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + count)).toISOString().slice(0, 10);
}
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
function weekdayOf(day) {
  const [y, m, d] = String(day).split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}
// "2026-12-11T15:30" -> "ven. 11 déc. à 15:30" (text stored in tasks and history).
const FR_DAYS = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];
const FR_MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
function frLocal(local) {
  const match = String(local || "").match(LOCAL_RE);
  if (!match) return String(local || "");
  const [year, month, day] = match.slice(1, 4).map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return `${FR_DAYS[weekday]} ${day} ${FR_MONTHS[month - 1]} à ${match[4]}:${match[5]}`;
}
function weekStart(day) {
  const index = (WEEKDAYS.indexOf(weekdayOf(day)) + 6) % 7; // Monday = 0
  return addDays(day, -index);
}
function hhmmToMinutes(value) {
  const match = String(value || "").match(/^(\d{2}):(\d{2})$/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
}

// ---------------------------------------------------------------- vocabulary
// Stage shown to the agent, derived from the existing CRM status.
const STAGES = {
  nouveau: "Nouveau",
  en_contact: "En cours de contact",
  en_discussion: "En discussion",
  rdv: "RDV fixé",
  visite: "Visite effectuée",
  inscription: "Inscription en cours",
  inscrit: "Inscrit",
  perdu: "Perdu / Clôturé",
};
const STAGE_OF_STATUS = {
  new: "nouveau", no_answer: "en_contact", callback: "en_contact", contacted: "en_discussion",
  booked: "rdv", visited: "visite", registered: "inscrit",
  not_interested: "perdu", other_city: "perdu", not_qualified: "perdu", wrong_number: "perdu",
};
const CLOSED = new Set(["registered", "not_interested", "other_city", "not_qualified", "wrong_number"]);
// Closed without a registration: nothing left to work on (hidden by the Desk's focus mode).
const LOST = new Set(["not_interested", "other_city", "not_qualified", "wrong_number"]);
const OUTCOMES = {
  answered: "A répondu",
  no_answer: "Sans réponse",
  voicemail: "Boîte vocale (BV)",
  busy: "Occupé",
  wrong_number: "Numéro incorrect",
  callback_requested: "A demandé un rappel",
  wa_intro: "Intro WhatsApp envoyée (attend sa réponse)",
  not_interested: "Pas intéressé",
  other: "Autre",
};
const UNREACHED = new Set(["no_answer", "voicemail", "busy", "wa_intro"]);
// « Intéressé » is a result, not a status of its own: the prospect is "contacted", like one whose RDV was
// cancelled. Marked before interestedAt was kept: the last result is an answer and no RDV explains it.
const isInterested = (lead, appts) => lead.status === "contacted" && !lead.waiting && Boolean(lead.interestedAt || (lead.outcome?.code === "answered" && !appts.length));
// Intro on WhatsApp ("we received your request, tell us when we can call"): the agent
// waits for the answer and does not contact the person again during that time.
const INTRO_WAIT = 24 * 3600 * 1000;
const introOf = (lead) => (lead.status === "no_answer" && lead.outcome?.code === "wa_intro" ? lead.outcome : null);
const introWaiting = (lead, nowMs = Date.now()) => Boolean(introOf(lead)) && !lead.introReplyAt && nowMs - Date.parse(lead.outcome.at) < INTRO_WAIT;
const QUALIFICATIONS = {
  qualifie: "Qualifié",
  a_verifier: "À vérifier",
  hors_zone: "Hors zone",
  mauvais_profil: "Mauvais profil",
  mauvaise_formation: "Mauvaise formation",
  niveau: "Niveau insuffisant", // not the level of studies the centre asks for
  clic_erreur: "Clic par erreur", // "I pressed the ad by mistake"
  numero_invalide: "Numéro invalide",
  non_interesse: "Non intéressé",
  autre: "Autre raison",
};
const NEXT_ACTIONS = {
  appeler: "Appeler",
  rappeler: "Rappeler",
  attendre: "Attendre sa réponse (WhatsApp)",
  confirmer_rdv: "Confirmer RDV",
  presence: "Noter la présence",
  reprogrammer_rdv: "Reprogrammer RDV",
  verifier_inscription: "Vérifier inscription",
  aucune: "Aucune action",
  ancien: "Ancien contact : à relancer si besoin",
};
const APPT_STATUSES = {
  fixe: "RDV fixé",
  a_confirmer: "À confirmer",
  confirme: "Confirmé",
  reporte: "Reporté",
  annule: "Annulé",
  non_presente: "Non présenté",
  visite: "Visite effectuée",
};
const APPT_ACTIVE = new Set(["fixe", "a_confirmer", "confirme"]);
const TASK_TYPES = { callback: "Rappel", follow_up: "Relance", confirm_rdv: "Confirmer le RDV" };
// Qualified prospects who answered but did not fix the RDV yet: « send me the
// location, I'll tell you when I come » and « let me think ». They stay in
// discussion, count as qualified, and get a follow-up (Relance) two days later.
const WAITING = {
  localisation: { action: "location_wait", label: "Localisation envoyée : il dira quand il vient", short: "Attend : localisation", days: 2 },
  reflexion: { action: "thinking", label: "Va réfléchir", short: "Réfléchit", days: 2 },
};
const WAITING_OF_ACTION = Object.fromEntries(Object.entries(WAITING).map(([code, item]) => [item.action, code]));
const ACTIONS = ["rdv", "bv", "no_answer", "busy", "wa_intro", "callback", "interested", "location_wait", "thinking", "custom", "not_interested", "other_city", "wrong_number", "not_qualified", "ad_mistake", "visited", "registered", "reopen", "note"];
const ROLES = new Set(["admin", "manager", "sales"]);

// The zone of the centre. On the sheet a prospect is either in a city of the zone
// (Tanger) or in "Autre ville": out of zone, so not qualified, unless the formation
// has its own rule in the settings (every city accepted, or its own list of cities).
const OTHER_CITY = "Autre ville";
const FIRST_CITY_LIST = ["Tanger", "Tétouan", "M'diq", "Fnideq", "Martil", "Larache", "Asilah", "Ksar El Kébir", "Chefchaouen", "Al Hoceïma", "Rabat", "Casablanca", "Autre"];
const TANGER_SPELLINGS = new Set(["tanger", "tangier", "tanja", "tanger ville", "طنجة", "طنجه"]);
// Levels of studies: from the 2nd year of collège up. "Sans niveau" (anything below)
// never qualifies, whatever the formation. The first version's list becomes this one.
const NO_LEVEL = "Sans niveau";
const FIRST_LEVEL_LIST = ["Sans bac", "Niveau bac", "Bac", "Bac+2", "Licence / Bac+3", "Master / Bac+5", "Professionnel en poste"];
const isNoLevel = (value) => Boolean(clean(value)) && fold(value) === fold(NO_LEVEL);
// Ad tracking codes: letters and digits only (CRM codes have 2 to 4; a "Ref:" written
// in an ad's message may be longer).
const cleanCode = (value) => clean(value, 16).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);

const DEFAULT_CONFIG = {
  enabled: false, // feature flag: off until the admin turns it on
  agents: [], // rollout: agent ids allowed; empty = every agent once enabled
  cities: ["Tanger", OTHER_CITY], // the zone, then "Autre ville" (always last)
  levels: [NO_LEVEL, "2ème année collège", "3ème année collège", "Tronc commun", "1ère année bac", "2ème année bac", "Bac", "Bac+2", "Licence / Bac+3", "Master / Bac+5"],
  extraFormations: [], // interests not (yet) a programme in Groupes & paiements
  customStatuses: [], // the agents' own statuses (CMCG Agent app): { id, label, days }
  channels: ["Appel entrant", "WhatsApp", "Visite au centre", "Recommandation", "Messenger / Instagram", "Fiche papier", "Autre"],
  lostReasons: ["Prix", "Horaires", "Formation", "Distance", "Projet abandonné", "Autre"],
  hours: { open: "11:00", lastSlot: "19:30", slotMinutes: 30, closedDays: [] },
  slotCapacity: 3, // RDVs the centre can receive in the same slot
  presets: { afternoon: "15:00", tomorrow: "11:00" },
  confirm: { enabled: true, dayBeforeAt: "17:00" },
  followUp: { suggestAfterMinutes: 120, minGapMinutes: 120 },
  reminders: { push: true, overdueAfterMinutes: 30 },
  rules: {}, // per formation id: { cities: [], online: false, levels: [], note: "" }
  goals: { team: { dailyContacts: 0, weeklyRdv: 0, monthlyRegistrations: 0 }, agents: {} },
  goalLog: [],
  permissions: { managerVerifiesRegistrations: true, managerReassigns: true, managerEditsConfig: false },
  // Pre-filled WhatsApp messages and the centre's details (address, Maps, video).
  center: { name: "CMCG", address: "", mapsUrl: "", videoUrl: "" },
  messages: DeskMessages.DEFAULT_MESSAGES,
  adminName: "Jawad", // named in the warning an agent reads before she changes an RDV already fixed
};
const GOAL_FIELDS = ["dailyContacts", "weeklyRdv", "monthlyRegistrations"];

function normalizeHours(input = {}) {
  const base = DEFAULT_CONFIG.hours;
  const open = /^\d{2}:\d{2}$/.test(input.open) ? input.open : base.open;
  const lastSlot = /^\d{2}:\d{2}$/.test(input.lastSlot) && input.lastSlot > open ? input.lastSlot : base.lastSlot;
  const slotMinutes = [15, 20, 30, 45, 60].includes(Number(input.slotMinutes)) ? Number(input.slotMinutes) : base.slotMinutes;
  const closedDays = (Array.isArray(input.closedDays) ? input.closedDays : []).filter((day) => WEEKDAYS.includes(day));
  return { open, lastSlot, slotMinutes, closedDays: [...new Set(closedDays)] };
}
function normalizeGoals(input = {}) {
  const one = (value = {}) => Object.fromEntries(GOAL_FIELDS.map((field) => [field, Math.max(0, Math.min(10000, Math.round(Number(value[field]) || 0)))]));
  const agents = {};
  Object.entries(input.agents || {}).forEach(([agentId, value]) => { if (/^[\w-]{1,80}$/.test(agentId)) agents[agentId] = one(value); });
  return { team: one(input.team), agents };
}
function normalizeRules(input = {}) {
  const out = {};
  Object.entries(input || {}).forEach(([formationId, rule]) => {
    if (!/^[\w-]{1,80}$/.test(formationId) || !rule || typeof rule !== "object") return;
    out[formationId] = {
      cities: uniqueList(rule.cities, 60),
      online: rule.online === true,
      levels: uniqueList(rule.levels, 30),
      note: clean(rule.note, 300),
      active: rule.active !== false,
    };
  });
  return out;
}
const isOtherCity = (name) => ["autre ville", "autre", "autres", "hors zone"].includes(fold(name));
// Cities of the zone, always followed by "Autre ville". The long list of the first
// version (suggestions only) becomes the zone: Tanger.
function normalizeCities(input) {
  let values = uniqueList(input === undefined ? DEFAULT_CONFIG.cities : input);
  if (values.length === FIRST_CITY_LIST.length && values.every((city, index) => city === FIRST_CITY_LIST[index])) values = [...DEFAULT_CONFIG.cities];
  const zone = values.filter((city) => !isOtherCity(city));
  return [...(zone.length ? zone : ["Tanger"]), OTHER_CITY];
}
const zoneCities = (cfg) => cfg.cities.filter((city) => !isOtherCity(city));
function normalizeLevels(input) {
  const values = uniqueList(input === undefined ? DEFAULT_CONFIG.levels : input);
  const first = values.length === FIRST_LEVEL_LIST.length && values.every((level, index) => level === FIRST_LEVEL_LIST[index]);
  return values.length && !first ? values : [...DEFAULT_CONFIG.levels];
}
// The agents' own statuses: a label on a prospect they talked to (like « Va réfléchir »),
// with a follow-up after `days` (0 = none). The real status stays « En discussion ».
function normalizeCustomStatuses(input) {
  const out = [];
  (Array.isArray(input) ? input : []).forEach((item) => {
    if (!item || typeof item !== "object") return;
    const id = String(item.id || "");
    const label = String(item.label ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!/^st_[a-z0-9]{6,16}$/.test(id) || !label || out.some((other) => other.id === id || fold(other.label) === fold(label))) return;
    out.push({ id, label, days: Math.max(0, Math.min(30, Math.round(Number(item.days) || 0))) });
  });
  return out.slice(0, 30);
}
function normalizeConfig(input = {}) {
  const src = input && typeof input === "object" ? input : {};
  const list = (key) => {
    const values = uniqueList(src[key] === undefined ? DEFAULT_CONFIG[key] : src[key]);
    return values.length ? values : [...DEFAULT_CONFIG[key]];
  };
  const time = (value, fallback) => (/^\d{2}:\d{2}$/.test(value || "") ? value : fallback);
  return {
    enabled: src.enabled === true,
    agents: uniqueList(src.agents, 50, 80),
    cities: normalizeCities(src.cities),
    levels: normalizeLevels(src.levels),
    extraFormations: uniqueList(src.extraFormations || [], 80, 80),
    customStatuses: normalizeCustomStatuses(src.customStatuses),
    channels: list("channels"),
    lostReasons: list("lostReasons"),
    hours: normalizeHours(src.hours),
    slotCapacity: Math.max(1, Math.min(50, Math.round(Number(src.slotCapacity) || DEFAULT_CONFIG.slotCapacity))),
    presets: { afternoon: time(src.presets?.afternoon, "15:00"), tomorrow: time(src.presets?.tomorrow, "11:00") },
    confirm: { enabled: src.confirm?.enabled !== false, dayBeforeAt: time(src.confirm?.dayBeforeAt, "17:00") },
    followUp: {
      suggestAfterMinutes: Math.max(15, Math.min(7 * 1440, Math.round(Number(src.followUp?.suggestAfterMinutes) || 120))),
      minGapMinutes: Math.max(0, Math.min(7 * 1440, Math.round(Number(src.followUp?.minGapMinutes ?? 120)))),
    },
    reminders: { push: src.reminders?.push !== false, overdueAfterMinutes: Math.max(5, Math.min(1440, Math.round(Number(src.reminders?.overdueAfterMinutes) || 30))) },
    rules: normalizeRules(src.rules),
    goals: normalizeGoals(src.goals || {}),
    goalLog: (Array.isArray(src.goalLog) ? src.goalLog : []).slice(-500),
    permissions: {
      managerVerifiesRegistrations: src.permissions?.managerVerifiesRegistrations !== false,
      managerReassigns: src.permissions?.managerReassigns !== false,
      managerEditsConfig: src.permissions?.managerEditsConfig === true,
    },
    center: DeskMessages.normalizeCenter(src.center),
    messages: DeskMessages.normalizeMessages(src.messages),
    adminName: src.adminName === undefined ? DEFAULT_CONFIG.adminName : clean(src.adminName, 40),
  };
}

// Adds the Desk collections to the CRM state (non-destructive: existing records
// are never removed or rewritten).
function normalizeDesk(state) {
  state.settings = state.settings || {};
  state.settings.desk = normalizeConfig(state.settings.desk || {});
  state.deskTasks = Array.isArray(state.deskTasks) ? state.deskTasks : [];
  state.deskAppointments = Array.isArray(state.deskAppointments) ? state.deskAppointments : [];
  state.deskNotices = Array.isArray(state.deskNotices) ? state.deskNotices.slice(-400) : [];
  state.deskImports = Array.isArray(state.deskImports) ? state.deskImports.slice(-200) : [];
  return state;
}
const configOf = (state) => state.settings?.desk || normalizeConfig({});

// Training programmes come from Groupes & paiements (state.programs); extra
// interests can be added in the Desk settings.
function formationsOf(state) {
  const cfg = configOf(state);
  const programs = (state.programs || []).filter((program) => program.name && program.active !== false).map((program) => ({ id: program.id, name: program.name, program: true }));
  const names = new Set(programs.map((item) => fold(item.name)));
  const extras = cfg.extraFormations.filter((name) => !names.has(fold(name))).map((name) => ({ id: `x-${fold(name).replace(/\s+/g, "-").slice(0, 60)}`, name, program: false }));
  return [...programs, ...extras].map((item) => ({ ...item, rule: cfg.rules[item.id] || null, active: cfg.rules[item.id]?.active !== false }));
}
function resolveFormation(state, body) {
  const all = formationsOf(state);
  const byId = all.find((item) => item.id === clean(body.formationId, 80));
  if (byId) return { formationId: byId.id, formation: byId.name };
  const text = clean(body.formation, 80);
  if (!text) return { formationId: "", formation: "" };
  const byName = all.find((item) => fold(item.name) === fold(text));
  return byName ? { formationId: byName.id, formation: byName.name } : { formationId: "", formation: text };
}

// ---------------------------------------------------------------- access
function deskEnabledFor(state, context) {
  if (process.env.SALES_DESK_DISABLED === "1") return false; // emergency kill switch, no deploy needed
  // Admin and manager always: they prepare and supervise the rollout.
  if (context.role === "admin" || context.role === "manager") return true;
  const cfg = configOf(state);
  if (context.role !== "sales" || !context.agentId || !cfg.enabled) return false;
  return !cfg.agents.length || cfg.agents.includes(context.agentId);
}
function actorOf(context) {
  return {
    role: ROLES.has(context.role) ? context.role : "sales",
    agentId: context.role === "sales" ? context.agentId || "" : "",
    by: context.label || context.username || context.role,
  };
}
const isSupervisor = (actor) => actor.role === "admin" || actor.role === "manager";
function canSeeLead(lead, actor) {
  if (!lead?.desk || lead.demo) return false;
  return isSupervisor(actor) || (actor.agentId && lead.agentId === actor.agentId);
}
function deskLeads(state) { return (state.crmLeads || []).filter((lead) => lead.desk && !lead.demo); }
function visibleLeads(state, actor) { return deskLeads(state).filter((lead) => canSeeLead(lead, actor)); }
function leadForActor(state, leadId, actor) {
  const lead = (state.crmLeads || []).find((item) => item.id === leadId);
  // Same answer for "missing" and "not yours": no enumeration of other agents' leads.
  if (!lead || !canSeeLead(lead, actor)) throw new DeskError(404, "Prospect introuvable");
  return lead;
}
function permission(state, actor, key) {
  if (actor.role === "admin") return true;
  return actor.role === "manager" && configOf(state).permissions[key] === true;
}

// ---------------------------------------------------------------- history (append-only)
function pushEvent(lead, type, details, actor, source = "human") {
  lead.history = Array.isArray(lead.history) ? lead.history : [];
  lead.history.push({ at: nowIso(), type, by: actor?.by || "", byRole: actor?.role || "", source, ...details });
}
// ---- The latest exchange, whichever side it came from ----------------------------------
// The agents' list follows WhatsApp's own: whoever was last in touch comes first.
//   lastInAt    her last message: every one of them (a « recontact » keeps its own 24 h rule, for the reports)
//   inbox       { count, at, text }: what she wrote and nobody has opened yet
//   lastRingAt  her last call, taken or not
//   lastChatAt  her discussion, seen open in WhatsApp itself (on this PC)
//   lastWaAt    a message or a call seen in WhatsApp's own list (made there, or on the phone)
// Dates only: none of them says that somebody was reached. And none changes the revision of
// the file: a status being noted while a message arrives is not refused.
const msOf = (value) => (value ? Date.parse(value) || 0 : 0);
const moved = (lead) => { lead.movedAt = nowIso(); }; // (the laptop's copy to the CRM follows it)
const FIRST_WORDS = 200;
// One more message from her. Read twice, or older than the last one: nothing changes.
function noteMessage(lead, { at = "", message = "" } = {}, nowMs = Date.now()) {
  const sent = Math.min(msOf(at) || nowMs, nowMs);
  if (sent <= Math.max(msOf(lead.lastInAt), lead.capture ? msOf(lead.firstReceivedAt) : 0)) return false;
  lead.lastInAt = nowIso(sent);
  // A message read late, when her discussion was opened since: already seen.
  if (sent > Math.max(msOf(lead.lastWhatsappAt), msOf(lead.lastChatAt), msOf(lead.lastWaAt))) lead.inbox = { count: Math.min(99, (Number(lead.inbox?.count) || 0) + 1), at: lead.lastInAt, text: clean(message, FIRST_WORDS) };
  moved(lead);
  return true;
}
// What she wrote has been opened. before: only what had been written by then (a message that
// arrives while the agent notes a status is not lost with it).
function readInbox(lead, before = "") {
  if (!lead.inbox || (before && msOf(lead.inbox.at) > msOf(before))) return false;
  delete lead.inbox;
  moved(lead);
  return true;
}
// Her discussion was on WhatsApp's own screen; exchange: a message or a call was seen in
// WhatsApp's list, made there or on the phone. Nothing goes in her history: it says neither
// what was said, nor that she was reached.
function noteChat(lead, { at = "", exchange = false } = {}, nowMs = Date.now()) {
  const field = exchange ? "lastWaAt" : "lastChatAt";
  const seen = Math.min(msOf(at) || nowMs, nowMs);
  if (seen <= msOf(lead[field])) return false;
  lead[field] = nowIso(seen);
  readInbox(lead, lead[field]);
  moved(lead);
  return true;
}
// When the status of a prospect was last said.
const notedMs = (lead) => Math.max(msOf(lead.statusAt), msOf(lead.lastCallAt), msOf(lead.lastContactAt), msOf(lead.outcome?.at));
// { at, kind }: in (she wrote), ring (she called), call and wa (from the app), chat (seen in WhatsApp),
// status, new, or old (an imported discussion: the import itself is not an exchange with her).
function lastExchange(lead) {
  const list = [
    ["in", Math.max(msOf(lead.lastInAt), msOf(lead.lastRecontactAt), msOf(lead.introReplyAt))], ["ring", msOf(lead.lastRingAt)], ["call", msOf(lead.lastTapAt)],
    ["wa", Math.max(msOf(lead.lastWhatsappAt), msOf(lead.lastMessage?.at), msOf(lead.lastWaAt))], ["chat", msOf(lead.lastChatAt)],
    ...(lead.archived ? [["old", msOf(lead.imported?.lastAt)]] : [["new", msOf(lead.createdAt)], ["status", notedMs(lead)]]),
  ];
  const last = list.reduce((best, item) => (item[1] > best[1] ? item : best), ["", 0]);
  return { at: last[1] ? nowIso(last[1]) : "", kind: last[0] };
}
// Out of the work lists (not interested, other city, an old discussion…) and in touch again: shown
// among the others, so that her status is changed without looking for her. Until a status is noted,
// and for a while only: a few hours, a day for an old discussion.
const BACK_LOST = 3 * HOUR;
const BACK_OLD = DAY;
const BACK_AFTER = 10 * MINUTE; // the "thank you" written just after « Pas intéressé » does not bring her back
function backInTouch(lead, nowMs = Date.now()) {
  const old = Boolean(lead.archived);
  if (!old && !LOST.has(lead.status) && !lead.doNotContact) return false;
  if (lead.inbox) return true;
  const { at, kind } = lastExchange(lead);
  if (!["in", "ring", "call", "wa", "chat"].includes(kind)) return false;
  const last = msOf(at);
  return nowMs - last < (old ? BACK_OLD : BACK_LOST) && last > (old ? msOf(lead.imported?.at) : Math.max(notedMs(lead), msOf(lead.doNotContactAt)) + BACK_AFTER);
}
function touch(lead, actor) {
  lead.rev = Number(lead.rev || 0) + 1;
  lead.updatedAt = nowIso();
  lead.lastEditBy = actor?.by || "";
}
// Concurrent editing: the client sends the revision it displayed. A different
// revision means someone else saved in between: refuse, never overwrite silently.
function checkRev(lead, rev) {
  if (rev === undefined || rev === null || rev === "") return;
  if (Number(rev) !== Number(lead.rev || 0)) {
    const when = casaTime(lead.updatedAt);
    throw new DeskError(409, `Cette fiche vient d'être modifiée${lead.lastEditBy ? ` par ${lead.lastEditBy}` : ""}${when ? ` à ${when}` : ""}. Vos changements n'ont pas été enregistrés : vérifiez la fiche puis recommencez.`, { conflict: true, leadId: lead.id, rev: lead.rev || 0 });
  }
}

// ---------------------------------------------------------------- phone & duplicates
function phoneCheck(raw) {
  const phone = Leads.normalizePhone(raw);
  if (!phone || phone.length < 8) return { phone: "", error: "Numéro incomplet : saisissez au moins 8 chiffres." };
  if (phone.length > 15) return { phone: "", error: "Numéro trop long." };
  if (phone.startsWith("212") && !/^212[5-8]\d{8}$/.test(phone)) return { phone, warning: "Format marocain inhabituel : vérifiez le numéro." };
  if (!phone.startsWith("212")) return { phone, warning: "Numéro étranger." };
  return { phone };
}
function phoneDisplay(phone) {
  const digits = String(phone || "");
  if (/^212\d{9}$/.test(digits)) return `0${digits.slice(3, 4)} ${digits.slice(4, 6)} ${digits.slice(6, 8)} ${digits.slice(8, 10)} ${digits.slice(10, 12)}`;
  return digits ? `+${digits}` : "";
}
// ---- Two numbers, and a WhatsApp name without a number --------------------------------
// phone is the first number, phone2 a second one. phoneUse says which serves what:
// { wa: 1 | 2, call: 1 | 2 } (WhatsApp, normal call). What is not assigned takes the first
// number there is. A prospect who wrote on WhatsApp without showing a number has
// phone "" and waName, until the agent asks for the number and types it.
const PHONE_CHANNELS = ["wa", "call"];
function phoneUseOf(lead) {
  const out = {};
  PHONE_CHANNELS.forEach((channel) => {
    const pick = Number(lead?.phoneUse?.[channel]) || 0;
    if ((pick === 1 && lead.phone) || (pick === 2 && lead.phone2)) out[channel] = pick;
  });
  return out;
}
// The number to use for "wa" (WhatsApp call, message, discussion) or "call" (SIM call); "" when she has none.
function phoneFor(lead, channel) {
  if (!lead) return "";
  const pick = phoneUseOf(lead)[channel === "wa" ? "wa" : "call"];
  if (pick === 2) return lead.phone2;
  if (pick === 1) return lead.phone;
  return lead.phone || lead.phone2 || "";
}
const numbersOf = (lead) => [lead?.phone, lead?.phone2].filter(Boolean);
// How she is named where a number is shown: her number, else her WhatsApp name.
const phoneLabel = (lead) => phoneDisplay(lead?.phone) || (lead?.waName ? `WhatsApp : ${lead.waName}` : "");
const NO_NUMBER = "Pas encore de numéro pour ce prospect : demandez-le-lui dans WhatsApp, puis saisissez-le dans la colonne Téléphone.";
function agentName(state, agentId) { return (state.agents || []).find((agent) => agent.id === agentId)?.name || ""; }
// Every lead (Desk or form/WhatsApp) and every student with this phone. Agents see
// who owns the record and its stage, not other agents' notes or history.
function findDuplicates(state, rawPhone, { excludeId = "", actor = null } = {}) {
  const phone = Leads.normalizePhone(rawPhone);
  if (!phone || phone.length < 8) return [];
  const out = [];
  (state.crmLeads || []).forEach((lead) => {
    if (lead.demo || lead.id === excludeId || (lead.phone !== phone && lead.phone2 !== phone)) return;
    const mine = actor ? (isSupervisor(actor) || lead.agentId === actor.agentId) : true;
    out.push({
      kind: "lead", id: lead.id, desk: Boolean(lead.desk), source: lead.origin === "laptop" ? "CMCG Agent (PC de l'agent)" : lead.desk ? "Sales Desk" : lead.source === "whatsapp" ? "WhatsApp" : "Formulaire Meta",
      name: clean(lead.name, 60).split(" ")[0] || "", ownerId: lead.agentId || "", ownerName: agentName(state, lead.agentId) || "Non attribué",
      status: lead.status, stage: STAGES[stageOf(lead)], createdAt: lead.createdAt, formation: mine ? lead.formation || "" : "", mine, canOpen: mine && Boolean(lead.desk),
    });
  });
  (state.students || []).forEach((student) => {
    if (Leads.normalizePhone(student.phone) !== phone) return;
    out.push({ kind: "student", id: student.id, name: clean(student.name, 60).split(" ")[0] || "", registeredAt: student.registeredAt || "", ownerName: agentName(state, student.agentId) || "" });
  });
  return out;
}

// ---------------------------------------------------------------- stage helpers
// « Inscrit » noted, the centre has not checked it yet. The status is still the one from before, "new" for
// someone who enrolled on the spot: nobody has to call this prospect any more.
const registering = (lead) => lead.registration?.status === "pending" && lead.status !== "registered";
function stageOf(lead) {
  if (registering(lead)) return "inscription";
  return STAGE_OF_STATUS[lead.status] || "nouveau";
}
function attempts(lead) { return (lead.history || []).filter((item) => item.type === "attempt"); }
function tasksOf(state, leadId, { open = false, types = null } = {}) {
  return (state.deskTasks || []).filter((task) => task.leadId === leadId && (!open || task.status === "open") && (!types || types.includes(task.type)));
}
function appointmentsOf(state, leadId) {
  return (state.deskAppointments || []).filter((appt) => appt.leadId === leadId).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}
function activeAppointment(state, leadId) {
  return appointmentsOf(state, leadId).filter((appt) => APPT_ACTIVE.has(appt.status)).pop() || null;
}
// One RDV per booking, however many times it was moved: the first RDV of the chain
// says when it was booked, the last one what became of it.
function rdvChains(appts) {
  const byId = new Map(appts.map((appt) => [appt.id, appt]));
  return appts.filter((appt) => !appt.rescheduledFrom || !byId.has(appt.rescheduledFrom)).map((first) => {
    let last = first;
    let moves = 0;
    for (let guard = 0; guard < 60 && last.rescheduledTo && byId.has(last.rescheduledTo); guard += 1) { last = byId.get(last.rescheduledTo); moves += 1; }
    return { first, last, moves, cancelled: last.status === "annule" };
  });
}
function computeNextAction(state, lead, nowMs = Date.now()) {
  if (registering(lead)) return { type: "verifier_inscription", dueAt: "" };
  const appt = activeAppointment(state, lead.id);
  if (appt && Date.parse(appt.startAt) < nowMs - 30 * MINUTE) return { type: "presence", dueAt: appt.startAt, appointmentId: appt.id };
  const open = tasksOf(state, lead.id, { open: true }).sort((a, b) => (a.dueAt || "9999").localeCompare(b.dueAt || "9999"));
  const task = open[0];
  if (task) return { type: task.type === "confirm_rdv" ? "confirmer_rdv" : "rappeler", dueAt: task.dueAt || "", taskId: task.id };
  if (appt) return { type: "aucune", dueAt: appt.startAt, appointmentId: appt.id };
  if (lead.doNotContact || CLOSED.has(lead.status)) return { type: "aucune", dueAt: "" };
  if (lead.archived) return { type: "ancien", dueAt: "" };
  if (introWaiting(lead, nowMs)) return { type: "attendre", dueAt: new Date(Date.parse(lead.outcome.at) + INTRO_WAIT).toISOString() };
  if (["new", "no_answer"].includes(lead.status)) return { type: "appeler", dueAt: "" };
  return { type: "aucune", dueAt: "" };
}
function refreshNextAction(state, lead) { lead.nextAction = computeNextAction(state, lead); }

// ---------------------------------------------------------------- tasks
function newTask(state, lead, { type, dueAt, note, appointmentId = "" }, actor) {
  const task = {
    id: newId("tsk"), leadId: lead.id, agentId: lead.agentId || "", type, dueAt: dueAt || "", status: "open",
    note: cleanNote(note, 500), appointmentId, createdAt: nowIso(), createdBy: actor.by, history: [], notifiedAt: "", overdueNotifiedAt: "",
  };
  state.deskTasks.push(task);
  return task;
}
function closeTasks(state, lead, types, status, actor, note) {
  const closed = [];
  tasksOf(state, lead.id, { open: true, types }).forEach((task) => {
    task.status = status;
    task[status === "done" ? "doneAt" : "cancelledAt"] = nowIso();
    task[status === "done" ? "doneBy" : "cancelledBy"] = actor.by;
    task.history.push({ at: nowIso(), by: actor.by, type: status, note: note || "" });
    closed.push(task);
  });
  return closed;
}
// Resolves a callback choice into a UTC time ("" = date à préciser).
function resolveDue(state, { preset, at }, nowMs = Date.now()) {
  const cfg = configOf(state);
  const today = casaDay(nowMs);
  const roundUp = (ms) => Math.ceil(ms / (5 * MINUTE)) * 5 * MINUTE;
  if (preset === "unscheduled") return "";
  if (preset === "30m") return nowIso(roundUp(nowMs + 30 * MINUTE));
  if (preset === "1h") return nowIso(roundUp(nowMs + HOUR));
  if (preset === "2h") return nowIso(roundUp(nowMs + 2 * HOUR));
  if (preset === "afternoon") {
    const target = Date.parse(casaToUtc(`${today}T${cfg.presets.afternoon}`));
    if (target - 10 * MINUTE > nowMs) return nowIso(target);
    const later = roundUp(nowMs + HOUR);
    if (casaTime(later) > cfg.hours.lastSlot || casaDay(later) !== today) throw new DeskError(400, "L'après-midi est passé : choisissez Demain ou une date précise.");
    return nowIso(later);
  }
  if (preset === "tomorrow") {
    let day = addDays(today, 1);
    for (let i = 0; i < 7 && cfg.hours.closedDays.includes(weekdayOf(day)); i += 1) day = addDays(day, 1);
    return casaToUtc(`${day}T${cfg.presets.tomorrow}`);
  }
  const iso = casaToUtc(clean(at, 20));
  if (!iso) throw new DeskError(400, "Choisissez une date et une heure valides.");
  const ms = Date.parse(iso);
  if (ms < nowMs - 5 * MINUTE) throw new DeskError(400, "Cette heure est déjà passée.");
  if (ms > nowMs + 366 * DAY) throw new DeskError(400, "Choisissez une date dans les 12 prochains mois.");
  return iso;
}
function scheduleCallback(state, lead, payload, actor, { talked = true } = {}) {
  const dueAt = resolveDue(state, payload);
  const note = cleanNote(payload.note, 500);
  const [existing] = tasksOf(state, lead.id, { open: true, types: ["callback", "follow_up"] });
  let task = existing;
  if (task) {
    task.history.push({ at: nowIso(), by: actor.by, type: "rescheduled", from: task.dueAt, to: dueAt, note });
    task.dueAt = dueAt;
    task.type = "callback";
    task.notifiedAt = "";
    task.overdueNotifiedAt = "";
    if (note) task.note = note;
  } else {
    task = newTask(state, lead, { type: "callback", dueAt, note }, actor);
  }
  if (["new", "no_answer", "contacted", "callback"].includes(lead.status)) {
    Leads.updateLead(state, lead, { status: "callback", callbackAt: dueAt ? casaLocal(dueAt) : "" }, actor.by);
  } else {
    lead.callbackAt = dueAt ? casaLocal(dueAt) : "";
  }
  if (talked) setOutcome(lead, "callback_requested", actor);
  pushEvent(lead, "callback_scheduled", { dueAt, unscheduled: !dueAt, taskId: task.id, note }, actor);
  return task;
}

// ---------------------------------------------------------------- appointments
function slotError(state, local, nowMs = Date.now()) {
  const cfg = configOf(state);
  const iso = casaToUtc(local);
  if (!iso) return "Choisissez une date et une heure valides pour le RDV.";
  const ms = Date.parse(iso);
  if (ms < nowMs - 5 * MINUTE) return "Cette heure est déjà passée.";
  if (ms > nowMs + 366 * DAY) return "Choisissez une date dans les 12 prochains mois.";
  const time = local.slice(11, 16);
  if (time < cfg.hours.open || time > cfg.hours.lastSlot) return `Le centre reçoit de ${cfg.hours.open} à ${cfg.hours.lastSlot} (dernier RDV).`;
  if (cfg.hours.closedDays.includes(weekdayOf(local.slice(0, 10)))) return "Le centre est fermé ce jour-là.";
  return "";
}
function conflictsFor(state, local, agentId, excludeIds = []) {
  const cfg = configOf(state);
  const same = (state.deskAppointments || []).filter((appt) => APPT_ACTIVE.has(appt.status) && appt.local === local && !excludeIds.includes(appt.id));
  const out = [];
  const agentClash = same.filter((appt) => agentId && appt.agentId === agentId);
  if (agentClash.length) out.push({ type: "agent", message: `${agentName(state, agentId) || "Cet agent"} a déjà un RDV à ${local.slice(11, 16)} ce jour-là.` });
  if (same.length >= cfg.slotCapacity) out.push({ type: "capacity", message: `Le créneau de ${local.slice(11, 16)} est complet (${same.length}/${cfg.slotCapacity} RDV).` });
  return out;
}
// An RDV already fixed is never undone quietly. Cancelling it, moving it, or closing
// the prospect on top of it asks the agent why: the reason is written in the RDV and
// in the history, where the admin reads it (CRM › Agent reports › RDV changed). The
// admin and the managers of the CRM are not asked. Without a reason nothing changes.
const RDV_REASON_MIN = 6; // letters and digits
const mustJustify = (actor) => !isSupervisor(actor);
function rdvChangeGuard(state, lead, payload, actor, effect, appointment = null) {
  const appt = appointment || activeAppointment(state, lead.id);
  if (!appt) return null;
  const reason = cleanNote(typeof payload?.rdvReason === "string" ? payload.rdvReason : "", 300).replace(/\s+/g, " ");
  const asked = mustJustify(actor);
  const letters = reason.toLocaleLowerCase("fr").replace(/[^\p{L}\p{N}]/gu, "");
  if (asked && (letters.length < RDV_REASON_MIN || new Set(letters).size < 3)) {
    throw new DeskError(400, "Ce RDV est déjà fixé : écrivez pourquoi vous le modifiez. L'administrateur voit chaque changement de RDV.", {
      needReason: true, effect, appointment: { id: appt.id, local: appt.local, status: appt.status, createdAt: appt.createdAt || "" },
    });
  }
  return { appt, reason, asked };
}
// The day the RDV was first booked, however many times it was moved since.
function firstBookedAt(state, appt) {
  const byId = new Map((state.deskAppointments || []).filter((item) => item.leadId === appt.leadId).map((item) => [item.id, item]));
  let first = appt;
  for (let guard = 0; guard < 60 && first.rescheduledFrom && byId.has(first.rescheduledFrom); guard += 1) first = byId.get(first.rescheduledFrom);
  return first.createdAt || "";
}
function bookAppointment(state, lead, payload, actor) {
  const local = clean(payload.at, 20);
  const error = slotError(state, local);
  if (error) throw new DeskError(400, error);
  let agentId = lead.agentId || "";
  if (isSupervisor(actor) && payload.agentId) {
    if (!(state.agents || []).some((agent) => agent.id === payload.agentId)) throw new DeskError(400, "Choisissez un agent valide.");
    agentId = payload.agentId;
  }
  const previous = activeAppointment(state, lead.id);
  const conflicts = conflictsFor(state, local, agentId, previous ? [previous.id] : []);
  if (conflicts.length && payload.force !== true) throw new DeskError(409, conflicts.map((item) => item.message).join(" "), { conflicts, canForce: true });
  if (previous && previous.local === local && (previous.agentId || "") === agentId) throw new DeskError(400, "Le RDV est déjà fixé à cette date et à cette heure.");
  const why = previous ? rdvChangeGuard(state, lead, payload, actor, "move", previous) : null;
  const note = cleanNote(payload.note, 500);
  const appt = {
    id: newId("rdv"), leadId: lead.id, agentId, startAt: casaToUtc(local), local, status: "fixe", note,
    createdAt: nowIso(), createdBy: actor.by, rescheduledFrom: previous?.id || "", rescheduledTo: "", forced: conflicts.length > 0,
    history: [{ at: nowIso(), by: actor.by, to: "fixe", note }],
  };
  if (previous) {
    previous.history.push({ at: nowIso(), by: actor.by, from: previous.status, to: "reporte", note: `Reporté au ${frLocal(local)}`, reason: why.reason });
    previous.status = "reporte";
    previous.rescheduledTo = appt.id;
    closeTasks(state, lead, ["confirm_rdv"], "cancelled", actor, "RDV reporté");
  }
  state.deskAppointments.push(appt);
  // Status through the shared lead logic (bookedAt, outcomes, history); the time is
  // set here because the Desk opening hours are configurable.
  if (lead.status !== "booked" && lead.status !== "registered") Leads.updateLead(state, lead, { status: "booked" }, actor.by);
  lead.appointmentAt = local;
  lead.remindedAt = "";
  if (!lead.bookedAt) lead.bookedAt = nowIso();
  Leads.syncLeadOutcomes(state, lead);
  closeTasks(state, lead, ["callback", "follow_up"], "done", actor, previous ? "RDV reporté" : "RDV fixé");
  lead.callbackAt = "";
  const cfg = configOf(state);
  const today = casaDay(Date.now());
  // Confirmation the day before, only when that moment is still ahead: an RDV
  // booked this evening for tomorrow was just agreed on the phone.
  const confirmAt = casaToUtc(`${addDays(local.slice(0, 10), -1)}T${cfg.confirm.dayBeforeAt}`);
  if (cfg.confirm.enabled && local.slice(0, 10) > today && Date.parse(confirmAt) > Date.now()) {
    newTask(state, lead, { type: "confirm_rdv", dueAt: confirmAt, appointmentId: appt.id, note: `RDV du ${frLocal(local)}` }, actor);
  }
  pushEvent(lead, previous ? "rdv_rescheduled" : "rdv_booked", {
    appointmentId: appt.id, startAt: appt.startAt, from: previous?.startAt || "", agentId, note, forced: appt.forced,
    ...(previous ? { reason: why.reason, asked: why.asked, bookedAt: firstBookedAt(state, previous) } : {}),
  }, actor);
  return appt;
}
function updateAppointment(state, appt, payload, actor, nowMs = Date.now()) {
  const lead = leadForActor(state, appt.leadId, actor);
  checkRev(lead, payload.rev);
  const action = clean(payload.action, 20);
  const note = cleanNote(payload.note, 500);
  const startMs = Date.parse(appt.startAt);
  const terminalFix = appt.status === "non_presente" && action === "visited"; // arrived late: allowed correction
  if (!APPT_ACTIVE.has(appt.status) && !terminalFix) throw new DeskError(400, `Ce RDV est déjà « ${APPT_STATUSES[appt.status]} ».`);
  const setStatus = (to, extra = {}) => {
    appt.history.push({ at: nowIso(), by: actor.by, from: appt.status, to, note, ...extra });
    appt.status = to;
  };
  let result = appt;
  if (action === "confirm") {
    setStatus("confirme");
    closeTasks(state, lead, ["confirm_rdv"], "done", actor, "RDV confirmé");
    setOutcome(lead, "answered", actor);
    pushEvent(lead, "rdv_confirmed", { appointmentId: appt.id, note }, actor);
  } else if (action === "to_confirm") {
    setStatus("a_confirmer");
    pushEvent(lead, "rdv_to_confirm", { appointmentId: appt.id, note }, actor);
  } else if (action === "reschedule") {
    result = bookAppointment(state, lead, { at: payload.at, note, agentId: payload.agentId || appt.agentId, force: payload.force, rdvReason: payload.rdvReason }, actor);
  } else if (action === "cancel") {
    const why = rdvChangeGuard(state, lead, payload, actor, "cancel", appt);
    setStatus("annule", { reason: why.reason });
    closeTasks(state, lead, ["confirm_rdv"], "cancelled", actor, "RDV annulé");
    const change = { appointmentAt: "" };
    if (lead.status === "booked") change.status = "contacted";
    Leads.updateLead(state, lead, change, actor.by);
    pushEvent(lead, "rdv_cancelled", { appointmentId: appt.id, startAt: appt.startAt, note, via: "cancel", reason: why.reason, asked: why.asked, bookedAt: firstBookedAt(state, appt) }, actor);
  } else if (action === "no_show") {
    if (startMs > nowMs) throw new DeskError(400, "Le RDV n'a pas encore eu lieu.");
    setStatus("non_presente");
    closeTasks(state, lead, ["confirm_rdv"], "cancelled", actor, "Non présenté");
    if (lead.status === "booked") Leads.updateLead(state, lead, { status: "callback" }, actor.by);
    const task = newTask(state, lead, { type: "follow_up", dueAt: nowIso(nowMs), note: "RDV manqué : relancer et proposer une nouvelle date" }, actor);
    pushEvent(lead, "rdv_no_show", { appointmentId: appt.id, startAt: appt.startAt, taskId: task.id, note }, actor);
  } else if (action === "visited") {
    if (startMs > nowMs + 2 * HOUR) throw new DeskError(400, "La visite ne peut être notée qu'à partir du jour du RDV.");
    setStatus("visite");
    closeTasks(state, lead, ["confirm_rdv", "follow_up"], "done", actor, "Visite effectuée");
    if (lead.status !== "registered") Leads.updateLead(state, lead, { status: "visited" }, actor.by);
    pushEvent(lead, "rdv_attended", { appointmentId: appt.id, startAt: appt.startAt, note }, actor);
  } else {
    throw new DeskError(400, "Action inconnue sur le RDV.");
  }
  refreshNextAction(state, lead);
  touch(lead, actor);
  return { appointment: result, lead };
}

// ---------------------------------------------------------------- fit (transparent rules)
function cityKey(value) { const key = fold(value); return TANGER_SPELLINGS.has(key) ? "tanger" : key; }
function sameCity(a, b) { return Boolean(cityKey(a)) && cityKey(a) === cityKey(b); }
function fitFor(state, lead) {
  const cfg = configOf(state);
  const rule = cfg.rules[lead.formationId] || null;
  const reasons = [];
  let geo = "ok";
  if (!rule?.online) {
    // The formation's own cities when it has some; otherwise the zone of the centre.
    const own = Boolean(rule?.cities.length);
    const accepted = own ? rule.cities : zoneCities(cfg);
    if (!lead.city) { geo = "inconnu"; reasons.push("Ville non renseignée"); }
    else if (!accepted.some((city) => sameCity(city, lead.city))) {
      geo = "hors_zone";
      reasons.push(own ? `${lead.formation || "Cette formation"} : villes acceptées ${rule.cities.join(", ")}` : `Hors zone : le centre reçoit les prospects de ${accepted.join(", ")}`);
    }
  }
  let level = "ok";
  if (isNoLevel(lead.level)) { level = "niveau"; reasons.push(`${NO_LEVEL} : ne remplit pas les conditions des formations`); }
  else if (rule && rule.levels.length) {
    if (!lead.level) { level = "inconnu"; reasons.push("Niveau non renseigné"); }
    else if (!rule.levels.some((item) => fold(item) === fold(lead.level))) { level = "niveau"; reasons.push(`Niveaux acceptés : ${rule.levels.join(", ")}`); }
  }
  const result = geo === "hors_zone" || level === "niveau" ? "non_eligible" : geo === "inconnu" || level === "inconnu" ? "a_verifier" : "eligible";
  if (!rule) reasons.push(`Aucune règle propre à cette formation : zone du centre (${zoneCities(cfg).join(", ")}), tous les niveaux sauf « ${NO_LEVEL} ».`);
  return { result, geo, level, reasons, rule };
}
function closeOutOfZone(state, lead, actor, why = null) {
  Leads.updateLead(state, lead, { status: "other_city", lostReason: `Hors zone (${lead.city})` }, actor.by);
  setQualification(lead, "hors_zone", lead.city, actor);
  cancelOpenWork(state, lead, actor, "Hors zone", why);
}
// The city has just been written on the sheet. "Autre ville" classifies a prospect
// still being worked at once (never one with an RDV, a visit or a registration);
// a city put back in the zone reopens a prospect that was closed only for that.
function applyZone(state, lead, actor) {
  const geo = fitFor(state, lead).geo;
  if (geo === "hors_zone" && ["new", "no_answer", "callback", "contacted"].includes(lead.status) && !activeAppointment(state, lead.id)) {
    closeOutOfZone(state, lead, actor);
    return "Autre ville : hors zone. Le prospect est classé non qualifié.";
  }
  if (geo !== "hors_zone" && lead.status === "other_city") {
    reopenLead(state, lead, actor, "Ville corrigée");
    return "Ville corrigée : le prospect est de nouveau actif.";
  }
  return "";
}
// The level has just been written on the sheet. "Sans niveau" classifies a prospect
// still being worked at once (never one with an RDV, a visit or a registration, nor an
// old contact); a level corrected afterwards reopens a prospect closed only for that.
function applyLevel(state, lead, actor) {
  if (lead.archived) return "";
  if (isNoLevel(lead.level)) {
    if (!["new", "no_answer", "callback", "contacted"].includes(lead.status) || activeAppointment(state, lead.id)) return "";
    Leads.updateLead(state, lead, { status: "not_qualified", lostReason: QUALIFICATIONS.niveau }, actor.by);
    setQualification(lead, "niveau", NO_LEVEL, actor);
    cancelOpenWork(state, lead, actor, NO_LEVEL);
    return `${NO_LEVEL} : le prospect est classé non qualifié.`;
  }
  if (lead.status === "not_qualified" && lead.qualification?.code === "niveau" && lead.qualification.reason === NO_LEVEL) {
    reopenLead(state, lead, actor, "Niveau corrigé");
    return "Niveau corrigé : le prospect est de nouveau actif.";
  }
  return "";
}
// Back to work: a prospect closed by mistake returns to the status it had before.
// Reminders and RDVs cancelled by the closing are not recreated.
function reopenLead(state, lead, actor, reason = "") {
  if (!LOST.has(lead.status)) throw new DeskError(400, "Ce prospect n'est pas clôturé.");
  const from = lead.status;
  const closing = [...(lead.history || [])].reverse().find((item) => item.type === "updated" && item.status?.to === from);
  const before = closing?.status?.from || "";
  const back = ["new", "no_answer", "contacted", "visited"].includes(before) ? before
    : ["callback", "booked"].includes(before) ? "contacted" // their reminder or RDV was cancelled
      : lead.lastContactAt ? "contacted" : "new";
  const kept = { callAttempts: lead.callAttempts, visitedAt: lead.visitedAt };
  Leads.updateLead(state, lead, { status: back, lostReason: "" }, actor.by);
  lead.callAttempts = kept.callAttempts; // a reopening is not a call
  if (kept.visitedAt) lead.visitedAt = kept.visitedAt;
  lead.lostReasonCode = "";
  lead.qualification = null;
  delete lead.interestedAt;
  pushEvent(lead, "reopened", { from, to: back, reason: clean(reason, 120) }, actor);
  return back;
}

// ---------------------------------------------------------------- status actions
function setOutcome(lead, code, actor) {
  lead.outcome = { code, at: nowIso(), by: actor.by };
}
function setQualification(lead, code, reason, actor) {
  const from = lead.qualification?.code || "";
  lead.qualification = { code, reason: clean(reason, 120), at: nowIso(), by: actor.by };
  if (from !== code) pushEvent(lead, "qualification", { from, to: code, reason: clean(reason, 120) }, actor);
}
function recordAttempt(lead, outcome, actor, note) {
  lead.callAttempts = Number(lead.callAttempts || 0) + 1;
  lead.lastCallAt = nowIso();
  if (!UNREACHED.has(outcome) && outcome !== "wrong_number") lead.lastContactAt = nowIso();
  setOutcome(lead, outcome, actor);
  pushEvent(lead, "attempt", { outcome, note }, actor);
}
// why: what rdvChangeGuard returned when the prospect had an RDV ({ reason, asked }).
function cancelOpenWork(state, lead, actor, reason, why = null) {
  closeTasks(state, lead, null, "cancelled", actor, reason);
  // Every RDV still active, not only the latest: a restored backup can leave two.
  const active = (state.deskAppointments || []).filter((item) => item.leadId === lead.id && APPT_ACTIVE.has(item.status));
  active.forEach((appt) => {
    appt.history.push({ at: nowIso(), by: actor.by, from: appt.status, to: "annule", note: reason, reason: why?.reason || "" });
    appt.status = "annule";
    pushEvent(lead, "rdv_cancelled", { appointmentId: appt.id, startAt: appt.startAt, via: reason, reason: why?.reason || "", asked: why?.asked === true, bookedAt: firstBookedAt(state, appt) }, actor);
  });
  if (lead.appointmentAt && active.length) lead.appointmentAt = "";
  lead.callbackAt = "";
}

// The one entry point behind the familiar paper words (RDV, BV, À rappeler…).
// Returns { lead, appointment?, task?, suggestion?, info? }.
function applyAction(state, lead, payload, actor, nowMs = Date.now()) {
  const action = clean(payload.action, 30);
  if (!ACTIONS.includes(action)) throw new DeskError(400, "Statut inconnu.");
  checkRev(lead, payload.rev);
  // A refused action (status removed, slot closed, hour already past, reason missing)
  // leaves the prospect exactly as it was: no call counted, no label lost.
  const before = JSON.stringify(lead);
  try {
    return runAction(state, lead, action, payload, actor, nowMs);
  } catch (error) {
    const saved = JSON.parse(before);
    Object.keys(lead).forEach((key) => { delete lead[key]; });
    Object.assign(lead, saved);
    throw error;
  }
}
// These statuses close the prospect: the RDV she has is cancelled with them.
const RDV_CLOSERS = new Set(["not_interested", "wrong_number", "not_qualified", "ad_mistake"]);
// "Autre ville": the exact city is optional (a city already written on the sheet and
// outside the zone is kept).
const otherCityOf = (state, lead, payload) => clean(payload.city, 60)
  || (lead.city && !zoneCities(configOf(state)).some((item) => sameCity(item, lead.city)) ? lead.city : OTHER_CITY);
function runAction(state, lead, action, payload, actor, nowMs) {
  const note = cleanNote(payload.note, 1000);
  const out = { lead };
  const prevStatus = lead.status;
  const closes = RDV_CLOSERS.has(action) || (action === "other_city" && fitFor(state, { ...lead, city: otherCityOf(state, lead, payload) }).geo === "hors_zone");
  const why = closes ? rdvChangeGuard(state, lead, payload, actor, "close") : null;
  if (lead.archived && action !== "note") wakeUp(lead, actor, "action");
  // Any other result ends the wait (RDV fixed, not interested, no answer...).
  if (action !== "note" && lead.waiting && !WAITING_OF_ACTION[action]) delete lead.waiting;
  switch (action) {
    case "location_wait":
    case "thinking": {
      const code = WAITING_OF_ACTION[action];
      const item = WAITING[code];
      recordAttempt(lead, "answered", actor, note);
      if (["new", "no_answer", "callback", "contacted"].includes(lead.status)) Leads.updateLead(state, lead, { status: "contacted", callbackAt: "" }, actor.by);
      closeTasks(state, lead, ["callback", "follow_up"], "done", actor, `A répondu : ${item.label}`);
      setQualification(lead, "qualifie", item.label, actor);
      lead.waiting = { code, at: nowIso(nowMs), by: actor.by };
      let day = addDays(casaDay(nowMs), item.days);
      for (let i = 0; i < 7 && configOf(state).hours.closedDays.includes(weekdayOf(day)); i += 1) day = addDays(day, 1);
      out.task = newTask(state, lead, { type: "follow_up", dueAt: casaToUtc(`${day}T${configOf(state).presets.tomorrow}`), note: item.label }, actor);
      pushEvent(lead, "waiting", { code, label: item.label, taskId: out.task.id }, actor);
      break;
    }
    case "custom": {
      const item = configOf(state).customStatuses.find((status) => status.id === clean(payload.statusId, 40));
      if (!item) throw new DeskError(400, "Statut inconnu (supprimé ?).");
      recordAttempt(lead, "answered", actor, note);
      if (["new", "no_answer", "callback", "contacted"].includes(lead.status)) Leads.updateLead(state, lead, { status: "contacted", callbackAt: "" }, actor.by);
      closeTasks(state, lead, ["callback", "follow_up"], "done", actor, `A répondu : ${item.label}`);
      lead.waiting = { code: "perso", id: item.id, label: item.label, at: nowIso(nowMs), by: actor.by };
      if (item.days) {
        let day = addDays(casaDay(nowMs), item.days);
        for (let i = 0; i < 7 && configOf(state).hours.closedDays.includes(weekdayOf(day)); i += 1) day = addDays(day, 1);
        out.task = newTask(state, lead, { type: "follow_up", dueAt: casaToUtc(`${day}T${configOf(state).presets.tomorrow}`), note: item.label }, actor);
      }
      pushEvent(lead, "waiting", { code: "perso", label: item.label, taskId: out.task?.id || "" }, actor);
      break;
    }
    case "rdv": {
      // Booking first: a refused slot (hours, conflict) leaves the lead untouched.
      out.appointment = bookAppointment(state, lead, payload, actor);
      recordAttempt(lead, "answered", actor, note);
      break;
    }
    case "bv":
    case "no_answer":
    case "busy": {
      const outcome = action === "bv" ? "voicemail" : action;
      if (lead.status === "new") Leads.updateLead(state, lead, { status: "no_answer" }, actor.by);
      if (lead.status === "no_answer" && prevStatus === "new") lead.callAttempts = Math.max(0, Number(lead.callAttempts || 0) - 1); // updateLead already counted it
      recordAttempt(lead, outcome, actor, note);
      // A suggestion only: nothing is scheduled without the agent's click.
      const cfg = configOf(state);
      out.suggestion = { preset: "custom", at: casaLocal(Math.ceil((nowMs + cfg.followUp.suggestAfterMinutes * MINUTE) / (5 * MINUTE)) * 5 * MINUTE), label: `Rappeler dans ${Math.round(cfg.followUp.suggestAfterMinutes / 60) || 1} h ?` };
      break;
    }
    case "wa_intro": {
      // Declared by the agent: an introduction (text or voice message) was sent on
      // WhatsApp. A contact attempt, not a call and not an answer. Only for a prospect
      // nobody has reached yet: later on, the status already says more than "intro sent".
      if (!["new", "no_answer"].includes(lead.status)) throw new DeskError(400, "L'intro WhatsApp concerne un prospect pas encore joint. Choisissez un autre statut.");
      if (lead.status === "new") Leads.updateLead(state, lead, { status: "no_answer" }, actor.by);
      if (lead.status === "no_answer" && prevStatus === "new") lead.callAttempts = Math.max(0, Number(lead.callAttempts || 0) - 1); // updateLead already counted it
      recordAttempt(lead, "wa_intro", actor, note);
      lead.introReplyAt = "";
      out.info = "Intro WhatsApp notée : on attend sa réponse. Le prospect sort de « À contacter » pendant 24 h.";
      break;
    }
    case "callback": {
      const talked = payload.talked !== false;
      if (talked) recordAttempt(lead, "callback_requested", actor, note);
      out.task = scheduleCallback(state, lead, payload, actor, { talked });
      break;
    }
    case "interested": {
      recordAttempt(lead, "answered", actor, note);
      lead.interestedAt = nowIso(nowMs);
      if (["new", "no_answer", "callback"].includes(lead.status)) Leads.updateLead(state, lead, { status: "contacted" }, actor.by);
      const done = closeTasks(state, lead, ["callback", "follow_up"], "done", actor, "Rappel effectué : a répondu");
      if (done.length) pushEvent(lead, "callback_completed", { taskId: done[0].id }, actor);
      break;
    }
    case "not_interested": {
      recordAttempt(lead, "not_interested", actor, note);
      const reason = clean(payload.reason, 60);
      Leads.updateLead(state, lead, { status: "not_interested", lostReason: reason }, actor.by);
      lead.lostReasonCode = reason;
      setQualification(lead, "non_interesse", reason, actor);
      if (payload.doNotContact === true && !lead.doNotContact) {
        lead.doNotContact = true;
        lead.doNotContactAt = nowIso();
        pushEvent(lead, "do_not_contact", { on: true }, actor);
      }
      cancelOpenWork(state, lead, actor, "Pas intéressé", why);
      break;
    }
    case "other_city": {
      const city = otherCityOf(state, lead, payload);
      if (city !== lead.city) { pushEvent(lead, "edited", { field: "city", from: lead.city || "", to: city }, actor); lead.city = city; }
      const fit = fitFor(state, lead);
      out.fit = fit;
      if (fit.geo === "hors_zone") {
        closeOutOfZone(state, lead, actor, why);
      } else {
        out.info = `${city} est acceptée pour ${lead.formation || "cette formation"} : le prospect reste actif.`;
      }
      break;
    }
    case "wrong_number": {
      recordAttempt(lead, "wrong_number", actor, note);
      Leads.updateLead(state, lead, { status: "wrong_number" }, actor.by);
      setQualification(lead, "numero_invalide", "", actor);
      cancelOpenWork(state, lead, actor, "Numéro incorrect", why);
      break;
    }
    case "not_qualified": {
      const code = ["mauvais_profil", "mauvaise_formation", "niveau", "autre"].includes(payload.qualification) ? payload.qualification : "autre";
      Leads.updateLead(state, lead, { status: "not_qualified", lostReason: QUALIFICATIONS[code] }, actor.by);
      setQualification(lead, code, payload.reason, actor);
      cancelOpenWork(state, lead, actor, "Non qualifié", why);
      break;
    }
    case "ad_mistake": {
      // The person says the click on the ad was a mistake: not a prospect. Kept apart
      // from the other "not qualified" reasons, it says something about the ad.
      Leads.updateLead(state, lead, { status: "not_qualified", lostReason: QUALIFICATIONS.clic_erreur }, actor.by);
      setQualification(lead, "clic_erreur", "", actor);
      cancelOpenWork(state, lead, actor, "Clic par erreur", why);
      break;
    }
    case "visited": {
      // Last steps happen at the centre, not on a call. The person came: with an RDV
      // that RDV becomes "visite effectuée"; without one the visit is noted as it is.
      if (lead.status === "registered") { out.info = "Ce prospect est déjà inscrit."; break; }
      if (lead.status === "visited") { out.info = "La visite est déjà notée."; break; }
      const appt = activeAppointment(state, lead.id) || appointmentsOf(state, lead.id).filter((item) => item.status === "non_presente").pop() || null;
      // Noted before the day of the RDV: the date she was given is set aside, so the
      // agent says why (same rule as an RDV moved or cancelled).
      const early = appt && APPT_ACTIVE.has(appt.status) && Date.parse(appt.startAt) > nowMs + 2 * HOUR ? rdvChangeGuard(state, lead, payload, actor, "early", appt) : null;
      if (LOST.has(lead.status)) { lead.qualification = null; lead.lostReasonCode = ""; }
      if (appt) {
        appt.history.push({ at: nowIso(), by: actor.by, from: appt.status, to: "visite", note, ...(early ? { reason: early.reason, early: true } : {}) });
        appt.status = "visite";
      }
      closeTasks(state, lead, ["confirm_rdv", "follow_up"], "done", actor, "Visite effectuée");
      Leads.updateLead(state, lead, { status: "visited", lostReason: "" }, actor.by);
      if (appt) pushEvent(lead, "rdv_attended", { appointmentId: appt.id, startAt: appt.startAt, note, ...(early ? { early: true, reason: early.reason, asked: early.asked, bookedAt: appt.createdAt || "" } : {}) }, actor);
      else pushEvent(lead, "visit", { note }, actor); // came without an RDV
      out.info = "Visite notée : venu au centre, pas encore inscrit.";
      break;
    }
    case "reopen": {
      const back = reopenLead(state, lead, actor, note);
      out.info = `Prospect rouvert : ${STAGES[STAGE_OF_STATUS[back]] || "actif"}.`;
      break;
    }
    case "registered": {
      // Registration happens at the centre, never at the end of a call: the Desk offers
      // it from the prospect's window, not among the call results.
      // "Inscrit" chosen by an agent is a request, not revenue: an authorised role
      // links it to a real student record (Groupes & paiements) before the CRM
      // treats the lead as registered.
      if (lead.status === "registered" || lead.registration?.status === "verified") { out.info = "Inscription déjà vérifiée."; break; }
      if (lead.registration?.status !== "pending") {
        lead.registration = { status: "pending", requestedAt: nowIso(), requestedBy: actor.by, note };
        pushEvent(lead, "registration_requested", { note }, actor);
        addNotice(state, { to: "managers", type: "registration", leadId: lead.id, text: `${actor.by} indique une inscription : à vérifier dans Groupes & paiements.` });
      }
      out.info = "Inscription notée « à vérifier ». Elle comptera comme inscrite une fois liée à la fiche étudiant et au paiement.";
      break;
    }
    case "note": {
      if (!note) throw new DeskError(400, "La note est vide.");
      pushEvent(lead, "note", { note }, actor);
      break;
    }
    default:
      break;
  }
  // Her message was in the window where the status was noted: nothing is left to open.
  if (!["note", "reopen"].includes(action) && payload.inboxAt !== "") readInbox(lead, clean(payload.inboxAt, 40));
  if (note && action !== "note" && !["rdv", "callback", "bv", "no_answer", "busy", "wa_intro", "interested", "not_interested", "wrong_number", "registered", "reopen", "visited"].includes(action)) pushEvent(lead, "note", { note }, actor);
  refreshNextAction(state, lead);
  touch(lead, actor);
  return out;
}

// ---------------------------------------------------------------- create / edit
function createProspect(state, body, actor) {
  const cfg = configOf(state);
  const clientRef = clean(body.clientRef, 64);
  if (clientRef) {
    // Double submit on a slow network: return the lead already created.
    const already = deskLeads(state).find((lead) => lead.clientRef === clientRef && canSeeLead(lead, actor));
    if (already) return { lead: already, replay: true };
  }
  // She wrote on WhatsApp without showing a number: her WhatsApp name stands for it until
  // the agent has the number. The same name twice is the same person.
  const waName = clean(body.waName, 80);
  const nameOnly = Boolean(waName) && !String(body.phone || "").trim();
  const check = nameOnly ? { phone: "" } : phoneCheck(body.phone);
  if (check.error) throw new DeskError(400, check.error, { field: "phone" });
  if (nameOnly) {
    const twin = deskLeads(state).find((lead) => !lead.phone && fold(lead.waName) === fold(waName));
    if (twin) throw new DeskError(409, canSeeLead(twin, actor) ? "Ce nom WhatsApp est déjà dans votre liste." : "Ce nom WhatsApp est déjà suivi par un autre agent.", { field: "phone", leadId: canSeeLead(twin, actor) ? twin.id : "" });
  }
  const duplicates = nameOnly ? [] : findDuplicates(state, check.phone, { actor });
  const leadDupes = duplicates.filter((item) => item.kind === "lead");
  if (leadDupes.length && !(isSupervisor(actor) && body.force === true)) {
    throw new DeskError(409, "Ce numéro existe déjà dans le CRM.", { duplicates });
  }
  const studentDupes = duplicates.filter((item) => item.kind === "student");
  if (studentDupes.length && body.confirmStudent !== true) {
    throw new DeskError(409, "Ce numéro appartient déjà à un étudiant inscrit.", { duplicates, student: true });
  }
  let agentId = actor.agentId;
  if (isSupervisor(actor)) {
    agentId = clean(body.agentId, 80);
    if (agentId && !(state.agents || []).some((agent) => agent.id === agentId)) throw new DeskError(400, "Choisissez un agent valide.");
  }
  if (!isSupervisor(actor) && !agentId) throw new DeskError(403, "Ce compte n'est relié à aucun agent.");
  const at = nowIso();
  // When the message really arrived (WhatsApp capture): response times stay honest.
  // Only a past time within 30 days is accepted.
  const receivedMs = Date.parse(body.receivedAt || "");
  const received = Number.isFinite(receivedMs) && receivedMs <= Date.now() + 60 * 1000 && receivedMs >= Date.now() - 30 * DAY
    ? new Date(Math.min(receivedMs, Date.now())).toISOString() : at;
  const { formationId, formation } = resolveFormation(state, body);
  const channel = cfg.channels.find((item) => fold(item) === fold(body.channel)) || clean(body.channel, 40) || "";
  const adCode = cleanCode(body.adCode);
  const capture = ["listener", "sweep", "manual"].includes(body.capture) ? body.capture : "";
  const lead = {
    id: newId("lea"), desk: true, source: "desk", channel, externalId: "", clientRef,
    phone: check.phone, phoneRaw: clean(body.phone, 40), ...(waName ? { waName } : {}), name: clean(body.name, 80), email: "",
    city: clean(body.city, 60), level: clean(body.level, 60), formationId, formation,
    interests: formation ? [{ formationId, formation, at, by: actor.by }] : [],
    createdAt: received, firstReceivedAt: received, status: "new", statusAt: received, agentId, assignedAt: agentId ? received : "",
    adCode, capture, receivedApprox: received !== at && body.receivedApprox === true, firstMessage: cleanNote(body.firstMessage, 500),
    appointmentAt: "", bookedAt: "", remindedAt: "", callbackAt: "", callAttempts: 0, notes: "",
    creativeId: "", adSetId: "", campaignId: "", attributionSource: "",
    // Provenance: only what the agent declared. No campaign or placement is inferred.
    attribution: adCode ? { provenance: "code_in_message", channel, adCode } : { provenance: "declared_by_agent", channel },
    outcome: null, qualification: null, nextAction: { type: "appeler", dueAt: "" }, doNotContact: false, registration: null,
    history: [], rev: 0, updatedAt: at, lastEditBy: actor.by,
  };
  pushEvent(lead, "created", { channel, agentId, phoneWarning: check.warning || "", ...(nameOnly ? { noNumber: true } : {}), ...(capture ? { capture } : {}), ...(adCode ? { adCode } : {}) }, actor, capture === "listener" ? "listener" : "human");
  if (agentId && agentId !== actor.agentId) pushEvent(lead, "assigned", { to: agentId, toName: agentName(state, agentId) }, actor);
  state.crmLeads.push(lead);
  const note = cleanNote(body.note, 1000);
  let result = { lead };
  if (body.action) {
    // A refused first status adds nobody: she corrects and adds again.
    try {
      result = applyAction(state, lead, { ...(body.actionPayload || {}), action: body.action, note }, actor);
    } catch (error) {
      const at = state.crmLeads.indexOf(lead);
      if (at >= 0) state.crmLeads.splice(at, 1);
      throw error;
    }
  } else {
    if (note) pushEvent(lead, "note", { note }, actor);
    // Added with "Autre ville": classified at once (a paper sheet keeps its own status).
    if (lead.city && body.skipZone !== true) { const info = applyZone(state, lead, actor); if (info) result.info = info; }
    if (lead.level && body.skipZone !== true) { const info = applyLevel(state, lead, actor); if (info) result.info = [result.info, info].filter(Boolean).join(" "); }
    refreshNextAction(state, lead);
    touch(lead, actor);
  }
  if (agentId && agentId !== actor.agentId) addNotice(state, { to: agentId, type: "assigned", leadId: lead.id, text: `Nouveau prospect attribué par ${actor.by}.` });
  return { ...result, lead, warning: check.warning || "", duplicates: studentDupes };
}

// A call that came in on the agent's phone (laptop app, phone on the USB cable): what the
// phone itself said, nothing more. answered: the call was taken (its result is still hers to
// note). Otherwise it was missed, or refused from the laptop, and the prospect goes to
// « À rappeler »: now for a missed call, in 10 minutes for one she refused. callback: false
// leaves that to the caller (someone unknown who has just been added as a new prospect).
const REFUSED_CALLBACK_MIN = 10;
function logIncoming(state, lead, { channel = "call", answered = false, refused = false, callback = true } = {}, actor, nowMs = Date.now()) {
  const taken = answered === true;
  const declined = refused === true && !taken;
  const whatsapp = channel === "wacall";
  if (lead.archived) wakeUp(lead, actor, "incoming_call");
  if (taken) lead.lastTapAt = nowIso(nowMs);
  lead.lastRingAt = nowIso(nowMs);
  pushEvent(lead, "incoming", { channel: "call", ...(whatsapp ? { via: "whatsapp" } : {}), answered: taken, ...(declined ? { refused: true } : {}) }, actor, "phone");
  let task = null;
  if (!taken && callback !== false && !lead.doNotContact) {
    const due = nowMs + (declined ? REFUSED_CALLBACK_MIN * MINUTE : 0);
    task = scheduleCallback(state, lead, { at: casaLocal(due), note: `Appel ${whatsapp ? "WhatsApp " : ""}${declined ? "refusé" : "manqué"} à ${casaTime(nowMs)}` }, actor, { talked: false });
  }
  touch(lead, actor);
  return { task };
}

// A known prospect writes again (WhatsApp). Counted once per quiet period: while
// the agent is already talking with the person (activity in the last 24 h),
// new messages are normal conversation, not a recontact. Puts the lead back in the
// agent's queue with a follow-up due now. Returns { recorded, heard }: heard says that the
// message itself is new (it counts as unread until her discussion is opened).
function recordRecontact(state, lead, { at = "", message = "", capture = "" } = {}, actor, nowMs = Date.now()) {
  const atMs = Number.isFinite(Date.parse(at)) ? Math.min(Date.parse(at), nowMs) : nowMs;
  // (a screenshot shows the last line of a discussion, hers or the agent's: not counted as a message)
  let heard = capture === "sweep" ? false : noteMessage(lead, { at, message }, nowMs);
  const lastActivity = Math.max(
    Date.parse(lead.createdAt || 0) || 0,
    Date.parse(lead.lastCallAt || 0) || 0,
    Date.parse(lead.lastRecontactAt || 0) || 0,
    ...(lead.history || []).filter((item) => !["recontact", "tap"].includes(item.type)).map((item) => Date.parse(item.at) || 0),
  );
  // The answer to the intro is what the agent is waiting for: recorded whatever the
  // delay (the 24 h rule is for a conversation already under way).
  const intro = introOf(lead);
  const answersIntro = Boolean(intro) && !lead.introReplyAt && atMs > Date.parse(intro.at);
  // An old discussion (the whole WhatsApp list, imported: nothing is known of it, and nothing
  // was done on it here) who writes now is a new prospect, received now: « Nouveau », with
  // its flame and its first-contact clock. Only a message received by the app does that.
  const untouched = (lead.history || []).every((item) => ["created", "imported"].includes(item.type))
    && !(state.deskTasks || []).some((task) => task.leadId === lead.id) && !(state.deskAppointments || []).some((appt) => appt.leadId === lead.id);
  if (lead.archived && lead.imported?.kind === "old_chat" && untouched && !lead.doNotContact) {
    const iso = new Date(atMs).toISOString();
    lead.archived = false;
    Object.assign(lead, { status: "new", statusAt: iso, createdAt: iso, firstReceivedAt: iso, assignedAt: lead.agentId ? iso : "", lastRecontactAt: iso, firstMessage: cleanNote(message, 500), nextAction: { type: "appeler", dueAt: "" } });
    if (["listener", "sweep", "manual"].includes(capture)) lead.capture = capture;
    pushEvent(lead, "reactivated", { why: "new_message", message: cleanNote(message, 300) }, actor, capture === "listener" ? "listener" : "human");
    delete lead.inbox; // her first message, like that of any new prospect
    touch(lead, actor);
    return { recorded: true, heard, task: null, fresh: true };
  }
  // (an old contact, out of the work lists, always comes back when she writes: the 24 h
  // rule is for a conversation under way)
  if (!answersIntro && !lead.archived && atMs - lastActivity < DAY) return { recorded: false, heard };
  if (capture === "sweep") heard = noteMessage(lead, { at, message }, nowMs);
  lead.lastRecontactAt = new Date(atMs).toISOString();
  if (answersIntro) lead.introReplyAt = lead.lastRecontactAt;
  pushEvent(lead, "recontact", { channel: "WhatsApp", capture: ["listener", "sweep", "manual"].includes(capture) ? capture : "", message: cleanNote(message, 300), ...(answersIntro ? { reply: "intro" } : {}) }, actor, capture === "listener" ? "listener" : "human");
  if (lead.archived) wakeUp(lead, actor, "recontact");
  if (lead.doNotContact) { touch(lead, actor); return { recorded: true, heard, task: null }; }
  const open = tasksOf(state, lead.id, { open: true, types: ["callback", "follow_up"] });
  let task = open[0] || null;
  const due = new Date(nowMs).toISOString();
  if (task) { if (!task.dueAt || Date.parse(task.dueAt) > nowMs) { task.history.push({ at: nowIso(), by: actor.by, type: "rescheduled", from: task.dueAt, to: due, note: "A réécrit" }); task.dueAt = due; task.notifiedAt = ""; task.overdueNotifiedAt = ""; } }
  else task = newTask(state, lead, { type: "follow_up", dueAt: due, note: answersIntro ? "A répondu à l'intro WhatsApp : appeler" : "A réécrit sur WhatsApp" }, actor);
  refreshNextAction(state, lead);
  touch(lead, actor);
  return { recorded: true, heard, task };
}

// The ad code read later: the "Ref:" of a new message from a known prospect, or of
// the chat read on screen. Only on a prospect that has none: a code is never replaced.
function setAdCode(state, lead, code, actor, { capture = "" } = {}) {
  const adCode = cleanCode(code);
  if (!adCode || lead.adCode) return false;
  lead.adCode = adCode;
  lead.attribution = { provenance: "code_in_message", channel: lead.channel || "", adCode };
  const how = ["listener", "sweep", "chat"].includes(capture) ? capture : "";
  pushEvent(lead, "ad_code", { adCode, ...(how ? { capture: how } : {}) }, actor, how === "listener" ? "listener" : "human");
  touch(lead, actor);
  return true;
}

const EDITABLE = ["phone", "name", "level", "formation", "city", "channel", "notes"];
// A prospect known by her WhatsApp name only gives her number, and it is the number of a
// prospect already followed: the same person. What the name-only file holds (the WhatsApp
// name, her message, the ad code) goes to the file that has the number, and the name-only
// file is removed. Only when nothing was done on it: no RDV, no reminder, no result noted.
function nameOnlyUntouched(state, lead) {
  return !lead.phone && Boolean(lead.waName) && !lead.registration && !lead.studentId
    && (lead.history || []).every((item) => ["created", "recontact", "edited"].includes(item.type))
    && !(state.deskTasks || []).some((task) => task.leadId === lead.id) && !(state.deskAppointments || []).some((appt) => appt.leadId === lead.id);
}
function joinNameOnly(state, lead, other, actor) {
  other.waName = lead.waName;
  // Her message first (it brings her back to « Aujourd'hui » unless a conversation is under way), then the rest.
  recordRecontact(state, other, { at: lead.lastRecontactAt || lead.firstReceivedAt || lead.createdAt, message: lead.firstMessage || "", capture: lead.capture || "" }, actor);
  if (msOf(lead.lastInAt) > msOf(other.lastInAt)) other.lastInAt = lead.lastInAt;
  ["lastChatAt", "lastWaAt"].forEach((field) => { if (msOf(lead[field]) > msOf(other[field])) other[field] = lead[field]; });
  if (lead.inbox && msOf(lead.inbox.at) >= msOf(other.inbox?.at)) other.inbox = lead.inbox;
  if (!other.adCode && lead.adCode) setAdCode(state, other, lead.adCode, actor, { capture: lead.capture || "" });
  if (lead.notes && !other.notes) other.notes = lead.notes;
  pushEvent(other, "joined", { waName: lead.waName, from: lead.id, message: cleanNote(lead.firstMessage, 300) }, actor);
  touch(other, actor);
  state.crmLeads = (state.crmLeads || []).filter((item) => item.id !== lead.id);
  // Remembered so the laptop's sync removes the CRM's copy too.
  state.deskRemoved = [...(Array.isArray(state.deskRemoved) ? state.deskRemoved : []), { id: lead.id, at: nowIso() }].slice(-5000);
  return { lead: other, joined: true, removedId: lead.id, info: `Même personne que ${other.name || phoneDisplay(other.phone)} : les deux fiches sont réunies.` };
}
function editProspect(state, lead, body, actor) {
  checkRev(lead, body.rev);
  // « Ne plus contacter » cancels the RDV she has: the agent says why first.
  const why = body.doNotContact === true && !lead.doNotContact ? rdvChangeGuard(state, lead, body, actor, "close") : null;
  const changes = [];
  const set = (field, value) => {
    const from = lead[field] ?? "";
    if (String(from) === String(value)) return;
    lead[field] = value;
    changes.push({ field, from: field === "notes" ? "" : from, to: field === "notes" ? "" : value });
  };
  const useBefore = phoneUseOf(lead);
  if (body.phone !== undefined) {
    const check = phoneCheck(body.phone);
    if (check.error) throw new DeskError(400, check.error, { field: "phone" });
    if (check.phone !== lead.phone) {
      const dupes = findDuplicates(state, check.phone, { excludeId: lead.id, actor }).filter((item) => item.kind === "lead");
      if (dupes.length && !lead.phone && lead.waName) {
        const other = deskLeads(state).find((item) => item.id === dupes[0].id);
        if (other && canSeeLead(other, actor)) {
          if (nameOnlyUntouched(state, lead)) return joinNameOnly(state, lead, other, actor);
          throw new DeskError(409, `Ce numéro est déjà celui de ${other.name || "un prospect"} dans votre liste : c'est la même personne. Continuez sur sa fiche.`, { duplicates: dupes, field: "phone" });
        }
      }
      if (dupes.length) throw new DeskError(409, "Ce numéro existe déjà dans le CRM.", { duplicates: dupes, field: "phone" });
      lead.phoneRaw = clean(body.phone, 40);
    }
    if (check.phone === lead.phone2) throw new DeskError(400, "C'est déjà son deuxième numéro.", { field: "phone" });
    set("phone", check.phone);
  }
  if (body.phone2 !== undefined) {
    if (!String(body.phone2 || "").trim()) {
      if (lead.phone2) { set("phone2", ""); lead.phone2Raw = ""; }
    } else {
      const check = phoneCheck(body.phone2);
      if (check.error) throw new DeskError(400, check.error, { field: "phone2" });
      if (check.phone === lead.phone) throw new DeskError(400, "Le deuxième numéro est le même que le premier.", { field: "phone2" });
      if (!lead.phone) throw new DeskError(400, "Saisissez d'abord le premier numéro.", { field: "phone" });
      if (check.phone !== lead.phone2) {
        const dupes = findDuplicates(state, check.phone, { excludeId: lead.id, actor }).filter((item) => item.kind === "lead");
        if (dupes.length) throw new DeskError(409, "Ce numéro existe déjà dans le CRM.", { duplicates: dupes, field: "phone2" });
        lead.phone2Raw = clean(body.phone2, 40);
      }
      set("phone2", check.phone);
    }
  }
  if (body.phoneUse !== undefined || body.phone2 !== undefined || body.phone !== undefined) {
    // Which number for WhatsApp, which for a normal call: 1, 2, or not said (the first there is).
    const asked = body.phoneUse && typeof body.phoneUse === "object" && !Array.isArray(body.phoneUse) ? body.phoneUse : lead.phoneUse || {};
    const before = useBefore;
    const next = phoneUseOf({ phone: lead.phone, phone2: lead.phone2, phoneUse: asked });
    const said = (use) => PHONE_CHANNELS.map((channel) => `${channel === "wa" ? "WhatsApp" : "Appel"} : ${use[channel] ? `n° ${use[channel]}` : "au choix"}`).join(" · ");
    if (JSON.stringify(next) !== JSON.stringify(lead.phoneUse || {})) {
      if (said(before) !== said(next)) changes.push({ field: "phoneUse", from: said(before), to: said(next) });
      if (Object.keys(next).length) lead.phoneUse = next; else delete lead.phoneUse;
    }
  }
  if (body.name !== undefined) set("name", clean(body.name, 80));
  if (body.level !== undefined) set("level", clean(body.level, 60));
  if (body.city !== undefined) set("city", clean(body.city, 60));
  if (body.channel !== undefined) set("channel", clean(body.channel, 40));
  if (body.notes !== undefined) set("notes", cleanNote(body.notes, 1000));
  if (body.formation !== undefined || body.formationId !== undefined) {
    const { formationId, formation } = resolveFormation(state, body);
    set("formationId", formationId);
    set("formation", formation);
    if (formation && !(lead.interests || []).some((item) => fold(item.formation) === fold(formation))) {
      lead.interests = [...(lead.interests || []), { formationId, formation, at: nowIso(), by: actor.by }];
    }
  }
  if (body.doNotContact !== undefined) {
    const on = body.doNotContact === true;
    if (on !== Boolean(lead.doNotContact)) {
      lead.doNotContact = on;
      lead.doNotContactAt = on ? nowIso() : "";
      pushEvent(lead, "do_not_contact", { on }, actor);
      if (on) {
        const hadRdv = Boolean(activeAppointment(state, lead.id));
        cancelOpenWork(state, lead, actor, "Ne plus contacter", why);
        // Her RDV has just been cancelled: she is no longer shown (nor counted) as « RDV ».
        if (hadRdv && lead.status === "booked") Leads.updateLead(state, lead, { status: "contacted" }, actor.by);
      }
    }
  }
  changes.forEach((change) => pushEvent(lead, "edited", change, actor));
  const cityChanged = changes.some((change) => change.field === "city");
  const levelChanged = changes.some((change) => change.field === "level");
  const info = [cityChanged ? applyZone(state, lead, actor) : "", cityChanged || levelChanged ? applyLevel(state, lead, actor) : ""].filter(Boolean).join(" ");
  if (changes.length || body.doNotContact !== undefined) {
    refreshNextAction(state, lead);
    touch(lead, actor);
  }
  return { lead, changed: changes.map((item) => item.field), info };
}
// One contact, several course interests (e.g. Comptabilité, then Executive RH).
function addInterest(state, lead, body, actor) {
  checkRev(lead, body.rev);
  const { formationId, formation } = resolveFormation(state, body);
  if (!formation) throw new DeskError(400, "Choisissez une formation.");
  if (!(lead.interests || []).some((item) => fold(item.formation) === fold(formation))) {
    lead.interests = [...(lead.interests || []), { formationId, formation, at: nowIso(), by: actor.by }];
    pushEvent(lead, "interest_added", { formation }, actor);
    if (!lead.formation) { lead.formation = formation; lead.formationId = formationId; }
    touch(lead, actor);
  }
  return { lead };
}
function logTap(state, lead, channel, actor, { template = "", label = "", auto = null } = {}) {
  const kind = channel === "whatsapp" ? "whatsapp" : "call";
  // A tap only proves a link was opened, never that a conversation happened: a
  // pre-filled message is "opened in WhatsApp", the agent sends it herself.
  if (kind === "call") lead.lastTapAt = nowIso(); else lead.lastWhatsappAt = nowIso();
  if (!["call", "dialled"].includes(channel)) readInbox(lead); // WhatsApp opened on her discussion (a normal call does not show it)
  moved(lead);
  const details = { channel: kind };
  // A WhatsApp call is a call (same outcome popover), opened through WhatsApp.
  if (channel === "wacall") details.via = "whatsapp";
  // The number shown as a QR code: the agent dials it on her own phone.
  if (channel === "qrcall") details.via = "qr";
  // A normal call made on the phone itself, read in the phone's own list of calls.
  if (channel === "dialled") details.via = "dialled";
  if (kind === "whatsapp" && template === "perso") { // an agent's own quick message (laptop app)
    details.template = "perso";
    details.label = clean(label, 60) || "Message perso";
  } else if (kind === "whatsapp" && (template === "position" || template === "vocal")) {
    // Laptop app, phone on the USB cable: the phone itself sent its position, or the
    // voice message it recorded, after WhatsApp took it.
    details.template = template;
    details.label = template === "vocal" ? "Message vocal" : "Localisation actuelle";
    details.via = "phone";
  } else if (kind === "whatsapp" && template === "file") {
    details.template = "file";
    details.label = clean(label, 60) || "Fichier";
  } else if (kind === "whatsapp" && template) {
    // The 📍 button falls back to the default "localisation" text when the admin removed it.
    const message = configOf(state).messages.find((item) => item.id === template)
      || (template === "localisation" ? DeskMessages.DEFAULT_MESSAGES.find((item) => item.id === template) : null);
    if (message) {
      details.template = message.id;
      details.label = message.label;
      lead.lastMessage = { id: message.id, when: message.when, at: nowIso() };
    }
  }
  // Laptop app only: it pasted the message and pressed Enter itself in the verified
  // chat. Still "sent from this PC", never "received" or "read".
  if (auto && kind === "whatsapp" && details.template && details.template !== "file") {
    details.auto = { text: auto.text === true, files: Math.max(0, Math.min(6, Math.round(Number(auto.files) || 0))), filesSeen: auto.filesSeen === true };
    // Sent by the phone on the USB cable (its WhatsApp), not by WhatsApp on the PC.
    if (auto.via === "phone") details.via = "phone";
  }
  pushEvent(lead, "tap", details, actor);
  return { lead };
}
function updateTask(state, task, payload, actor) {
  const lead = leadForActor(state, task.leadId, actor);
  if (task.status !== "open") throw new DeskError(400, "Cette tâche est déjà clôturée.");
  const action = clean(payload.action, 20);
  const note = cleanNote(payload.note, 500);
  if (action === "done") {
    task.status = "done"; task.doneAt = nowIso(); task.doneBy = actor.by;
    task.history.push({ at: nowIso(), by: actor.by, type: "done", note });
    pushEvent(lead, "task_done", { taskId: task.id, taskType: task.type, note }, actor);
  } else if (action === "cancel") {
    task.status = "cancelled"; task.cancelledAt = nowIso(); task.cancelledBy = actor.by;
    task.history.push({ at: nowIso(), by: actor.by, type: "cancelled", note });
    pushEvent(lead, "task_cancelled", { taskId: task.id, taskType: task.type, note }, actor);
    if (task.type === "callback" && lead.callbackAt) lead.callbackAt = "";
  } else if (action === "snooze" || action === "reschedule") {
    const dueAt = resolveDue(state, { preset: payload.preset, at: payload.at });
    task.history.push({ at: nowIso(), by: actor.by, type: action, from: task.dueAt, to: dueAt, note });
    task.dueAt = dueAt;
    task.snoozed = Number(task.snoozed || 0) + (action === "snooze" ? 1 : 0);
    task.notifiedAt = "";
    task.overdueNotifiedAt = "";
    if (task.type === "callback") lead.callbackAt = dueAt ? casaLocal(dueAt) : "";
    pushEvent(lead, "task_rescheduled", { taskId: task.id, taskType: task.type, dueAt, note }, actor);
  } else {
    throw new DeskError(400, "Action inconnue sur la tâche.");
  }
  refreshNextAction(state, lead);
  touch(lead, actor);
  return { task, lead };
}

// ---------------------------------------------------------------- supervision
function assignLead(state, lead, agentId, actor) {
  if (!permission(state, actor, "managerReassigns")) throw new DeskError(403, "Réservé au responsable.");
  if (agentId && !(state.agents || []).some((agent) => agent.id === agentId)) throw new DeskError(400, "Choisissez un agent valide.");
  if (agentId === (lead.agentId || "")) return { lead, moved: false };
  const from = lead.agentId || "";
  lead.agentId = agentId;
  lead.assignedAt = nowIso();
  tasksOf(state, lead.id, { open: true }).forEach((task) => { task.agentId = agentId; });
  appointmentsOf(state, lead.id).filter((appt) => APPT_ACTIVE.has(appt.status)).forEach((appt) => { appt.agentId = agentId; });
  pushEvent(lead, "reassigned", { from, fromName: agentName(state, from), to: agentId, toName: agentName(state, agentId) }, actor);
  if (agentId) addNotice(state, { to: agentId, type: "assigned", leadId: lead.id, text: `Prospect attribué par ${actor.by}.` });
  touch(lead, actor);
  return { lead, moved: true };
}
function paymentsFor(state, studentId) {
  const student = (state.students || []).find((item) => item.id === studentId);
  if (!student) return null;
  const paid = (state.payments || []).filter((payment) => payment.studentId === studentId && payment.status !== "cancelled" && payment.status !== "refunded")
    .reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
  const total = Number(student.totalDue) || 0;
  return { studentId, studentName: student.name, registeredAt: student.registeredAt, programId: student.programId, total, paid, remaining: Math.max(0, total - paid), paidAny: paid > 0 };
}
function verifyRegistration(state, lead, body, actor) {
  if (!permission(state, actor, "managerVerifiesRegistrations")) throw new DeskError(403, "Seul un rôle autorisé peut vérifier une inscription.");
  checkRev(lead, body.rev);
  if (body.decision === "reject") {
    if (lead.registration?.status !== "pending") throw new DeskError(400, "Aucune inscription en attente.");
    lead.registration = { ...lead.registration, status: "rejected", decidedAt: nowIso(), decidedBy: actor.by, reason: clean(body.reason, 200) };
    pushEvent(lead, "registration_rejected", { reason: clean(body.reason, 200) }, actor);
    refreshNextAction(state, lead);
    touch(lead, actor);
    return { lead };
  }
  const student = (state.students || []).find((item) => item.id === clean(body.studentId, 80));
  if (!student) throw new DeskError(400, "Choisissez la fiche étudiant (Groupes & paiements).");
  const other = (state.crmLeads || []).find((item) => item.id !== lead.id && item.studentId === student.id);
  if (other) throw new DeskError(409, "Cette fiche étudiant est déjà liée à un autre prospect.");
  if (student.crmLeadId && student.crmLeadId !== lead.id) throw new DeskError(409, "Cette fiche étudiant est déjà liée à un autre prospect.");
  lead.studentId = student.id;
  student.crmLeadId = lead.id; // additive link, nothing else on the student changes
  lead.registration = { ...(lead.registration || {}), status: "verified", decidedAt: nowIso(), decidedBy: actor.by, studentId: student.id };
  if (lead.status !== "registered") Leads.updateLead(state, lead, { status: "registered" }, actor.by);
  closeTasks(state, lead, null, "done", actor, "Inscription vérifiée");
  pushEvent(lead, "registration_verified", { studentId: student.id, paidAny: Boolean(paymentsFor(state, student.id)?.paidAny) }, actor);
  refreshNextAction(state, lead);
  touch(lead, actor);
  return { lead, payment: paymentsFor(state, student.id) };
}

// ---------------------------------------------------------------- notices & reminders
function addNotice(state, { to, type, text, leadId = "" }) {
  state.deskNotices = Array.isArray(state.deskNotices) ? state.deskNotices : [];
  state.deskNotices.push({ id: newId("ntc"), to, type, text: clean(text, 200), leadId, at: nowIso(), readAt: "" });
  if (state.deskNotices.length > 400) state.deskNotices = state.deskNotices.slice(-400);
}
function noticesFor(state, actor) {
  return (state.deskNotices || []).filter((notice) => (isSupervisor(actor) ? notice.to === "managers" : notice.to === actor.agentId));
}
// Server worker: tasks reaching their time (and overdue ones, once) become push
// jobs. Idempotent: each task is marked so a restart or a retry never repeats it.
// agentId: only that agent's reminders (the laptop app, one account at a time).
function collectReminders(state, nowMs = Date.now(), { agentId = "" } = {}) {
  const cfg = configOf(state);
  const jobs = [];
  (state.deskTasks || []).forEach((task) => {
    if (task.status !== "open" || !task.dueAt || !task.agentId) return;
    if (agentId && task.agentId !== agentId) return;
    const due = Date.parse(task.dueAt);
    if (!Number.isFinite(due) || due > nowMs) return;
    const lead = (state.crmLeads || []).find((item) => item.id === task.leadId);
    if (!lead || !lead.desk || lead.origin === "laptop") return; // a laptop prospect: reminded on the laptop
    const firstName = clean(lead.name, 40).split(" ")[0] || "un prospect";
    if (!task.notifiedAt) {
      if (nowMs - due > 6 * HOUR) { task.notifiedAt = nowIso(nowMs); return; } // too old: listed in the CRM, no late push
      task.notifiedAt = nowIso(nowMs);
      jobs.push({ taskId: task.id, agentId: task.agentId, leadId: lead.id, kind: "due", title: `⏰ ${TASK_TYPES[task.type] || "Rappel"} : ${firstName}`, body: `Prévu à ${casaTime(task.dueAt)}. Ouvrez le Sales Desk.` });
    } else if (!task.overdueNotifiedAt && nowMs - due >= cfg.reminders.overdueAfterMinutes * MINUTE && nowMs - due < 12 * HOUR) {
      task.overdueNotifiedAt = nowIso(nowMs);
      jobs.push({ taskId: task.id, agentId: task.agentId, leadId: lead.id, kind: "overdue", title: `🔴 En retard : ${firstName}`, body: `${TASK_TYPES[task.type] || "Rappel"} prévu à ${casaTime(task.dueAt)}.` });
    }
  });
  return jobs;
}

// ---------------------------------------------------------------- filters & queue
const FILTERS = [
  ["tous", "Tous"], ["messages", "Messages non lus"], ["nouveaux", "Nouveaux"], ["a_contacter", "À contacter"], ["intro", "Intro WhatsApp"], ["a_rappeler", "À rappeler"],
  ["rappels_retard", "Rappels en retard"], ["qualifies", "Qualifiés"], ["interesses", "Intéressés"], ["localisation", "Localisation"], ["reflexion", "Va réfléchir"], ["rdv_aujourdhui", "RDV aujourd'hui"], ["rdv_a_venir", "RDV à venir"],
  ["rdv_manques", "RDV manqués"], ["rdv_a_noter", "RDV passés : présence à noter"], ["visites", "Venus, pas inscrits"], ["inscrits", "Inscrits"], ["sans_reponse", "Sans réponse / BV"],
  ["non_interesses", "Non intéressés"], ["non_qualifies", "Non qualifiés"], ["hors_zone", "Hors zone"],
  ["anciens_rdv", "Anciens RDV"], ["anciens_clients", "Anciens clients"], ["anciennes_discussions", "Anciennes discussions"],
];
function flagsFor(state, lead, nowMs = Date.now(), cache = null) {
  const today = casaDay(nowMs);
  const tasks = cache?.tasks.get(lead.id) || tasksOf(state, lead.id, { open: true });
  const appts = cache?.appts.get(lead.id) || appointmentsOf(state, lead.id);
  const pastKey = (kind) => (kind === "old_client" ? "anciens_clients" : kind === "old_chat" ? "anciennes_discussions" : "anciens_rdv");
  const unread = lead.inbox ? ["messages"] : [];
  // An old contact: only in its own list(s), e.g. both an old RDV and an old client.
  if (lead.archived) return ["tous", ...unread, ...new Set([lead.imported, ...(lead.importTags || [])].filter(Boolean).map((item) => pastKey(item.kind)))];
  const flags = ["tous", ...unread];
  const attemptsCount = cache ? (lead.callAttempts || 0) : attempts(lead).length;
  const active = appts.filter((appt) => APPT_ACTIVE.has(appt.status));
  if (lead.status === "new" && !attemptsCount && !lead.callAttempts && !registering(lead)) flags.push("nouveaux");
  // An intro sent on WhatsApp: not to be contacted again while the answer is awaited.
  if (["new", "no_answer"].includes(lead.status) && !lead.doNotContact && !active.length && !introWaiting(lead, nowMs) && !registering(lead)) flags.push("a_contacter");
  if (introOf(lead) && !lead.introReplyAt && !lead.doNotContact) flags.push("intro");
  const callbacks = tasks.filter((task) => task.status === "open" && ["callback", "follow_up"].includes(task.type));
  // (the status says it too: the reminder ticked off, the prospect stays in the list her label names)
  if (callbacks.length || (lead.status === "callback" && !registering(lead) && !lead.doNotContact)) flags.push("a_rappeler");
  if (tasks.some((task) => task.status === "open" && task.dueAt && Date.parse(task.dueAt) < nowMs)) flags.push("rappels_retard");
  // « Qualifiés »: whoever answered and is not classed out, at any step up to « Inscrit ». Then one list per
  // result of a conversation, so that what an agent marks is found above the table; "perso:<name>" for her own.
  if (!LOST.has(lead.status) && !lead.doNotContact) {
    if (["contacted", "booked", "visited", "registered"].includes(lead.status) || registering(lead) || (lead.status === "callback" && lead.lastContactAt)) flags.push("qualifies");
    if (lead.status === "contacted") flags.push(WAITING[lead.waiting?.code] ? lead.waiting.code : lead.waiting?.code === "perso" && lead.waiting.label ? `perso:${String(lead.waiting.label).slice(0, 40)}` : "interesses");
  }
  if (appts.some((appt) => appt.local?.slice(0, 10) === today && !["annule", "reporte"].includes(appt.status))) flags.push("rdv_aujourdhui");
  if (active.some((appt) => Date.parse(appt.startAt) > nowMs)) flags.push("rdv_a_venir");
  if (active.some((appt) => Date.parse(appt.startAt) < nowMs - 30 * MINUTE)) flags.push("rdv_a_noter"); // came or not: nobody has said it yet
  const last = appts[appts.length - 1];
  if (last && last.status === "non_presente" && !active.length && lead.status !== "visited" && lead.status !== "registered") flags.push("rdv_manques");
  if (lead.status === "visited") flags.push("visites");
  if (lead.status === "registered" || lead.registration?.status === "pending") flags.push("inscrits");
  if (UNREACHED.has(lead.outcome?.code) && lead.outcome.code !== "wa_intro" && !CLOSED.has(lead.status)) flags.push("sans_reponse");
  if (lead.status === "not_interested") flags.push("non_interesses");
  if (lead.status === "not_qualified" || lead.status === "wrong_number") flags.push("non_qualifies");
  if (lead.status === "other_city" || lead.qualification?.code === "hors_zone") flags.push("hors_zone");
  // Already a prospect, and also found in an old WhatsApp list: shown in that list as well.
  [lead.imported, ...(lead.importTags || [])].filter(Boolean).forEach((item) => { const key = pastKey(item.kind); if (!flags.includes(key)) flags.push(key); });
  return flags;
}
function indexBy(list, key) {
  const map = new Map();
  list.forEach((item) => { const id = item[key]; if (!map.has(id)) map.set(id, []); map.get(id).push(item); });
  return map;
}
// PROSPECT SUIVANT: one ordered list with the reason for each place, so the agent
// (and the manager) can see why. Groups, in order:
// 1 overdue commitments, 2 unread messages then callbacks due now, 3 RDV confirmations,
// 4 new uncontacted (oldest first, so older leads are never skipped),
// 5 regular follow-ups (longest without contact first).
function buildQueue(state, actor, nowMs = Date.now()) {
  const cfg = configOf(state);
  // Laptop prospects (copied to the CRM) are worked in the CMCG Agent app, not here.
  const leads = visibleLeads(state, actor).filter((lead) => !lead.doNotContact && !CLOSED.has(lead.status) && !lead.archived && lead.origin !== "laptop");
  const ids = new Set(leads.map((lead) => lead.id));
  const byId = new Map(leads.map((lead) => [lead.id, lead]));
  const tasks = (state.deskTasks || []).filter((task) => task.status === "open" && ids.has(task.leadId));
  const items = [];
  const seen = new Set();
  const add = (lead, group, reason, extra = {}) => {
    if (!lead || seen.has(lead.id)) return;
    seen.add(lead.id);
    items.push({ leadId: lead.id, group, reason, ...extra });
  };
  const ago = (ms) => {
    const minutes = Math.max(0, Math.round(ms / MINUTE));
    if (minutes < 60) return `${minutes} min`;
    if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`;
    return `${Math.round(minutes / 1440)} j`;
  };
  const dated = tasks.filter((task) => task.dueAt).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  // 1. Overdue: tasks more than 15 min late, and past RDVs without attendance.
  const pastAppts = (state.deskAppointments || []).filter((appt) => ids.has(appt.leadId) && APPT_ACTIVE.has(appt.status) && Date.parse(appt.startAt) < nowMs - 30 * MINUTE);
  const overdue = [
    ...dated.filter((task) => Date.parse(task.dueAt) < nowMs - 15 * MINUTE).map((task) => ({ at: task.dueAt, task })),
    ...pastAppts.map((appt) => ({ at: appt.startAt, appt })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  overdue.forEach(({ task, appt, at }) => {
    if (task) add(byId.get(task.leadId), 1, `En retard de ${ago(nowMs - Date.parse(at))} : ${TASK_TYPES[task.type]}`, { taskId: task.id });
    else add(byId.get(appt.leadId), 1, `RDV de ${casaTime(appt.startAt)} passé : noter la présence`, { appointmentId: appt.id });
  });
  // 2. Someone wrote and nobody has opened the message yet; then the callbacks due now
  // (within 15 minutes either side).
  leads.filter((lead) => lead.inbox).sort((a, b) => String(a.inbox.at).localeCompare(String(b.inbox.at)))
    .forEach((lead) => add(lead, 2, `Message non lu, reçu il y a ${ago(nowMs - msOf(lead.inbox.at))} : répondre`));
  dated.filter((task) => task.type !== "confirm_rdv" && Math.abs(Date.parse(task.dueAt) - nowMs) <= 15 * MINUTE)
    .forEach((task) => add(byId.get(task.leadId), 2, `${TASK_TYPES[task.type]} prévu à ${casaTime(task.dueAt)}`, { taskId: task.id }));
  // 3. RDV confirmations that are due.
  dated.filter((task) => task.type === "confirm_rdv" && Date.parse(task.dueAt) <= nowMs + 15 * MINUTE)
    .forEach((task) => add(byId.get(task.leadId), 3, `Confirmer le RDV (${task.note || ""})`.replace(" ()", ""), { taskId: task.id }));
  // 4. New, never attempted: the messages of today first (oldest first), then the older
  // ones, oldest first: none is forgotten. A lead that asked to be called later waits for its time.
  const fresh = leads.filter((lead) => lead.status === "new" && !lead.callAttempts && !registering(lead) && !(Date.parse(lead.dueAt || "") > nowMs))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const today = casaDay(nowMs);
  fresh.filter((lead) => casaDay(lead.createdAt) === today)
    .forEach((lead) => add(lead, 4, `Message d'aujourd'hui${lead.receivedApprox ? "" : ` (${casaTime(lead.createdAt)})`}, en attente depuis ${ago(nowMs - Date.parse(lead.createdAt))}`));
  fresh.filter((lead) => casaDay(lead.createdAt) !== today)
    .forEach((lead, index, list) => add(lead, 4, `Nouveau, en attente depuis ${ago(nowMs - Date.parse(lead.createdAt))}${index === 0 && list.length > 1 ? " (le plus ancien)" : ""}`));
  // 5. Follow-ups: no future commitment, last contact long enough ago.
  const busy = new Set(tasks.filter((task) => task.dueAt && Date.parse(task.dueAt) > nowMs + 15 * MINUTE).map((task) => task.leadId));
  (state.deskAppointments || []).filter((appt) => APPT_ACTIVE.has(appt.status) && Date.parse(appt.startAt) >= nowMs - 30 * MINUTE).forEach((appt) => busy.add(appt.leadId));
  leads.filter((lead) => ["no_answer", "contacted", "callback"].includes(lead.status) && !registering(lead) && !busy.has(lead.id))
    .map((lead) => ({ lead, last: Date.parse(lead.lastCallAt || lead.lastContactAt || lead.statusAt || lead.createdAt) || 0 }))
    .filter((row) => nowMs - row.last >= (introOf(row.lead) && !row.lead.introReplyAt ? INTRO_WAIT : cfg.followUp.minGapMinutes * MINUTE))
    .sort((a, b) => a.last - b.last)
    .forEach((row) => add(row.lead, 5, introOf(row.lead) && !row.lead.introReplyAt ? `Intro WhatsApp sans réponse depuis ${ago(nowMs - row.last)} : appeler` : `Relance : dernier contact il y a ${ago(nowMs - row.last)}`));
  // Unscheduled callbacks ("date à préciser") stay in their own queue, listed after.
  tasks.filter((task) => !task.dueAt).forEach((task) => add(byId.get(task.leadId), 6, "Rappel sans date : à préciser", { taskId: task.id }));
  return items.slice(0, 300);
}

// ---------------------------------------------------------------- old WhatsApp lists
// An agent's WhatsApp Business labels ("RDV", "Paid"), read from her screen: people
// she dealt with before the Desk. Kept apart so nothing mixes:
// - their own lists (Anciens RDV / Anciens clients), out of the work lists, out of
//   PROSPECT SUIVANT, out of the new-lead, response-time and ad figures;
// - nothing invented: an old RDV is a mark, not an appointment (its date and the
//   visit are unknown); "paid" is declared, never a payment;
// - a number already known is never duplicated: it only gets the mark;
// - one batch per import, which can be undone.
// The first real action (or a message from the person) brings an old contact back to work.
// old_chat: every discussion she had before the app, whatever came of it (unknown). They are
// not new prospects: no flame, no "Nouveau"; a message heard later brings one back to work.
const IMPORT_KINDS = { old_rdv: "Ancien RDV (liste WhatsApp)", old_client: "Ancien client (déclaré, liste WhatsApp)", old_chat: "Ancienne discussion (liste WhatsApp)" };
function wakeUp(lead, actor, why) {
  lead.archived = false;
  pushEvent(lead, "reactivated", { why }, actor);
}
function importWhatsAppList(state, body, actor, { dryRun = false } = {}) {
  const kind = IMPORT_KINDS[body.kind] ? body.kind : "";
  if (!kind) throw new DeskError(400, "Choisissez la liste : anciens RDV, anciens clients ou anciennes discussions.");
  if (!actor.agentId) throw new DeskError(403, "Ce compte n'est relié à aucun agent.");
  const label = clean(body.label, 40) || (kind === "old_rdv" ? "RDV" : kind === "old_chat" ? "Discussions" : "Paid");
  const rows = Array.isArray(body.rows) ? body.rows.slice(0, 2000) : [];
  if (!rows.length) throw new DeskError(400, "Aucun contact à importer.");
  const batchId = newId("imp");
  const at = nowIso();
  const report = { batchId, kind, label, total: rows.length, created: 0, tagged: 0, already: 0, skipped: [] };
  const byPhone = new Map(deskLeads(state).flatMap((lead) => numbersOf(lead).map((number) => [number, lead])));
  const seen = new Set();
  // Old discussions only: someone WhatsApp shows by a name, without a number, comes in under
  // that name (her number is typed later). The marked lists (RDV, Paid) need the number.
  const byWaName = new Map(deskLeads(state).filter((lead) => !lead.phone && lead.waName).map((lead) => [fold(lead.waName), lead]));
  const pastOf = (lead, lastAt) => {
    // Not a new lead: no "Nouveau", no first-contact clock.
    lead.status = "contacted";
    lead.imported = { batchId, kind, label, at, lastAt };
    lead.archived = true;
    lead.nextAction = { type: "ancien", dueAt: "" };
    pushEvent(lead, "imported", { kind, label, batchId, lastAt }, actor);
  };
  rows.forEach((row) => {
    const name = clean(row?.name, 80);
    if (kind === "old_chat" && name && !String(row?.phone || "").trim()) {
      const key = fold(name);
      if (!key || seen.has(`name:${key}`)) return;
      seen.add(`name:${key}`);
      const known = byWaName.get(key) || deskLeads(state).find((lead) => fold(lead.name) === key);
      if (known) { if (canSeeLead(known, actor)) report.already += 1; else report.skipped.push({ phone: "", name, reason: "Déjà suivi par un autre agent" }); return; }
      report.created += 1;
      if (dryRun) return;
      const lastMs = Date.parse(row?.lastAt || "");
      const { lead } = createProspect(state, { waName: name, name, channel: "WhatsApp", clientRef: `import:${batchId}:name:${key}`.slice(0, 120), confirmStudent: true, skipZone: true }, actor);
      pastOf(lead, Number.isFinite(lastMs) && lastMs <= Date.now() + 60 * 1000 ? new Date(Math.min(lastMs, Date.now())).toISOString() : "");
      byWaName.set(key, lead);
      return;
    }
    const check = phoneCheck(row?.phone);
    if (check.error) { report.skipped.push({ phone: clean(row?.phone, 40), name, reason: check.error }); return; }
    if (seen.has(check.phone)) return;
    seen.add(check.phone);
    const lastMs = Date.parse(row?.lastAt || "");
    const lastAt = Number.isFinite(lastMs) && lastMs <= Date.now() + 60 * 1000 ? new Date(Math.min(lastMs, Date.now())).toISOString() : "";
    const existing = byPhone.get(check.phone);
    if (existing) {
      if (!canSeeLead(existing, actor)) { report.skipped.push({ phone: check.phone, name, reason: "Déjà suivi par un autre agent" }); return; }
      // Someone she already follows needs no « old discussion » mark: nothing changes for her.
      if (kind === "old_chat" || existing.imported?.kind === kind || (existing.importTags || []).some((tag) => tag.kind === kind)) { report.already += 1; return; }
      report.tagged += 1;
      if (dryRun) return;
      existing.importTags = [...(existing.importTags || []), { batchId, kind, label, at }];
      pushEvent(existing, "imported", { kind, label, batchId, existing: true }, actor);
      touch(existing, actor);
      return;
    }
    report.created += 1;
    if (dryRun) return;
    const { lead } = createProspect(state, { phone: check.phone, name, channel: "WhatsApp", clientRef: `import:${batchId}:${check.phone}`, confirmStudent: true, skipZone: true }, actor);
    pastOf(lead, lastAt);
    byPhone.set(lead.phone, lead);
  });
  if (!dryRun && (report.created || report.tagged)) {
    state.deskImports.push({ id: batchId, at, by: actor.by, agentId: actor.agentId, kind, label, created: report.created, tagged: report.tagged, already: report.already, skipped: report.skipped.length });
  }
  return report;
}
// Undo a whole import: the people it added are removed unless someone has worked on
// them since (then they stay, marked); the marks it put on known prospects go.
function undoImport(state, batchId, actor) {
  const batch = (state.deskImports || []).find((item) => item.id === batchId);
  if (!batch) throw new DeskError(404, "Import introuvable.");
  if (batch.undoneAt) throw new DeskError(400, "Cet import est déjà annulé.");
  if (!isSupervisor(actor) && batch.agentId !== actor.agentId) throw new DeskError(403, "Cet import appartient à un autre agent.");
  const untouched = (lead) => lead.archived && (lead.history || []).every((item) => ["created", "imported"].includes(item.type))
    && !(state.deskTasks || []).some((task) => task.leadId === lead.id) && !(state.deskAppointments || []).some((appt) => appt.leadId === lead.id);
  const result = { removed: 0, kept: 0, untagged: 0 };
  const removedIds = [];
  state.crmLeads = (state.crmLeads || []).filter((lead) => {
    if (lead.imported?.batchId !== batchId) return true;
    if (untouched(lead)) { result.removed += 1; removedIds.push(lead.id); return false; }
    result.kept += 1;
    return true;
  });
  // Remembered so the laptop's sync removes the CRM's copies too.
  if (removedIds.length) {
    const at = nowIso();
    state.deskRemoved = [...(Array.isArray(state.deskRemoved) ? state.deskRemoved : []), ...removedIds.map((id) => ({ id, at }))].slice(-5000);
  }
  deskLeads(state).forEach((lead) => {
    if (!(lead.importTags || []).some((tag) => tag.batchId === batchId)) return;
    lead.importTags = lead.importTags.filter((tag) => tag.batchId !== batchId);
    pushEvent(lead, "import_undone", { batchId, label: batch.label }, actor);
    touch(lead, actor);
    result.untagged += 1;
  });
  batch.undoneAt = nowIso();
  batch.undone = result;
  return result;
}
function importsFor(state, actor) {
  return (state.deskImports || []).filter((item) => isSupervisor(actor) || item.agentId === actor.agentId).slice().reverse();
}

// ---------------------------------------------------------------- metrics
function inRange(iso, from, to) { const day = casaDay(iso); return Boolean(day) && day >= from && day <= to; }
function periodBounds(nowMs = Date.now()) {
  const today = casaDay(nowMs);
  return { today, weekFrom: weekStart(today), monthFrom: `${today.slice(0, 7)}-01` };
}
function agentNumbers(state, leads, from, to, nowMs = Date.now()) {
  const ids = new Set(leads.map((lead) => lead.id));
  const tasks = (state.deskTasks || []).filter((task) => ids.has(task.leadId));
  const appts = (state.deskAppointments || []).filter((appt) => ids.has(appt.leadId));
  const contacted = leads.filter((lead) => (lead.history || []).some((item) => item.type === "attempt" && inRange(item.at, from, to))).length;
  const reached = leads.filter((lead) => (lead.history || []).some((item) => item.type === "attempt" && !UNREACHED.has(item.outcome) && item.outcome !== "wrong_number" && inRange(item.at, from, to))).length;
  // One RDV per booking (a moved RDV is the same one); a cancelled RDV does not count.
  const chains = rdvChains(appts).filter((chain) => inRange(chain.first.createdAt, from, to));
  const booked = chains.filter((chain) => !chain.cancelled);
  const pastInRange = appts.filter((appt) => inRange(appt.startAt, from, to) && Date.parse(appt.startAt) <= nowMs);
  const attended = pastInRange.filter((appt) => appt.status === "visite").length;
  const noShow = pastInRange.filter((appt) => appt.status === "non_presente").length;
  const verified = leads.filter((lead) => lead.registration?.status === "verified" && inRange(lead.registration.decidedAt, from, to)).length;
  const firstResponses = leads.map((lead) => {
    const first = (lead.history || []).find((item) => item.type === "attempt");
    const start = Date.parse(lead.assignedAt || lead.createdAt);
    return first && !lead.imported && inRange(lead.createdAt, from, to) ? Math.max(0, Date.parse(first.at) - start) : null;
  }).filter((value) => value !== null).sort((a, b) => a - b);
  return {
    assigned: leads.filter((lead) => !lead.imported && inRange(lead.assignedAt || lead.createdAt, from, to)).length,
    awaitingFirstContact: leads.filter((lead) => !lead.imported && lead.status === "new" && !lead.callAttempts && !registering(lead)).length,
    contacted,
    reached,
    callbacksCompleted: tasks.filter((task) => ["callback", "follow_up"].includes(task.type) && task.status === "done" && inRange(task.doneAt, from, to)).length,
    callbacksOverdue: tasks.filter((task) => task.status === "open" && task.dueAt && Date.parse(task.dueAt) < nowMs).length,
    callbacksUnscheduled: tasks.filter((task) => task.status === "open" && !task.dueAt).length,
    rdvBooked: booked.length,
    rdvCancelled: chains.length - booked.length,
    rdvAttended: attended,
    rdvNoShow: noShow,
    attendanceRate: attended + noShow ? attended / (attended + noShow) : null,
    verifiedRegistrations: verified,
    pendingRegistrations: leads.filter((lead) => lead.registration?.status === "pending").length,
    firstResponseMedianMinutes: firstResponses.length ? Math.round(firstResponses[Math.floor(firstResponses.length / 2)] / MINUTE) : null,
    firstResponseSample: firstResponses.length,
    rdvRate: reached ? booked.length / reached : null,
  };
}
function goalsFor(state, agentId) {
  const goals = configOf(state).goals;
  const own = goals.agents[agentId];
  return own && GOAL_FIELDS.some((field) => own[field]) ? own : goals.team;
}
function agentDashboard(state, actor, nowMs = Date.now()) {
  const { today, weekFrom, monthFrom } = periodBounds(nowMs);
  const leads = visibleLeads(state, actor);
  const goals = goalsFor(state, actor.agentId);
  const day = agentNumbers(state, leads, today, today, nowMs);
  const week = agentNumbers(state, leads, weekFrom, today, nowMs);
  const month = agentNumbers(state, leads, monthFrom, today, nowMs);
  return {
    today: day, week, month,
    ads: adsReport(state, { leads, from: addDays(today, -(ADS_RULE.windowDays - 1)), to: today }, nowMs),
    goals,
    progress: {
      dailyContacts: { value: day.contacted, target: goals.dailyContacts },
      weeklyRdv: { value: week.rdvBooked, target: goals.weeklyRdv },
      monthlyRegistrations: { value: month.verifiedRegistrations, target: goals.monthlyRegistrations },
    },
  };
}
function teamDashboard(state, { from, to } = {}, nowMs = Date.now()) {
  const { today, monthFrom } = periodBounds(nowMs);
  const start = DAY_RE.test(from || "") ? from : monthFrom;
  const end = DAY_RE.test(to || "") ? to : today;
  const leads = deskLeads(state);
  const agents = (state.agents || []).filter((agent) => agent.active !== false || leads.some((lead) => lead.agentId === agent.id));
  const rows = agents.map((agent) => {
    const mine = leads.filter((lead) => lead.agentId === agent.id);
    return { agentId: agent.id, name: agent.name, open: mine.filter((lead) => !CLOSED.has(lead.status)).length, ...agentNumbers(state, mine, start, end, nowMs), goals: goalsFor(state, agent.id) };
  });
  const open = leads.filter((lead) => !CLOSED.has(lead.status) && !lead.doNotContact && !lead.archived);
  const aging = { "0-1 j": 0, "2-3 j": 0, "4-7 j": 0, "8-14 j": 0, "15 j et +": 0 };
  open.forEach((lead) => {
    const last = Date.parse(lead.lastCallAt || lead.lastContactAt || lead.createdAt) || nowMs;
    const days = Math.floor((nowMs - last) / DAY);
    const key = days <= 1 ? "0-1 j" : days <= 3 ? "2-3 j" : days <= 7 ? "4-7 j" : days <= 14 ? "8-14 j" : "15 j et +";
    aging[key] += 1;
  });
  const lost = {};
  leads.filter((lead) => CLOSED.has(lead.status) && lead.status !== "registered" && inRange(lead.statusAt, start, end)).forEach((lead) => {
    const key = lead.status === "not_interested" ? `Pas intéressé : ${lead.lostReasonCode || lead.lostReason || "sans raison"}` : lead.status === "other_city" ? "Hors zone" : lead.status === "wrong_number" ? "Numéro incorrect" : `Non qualifié : ${QUALIFICATIONS[lead.qualification?.code] || "autre"}`;
    lost[key] = (lost[key] || 0) + 1;
  });
  const overdueTasks = (state.deskTasks || []).filter((task) => task.status === "open" && task.dueAt && Date.parse(task.dueAt) < nowMs)
    .map((task) => ({ ...task, leadName: leads.find((lead) => lead.id === task.leadId)?.name || "", agentName: agentName(state, task.agentId) }))
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const pending = leads.filter((lead) => lead.registration?.status === "pending").map((lead) => ({
    leadId: lead.id, name: lead.name, phone: lead.phone, agentName: agentName(state, lead.agentId), requestedAt: lead.registration.requestedAt, requestedBy: lead.registration.requestedBy, formation: lead.formation,
    candidates: (state.students || []).filter((student) => numbersOf(lead).includes(Leads.normalizePhone(student.phone)) && !student.crmLeadId).map((student) => ({ id: student.id, name: student.name, registeredAt: student.registeredAt })),
  }));
  return {
    from: start, to: end, rows,
    unassigned: open.filter((lead) => !lead.agentId).length,
    totals: agentNumbers(state, leads, start, end, nowMs),
    aging, lost, overdueTasks: overdueTasks.slice(0, 100), pendingRegistrations: pending,
  };
}

// Marketing funnel over every lead source. Meta leads keep their verified ids;
// Desk leads only carry what the agent declared. Spend comes from the existing
// ad-spend logs; with no spend in the period, costs are "unavailable", not 0.
function spendInRange(state, from, to) {
  let total = 0;
  let rows = 0;
  const byCampaign = {};
  const creatives = new Map((state.creatives || []).map((item) => [item.id, item]));
  const adSets = new Map((state.adSets || []).map((item) => [item.id, item]));
  (state.dailyLogs || []).forEach((log) => {
    const start = log.reportingStart || log.date;
    const end = log.reportingEnd || log.date || start;
    if (!DAY_RE.test(start || "") || !DAY_RE.test(end || "")) return;
    const spend = Number(log.spend) || 0;
    if (!spend || end < from || start > to) return;
    const span = Math.round((Date.parse(end) - Date.parse(start)) / DAY) + 1;
    const lo = start > from ? start : from;
    const hi = end < to ? end : to;
    const overlap = Math.round((Date.parse(hi) - Date.parse(lo)) / DAY) + 1;
    const part = span > 0 ? (spend * overlap) / span : spend;
    total += part;
    rows += 1;
    const creative = creatives.get(log.creativeId);
    const campaignId = log.campaignId || adSets.get(log.adSetId || creative?.adSetId)?.campaignId || "";
    byCampaign[campaignId] = (byCampaign[campaignId] || 0) + part;
  });
  return { total: Math.round(total * 100) / 100, rows, byCampaign };
}
function marketingReport(state, { from, to } = {}, nowMs = Date.now()) {
  const { today, monthFrom } = periodBounds(nowMs);
  const start = DAY_RE.test(from || "") ? from : monthFrom;
  const end = DAY_RE.test(to || "") ? to : today;
  const leads = (state.crmLeads || []).filter((lead) => !lead.demo && !lead.imported && inRange(lead.createdAt, start, end)); // old WhatsApp lists are not ad leads
  const studentOf = (lead) => lead.studentId || (state.students || []).find((student) => student.crmLeadId === lead.id)?.id || "";
  const reachedLead = (lead) => (lead.history || []).some((item) => (item.type === "attempt" && !UNREACHED.has(item.outcome) && item.outcome !== "wrong_number") || item.contact || (item.type === "updated" && item.status && !["new", "no_answer", "wrong_number"].includes(item.status.to)))
    || ["contacted", "callback", "booked", "visited", "registered", "not_interested", "other_city", "not_qualified"].includes(lead.status);
  const attemptedLead = (lead) => reachedLead(lead) || Number(lead.callAttempts || 0) > 0 || (lead.history || []).some((item) => item.type === "attempt");
  const qualifiedLead = (lead) => Leads.leadHadRdv(lead) || Boolean(lead.visitedAt) || lead.status === "registered" || lead.qualification?.code === "qualifie";
  const summarize = (list, spend) => {
    const n = list.length;
    const reached = list.filter(reachedLead).length;
    const attempted = list.filter(attemptedLead).length;
    const qualified = list.filter(qualifiedLead).length;
    const rdv = list.filter((lead) => Leads.leadHadRdv(lead) || lead.bookedAt).length;
    const visits = list.filter((lead) => lead.visitedAt || lead.status === "visited" || lead.status === "registered").length;
    const linked = list.filter((lead) => studentOf(lead));
    const declaredOnly = list.filter((lead) => lead.status === "registered" && !studentOf(lead)).length;
    const pay = linked.map((lead) => paymentsFor(state, studentOf(lead))).filter(Boolean);
    const paidRegs = pay.filter((item) => item.paidAny).length;
    const collected = pay.reduce((sum, item) => sum + item.paid, 0);
    const outstanding = pay.reduce((sum, item) => sum + item.remaining, 0);
    const wrongCity = list.filter((lead) => lead.status === "other_city" || lead.qualification?.code === "hors_zone").length;
    const unfit = list.filter((lead) => lead.status === "not_qualified" || ["mauvais_profil", "mauvaise_formation"].includes(lead.qualification?.code)).length;
    const misclick = list.filter((lead) => lead.qualification?.code === "clic_erreur").length; // part of "unfit"
    const unreachable = list.filter((lead) => lead.status === "wrong_number" || (!reachedLead(lead) && Number(lead.callAttempts || 0) >= 3)).length;
    const rate = (a, b) => (b ? a / b : null);
    const cost = (count) => (spend === null || spend === undefined ? null : count ? spend / count : null);
    return {
      leads: n, attempted, reached, qualified, rdv, visits,
      verifiedRegistrations: linked.length, paidRegistrations: paidRegs, declaredNotVerified: declaredOnly,
      collected: Math.round(collected * 100) / 100, outstanding: Math.round(outstanding * 100) / 100,
      rates: {
        qualified: rate(qualified, n), contact: rate(reached, n), booking: rate(rdv, reached), attendance: rate(visits, rdv),
        registration: rate(linked.length, n), unreachable: rate(unreachable, n), wrongCity: rate(wrongCity, n), unfit: rate(unfit, n), misclick: rate(misclick, n),
      },
      fit: { judged: wrongCity + unfit + qualified, wrongCity, unfit, misclick, qualified },
      contactability: { attempted, reached, unreachable },
      spend: spend === undefined ? null : spend,
      costs: { lead: cost(n), qualified: cost(qualified), rdv: cost(rdv), visit: cost(visits), paidRegistration: cost(paidRegs) },
      roas: spend ? collected / spend : null,
    };
  };
  const spend = spendInRange(state, start, end);
  const isAd = (lead) => !lead.desk && (lead.source === "form" || lead.source === "whatsapp");
  const adLeads = leads.filter(isAd);
  const groups = [
    { key: "meta", label: "Publicité Meta (formulaire + WhatsApp)", ...summarize(adLeads, spend.rows ? spend.total : null) },
    { key: "desk", label: "Sales Desk (source déclarée par l'agent)", ...summarize(leads.filter((lead) => lead.desk), undefined) },
  ];
  const campaigns = new Map((state.campaigns || []).map((item) => [item.id, item]));
  const byCampaign = {};
  adLeads.forEach((lead) => { const key = lead.campaignId || ""; (byCampaign[key] = byCampaign[key] || []).push(lead); });
  const campaignRows = Object.entries(byCampaign).map(([id, list]) => ({
    campaignId: id, name: id ? campaigns.get(id)?.name || id : "Sans campagne identifiée",
    ...summarize(list, spend.rows ? (spend.byCampaign[id] ?? null) : null),
  })).sort((a, b) => b.leads - a.leads);
  const provenance = { api: 0, manual: 0, form: 0, none: 0, declared: 0 };
  leads.forEach((lead) => {
    if (lead.desk) provenance.declared += 1;
    else if (lead.attributionSource === "api") provenance.api += 1;
    else if (lead.attributionSource === "manual") provenance.manual += 1;
    else if (lead.source === "form" && lead.meta?.campaignId) provenance.form += 1;
    else provenance.none += 1;
  });
  const objections = {};
  leads.filter((lead) => lead.status === "not_interested").forEach((lead) => { const key = lead.lostReasonCode || lead.lostReason || "Sans raison"; objections[key] = (objections[key] || 0) + 1; });
  const byChannel = {};
  leads.filter((lead) => lead.desk).forEach((lead) => { const key = lead.channel || "Non précisé"; (byChannel[key] = byChannel[key] || []).push(lead); });
  return {
    from: start, to: end,
    spend: { available: spend.rows > 0, total: spend.rows ? spend.total : null, rows: spend.rows },
    total: summarize(leads, undefined), groups, campaigns: campaignRows,
    deskChannels: Object.entries(byChannel).map(([channel, list]) => ({ channel, ...summarize(list, undefined) })),
    provenance, objections,
    placementNote: "Le placement (Facebook, Instagram…) n'existe que dans les rapports agrégés de Meta : il n'est jamais attribué à un prospect.",
  };
}

// ---------------------------------------------------------------- ads score
// The centre's standard: 1 RDV for 10 prospects. An ad is judged on the prospects it
// brought, and only on those whose fate is known:
//   rdv    an RDV still standing or held, a visit or a registration;
//   junk   outside the target: other city, wrong profile or level, click by mistake,
//          wrong number;
//   lost   in the target, not interested;
//   stale  contacted 3 days ago or more, and still no RDV.
// Left out: nobody contacted her yet (fresh), or she was contacted less than 3 days
// ago and nothing is decided (pending). 20 new prospects without an RDV say nothing
// about the ad. Below the standard, the share of « junk » tells who is responsible:
// a lot of it and the ad brings the wrong people; little and the prospects were
// right (the follow-up is to look at). « bad » is said only when an ad exactly at the
// standard would have done this badly less than 1 time in 10: not bad luck.
const ADS_RULE = { per: 10, minJudged: 10, matureDays: 3, junkHigh: 0.4, sure: 0.1, windowDays: 30 };
const ADS_WON_APPT = new Set(["fixe", "a_confirmer", "confirme", "visite", "non_presente"]);
// A contact is declared by the agent (a result, an intro): a tap on a link is not one.
function firstContactAt(lead) {
  const first = (lead.history || []).find((item) => item.type === "attempt");
  return first?.at || (lead.status !== "new" ? lead.statusAt || lead.updatedAt || "" : "");
}
function adsClass(lead, appts, nowMs) {
  // « RDV » without any RDV record: noted outside the Desk (old screen), it counts.
  // With records, they decide: an RDV cancelled or only moved away is not one.
  if (["visited", "registered"].includes(lead.status) || lead.visitedAt || ["pending", "verified"].includes(lead.registration?.status)
    || appts.some((appt) => ADS_WON_APPT.has(appt.status)) || (lead.status === "booked" && !appts.length)) return "rdv";
  if (lead.status === "not_interested") return "lost";
  if (LOST.has(lead.status)) return "junk";
  if (lead.doNotContact) return "lost"; // nobody will contact her: her fate is known
  const first = Date.parse(firstContactAt(lead));
  if (!Number.isFinite(first)) return "fresh";
  return nowMs - first >= ADS_RULE.matureDays * DAY ? "stale" : "pending";
}
// P(X <= k) for X ~ Binomial(n, p): how often an ad exactly at the standard brings
// this few RDV. (Logs: no overflow on large numbers.)
function binomialTail(k, n, p) {
  let logTerm = n * Math.log(1 - p);
  let sum = Math.exp(logTerm);
  for (let i = 0; i < k; i += 1) {
    logTerm += Math.log((n - i) / (i + 1)) + Math.log(p / (1 - p));
    sum += Math.exp(logTerm);
  }
  return Math.min(1, sum);
}
function adsVerdict(n) {
  if (n.judged < ADS_RULE.minJudged) return { verdict: "early", cause: "", missing: ADS_RULE.minJudged - n.judged, luck: null };
  const junky = n.junk / n.judged >= ADS_RULE.junkHigh;
  if (n.rdv * ADS_RULE.per >= n.judged) return { verdict: "good", cause: junky ? "ad" : "", missing: 0, luck: null };
  const luck = binomialTail(n.rdv, n.judged, 1 / ADS_RULE.per);
  return { verdict: luck < ADS_RULE.sure ? "bad" : "watch", cause: junky ? "ad" : "follow", missing: 0, luck: Math.round(luck * 100) / 100 };
}
function adsNumbers(list, apptsBy, nowMs) {
  const n = { leads: list.length, fresh: 0, freshLate: 0, pending: 0, rdv: 0, junk: 0, lost: 0, stale: 0, junkBy: { city: 0, profile: 0, mistake: 0, number: 0 } };
  list.forEach((lead) => {
    const kind = adsClass(lead, apptsBy.get(lead.id) || [], nowMs);
    n[kind] += 1;
    // Still waiting for a first contact 3 days after she arrived: outside the score
    // (it says nothing about the ad), but it is the follow-up that is late.
    if (kind === "fresh" && nowMs - Date.parse(lead.assignedAt || lead.createdAt) >= ADS_RULE.matureDays * DAY) n.freshLate += 1;
    if (kind === "junk") n.junkBy[lead.status === "other_city" ? "city" : lead.status === "wrong_number" ? "number" : lead.qualification?.code === "clic_erreur" ? "mistake" : "profile"] += 1;
  });
  const round = (value) => Math.round(value * 10) / 10;
  n.contacted = n.leads - n.fresh;
  n.judged = n.rdv + n.junk + n.lost + n.stale;
  n.score = n.judged ? round((n.rdv / n.judged) * ADS_RULE.per) : null; // RDV for 10 judged prospects
  n.junkShare = n.judged ? n.junk / n.judged : null;
  n.scoreInTarget = n.judged - n.junk > 0 ? round((n.rdv / (n.judged - n.junk)) * ADS_RULE.per) : null; // the same, « junk » left out
  return { ...n, ...adsVerdict(n) };
}
// leads: the prospects to judge (default: every Desk prospect). The period is the
// day the prospect arrived, so an RDV is counted for the ad that brought the person.
// Old WhatsApp lists (imports) are not ad leads.
function adsReport(state, { from = "", to = "", leads = null, agents = false } = {}, nowMs = Date.now()) {
  const end = DAY_RE.test(to || "") ? to : casaDay(nowMs);
  const start = DAY_RE.test(from || "") ? from : "";
  const list = (leads || deskLeads(state)).filter((lead) => !lead.imported && (start ? inRange(lead.createdAt, start, end) : casaDay(lead.createdAt) <= end));
  const ids = new Set(list.map((lead) => lead.id));
  const apptsBy = indexBy((state.deskAppointments || []).filter((appt) => ids.has(appt.leadId)), "leadId");
  const group = (keyOf) => {
    const map = new Map();
    list.forEach((lead) => { const key = keyOf(lead); if (!map.has(key)) map.set(key, []); map.get(key).push(lead); });
    return [...map.entries()];
  };
  const out = {
    from: start, to: end, rule: ADS_RULE,
    total: adsNumbers(list, apptsBy, nowMs),
    byCode: group((lead) => cleanCode(lead.adCode)).map(([code, rows]) => ({ code, ...adsNumbers(rows, apptsBy, nowMs) }))
      .sort((a, b) => (a.code === "") - (b.code === "") || b.leads - a.leads || a.code.localeCompare(b.code)),
  };
  if (agents) {
    out.byAgent = group((lead) => lead.agentId || "").map(([agentId, rows]) => ({ agentId, name: agentName(state, agentId) || "Non attribué", ...adsNumbers(rows, apptsBy, nowMs) }))
      .sort((a, b) => b.leads - a.leads || a.name.localeCompare(b.name));
    // « Hors cible » is the agent's word. One who says it far more often than the
    // others (15 points or more, and more than chance explains: one-sided test of two
    // proportions at 5 %) is worth a look: the ad may be blamed for her follow-up.
    out.byAgent.forEach((row) => {
      const others = { judged: out.total.judged - row.judged, junk: out.total.junk - row.junk };
      row.junkOthers = others.judged ? others.junk / others.judged : null;
      row.junkFlag = false;
      if (!row.agentId || row.judged < ADS_RULE.minJudged || others.judged < ADS_RULE.minJudged) return;
      const pooled = out.total.junk / out.total.judged;
      const error = Math.sqrt(pooled * (1 - pooled) * (1 / row.judged + 1 / others.judged));
      const gap = row.junkShare - row.junkOthers;
      row.junkFlag = error > 0 && gap >= 0.15 && gap / error >= 1.645;
    });
  }
  return out;
}

// ---------------------------------------------------------------- RDV changes, for the admin
// Every RDV cancelled, moved, or closed with its prospect after it was fixed, with
// the reason the agent wrote (rdvChangeGuard); and, per agent, what became of the RDV
// she booked in the period. Read from the histories, which are append-only.
function rdvChanges(state, { from = "", to = "" } = {}, nowMs = Date.now()) {
  const end = DAY_RE.test(to || "") ? to : casaDay(nowMs);
  const start = DAY_RE.test(from || "") ? from : "";
  const within = (iso) => (start ? inRange(iso, start, end) : Boolean(casaDay(iso)) && casaDay(iso) <= end);
  const leads = deskLeads(state);
  const leadById = new Map(leads.map((lead) => [lead.id, lead]));
  const rows = [];
  leads.forEach((lead) => {
    (lead.history || []).forEach((item) => {
      const early = item.type === "rdv_attended" && item.early === true; // « venu » noted before the day of the RDV
      if ((item.type !== "rdv_cancelled" && item.type !== "rdv_rescheduled" && !early) || !within(item.at)) return;
      const moved = item.type === "rdv_rescheduled";
      const closed = !moved && !early && Boolean(item.via) && item.via !== "cancel";
      rows.push({
        at: item.at, leadId: lead.id, name: lead.name || "", phone: phoneLabel(lead), agentId: lead.agentId || "", agentName: agentName(state, lead.agentId), by: item.by || "",
        effect: early ? "early" : moved ? "move" : closed ? "close" : "cancel", via: closed ? String(item.via).slice(0, 60) : "",
        was: casaLocal(moved ? item.from : item.startAt), now: moved ? casaLocal(item.startAt) : "", bookedAt: item.bookedAt || "",
        reason: String(item.reason || "").slice(0, 300), note: String(item.note || "").slice(0, 300),
        // asked: the agent had to write why. false: an admin or a manager (not asked). null: before this rule existed.
        asked: item.asked === undefined ? null : item.asked === true,
      });
    });
  });
  // RDV cancelled before this rule existed left no line in the prospect's history:
  // read them from the RDV itself, so every cancellation counted below has its row.
  const told = new Set();
  leads.forEach((lead) => (lead.history || []).forEach((item) => { if (item.type === "rdv_cancelled" && item.appointmentId) told.add(item.appointmentId); }));
  (state.deskAppointments || []).forEach((appt) => {
    const lead = leadById.get(appt.leadId);
    if (!lead || appt.status !== "annule" || told.has(appt.id)) return;
    const step = [...(appt.history || [])].reverse().find((item) => item.to === "annule");
    if (!step || !within(step.at)) return;
    rows.push({ at: step.at, leadId: lead.id, name: lead.name || "", phone: phoneLabel(lead), agentId: lead.agentId || "", agentName: agentName(state, lead.agentId), by: step.by || "", effect: "cancel", via: "", was: casaLocal(appt.startAt), now: "", bookedAt: firstBookedAt(state, appt), reason: String(step.reason || "").slice(0, 300), note: String(step.note || "").slice(0, 300), asked: null });
  });
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const agents = new Map();
  const row = (agentId) => {
    if (!agents.has(agentId)) agents.set(agentId, { agentId, name: agentName(state, agentId) || "Non attribué", booked: 0, standing: 0, unresolved: 0, attended: 0, noShow: 0, cancelled: 0, moved: 0, changes: 0 });
    return agents.get(agentId);
  };
  rdvChains((state.deskAppointments || []).filter((appt) => leadById.has(appt.leadId))).filter((chain) => within(chain.first.createdAt)).forEach((chain) => {
    const target = row(chain.first.agentId || leadById.get(chain.first.leadId).agentId || "");
    target.booked += 1;
    if (chain.cancelled) target.cancelled += 1;
    else if (chain.last.status === "visite") target.attended += 1;
    else if (chain.last.status === "non_presente") target.noShow += 1;
    // Its day is over and nobody said whether she came: it still counts as an RDV.
    else if (APPT_ACTIVE.has(chain.last.status) && Date.parse(chain.last.startAt) < nowMs - DAY) target.unresolved += 1;
    else target.standing += 1;
    if (chain.moves) target.moved += 1;
  });
  rows.forEach((item) => { row(item.agentId).changes += 1; });
  const list = [...agents.values()].map((item) => {
    const held = item.attended + item.noShow;
    const flags = [];
    // Worth a look, not a proof: many RDV undone after booking, or few people who come.
    if (item.booked >= 5 && item.cancelled / item.booked >= 0.3) flags.push("cancelled");
    if (held >= 5 && item.attended / held < 0.4) flags.push("no_show");
    if (item.unresolved >= 3) flags.push("no_result");
    return { ...item, showRate: held ? item.attended / held : null, flags };
  }).sort((a, b) => b.changes - a.changes || b.booked - a.booked || a.name.localeCompare(b.name));
  return { from: start, to: end, total: rows.length, rows: rows.slice(0, 300), agents: list };
}

// ---------------------------------------------------------------- config & goals
function updateConfig(state, body, actor) {
  if (!(actor.role === "admin" || permission(state, actor, "managerEditsConfig"))) throw new DeskError(403, "Réservé à l'administrateur.");
  const current = configOf(state);
  const next = { ...current };
  ["enabled", "agents", "cities", "levels", "extraFormations", "channels", "lostReasons", "hours", "slotCapacity", "presets", "confirm", "followUp", "reminders", "rules", "center", "messages", "adminName"].forEach((key) => {
    if (body[key] !== undefined) next[key] = body[key];
  });
  if (body.permissions !== undefined && actor.role === "admin") next.permissions = { ...current.permissions, ...body.permissions };
  if (body.goals !== undefined) {
    const goals = normalizeGoals(body.goals);
    const log = [...current.goalLog];
    const diff = (scope, before = {}, after = {}) => GOAL_FIELDS.forEach((field) => {
      if (Number(before[field] || 0) !== Number(after[field] || 0)) log.push({ at: nowIso(), by: actor.by, scope, field, from: Number(before[field] || 0), to: Number(after[field] || 0) });
    });
    diff("team", current.goals.team, goals.team);
    new Set([...Object.keys(current.goals.agents), ...Object.keys(goals.agents)]).forEach((agentId) => diff(agentId, current.goals.agents[agentId], goals.agents[agentId]));
    next.goals = goals;
    next.goalLog = log;
  }
  state.settings.desk = normalizeConfig(next);
  return state.settings.desk;
}

// ---------------------------------------------------------------- paper backfill
const PAPER_STATUS = [
  [/^rdv\b/i, "rdv_nodate"], [/^(bv|boite|boîte)/i, "bv"], [/^(sans r|sr\b|pas de r)/i, "no_answer"], [/rappel/i, "callback"],
  [/(pas int|non int)/i, "not_interested"], [/(autre ville|hors zone)/i, "other_city"], [/inscri/i, "registered"],
];
function parsePaperRows(text) {
  const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 301);
  const delimiter = lines.some((line) => line.includes("\t")) ? "\t" : lines.some((line) => line.includes(";")) ? ";" : ",";
  const rows = lines.map((line) => line.split(delimiter).map((cell) => cell.trim()));
  if (rows.length && /t[ée]l[ée]phone|phone/i.test(rows[0].join(" "))) rows.shift();
  return rows.map((cells) => {
    const offset = /^\d{1,3}$/.test(cells[0] || "") && (cells[1] || "").replace(/\D/g, "").length >= 8 ? 1 : 0; // a leading N° column
    const [phone, name, level, formation, city, ...rest] = cells.slice(offset);
    return { phone: phone || "", name: name || "", level: level || "", formation: formation || "", city: city || "", status: rest.join(" ").trim() };
  });
}
function importPaperRows(state, text, actor, { dryRun = false } = {}) {
  const rows = parsePaperRows(text);
  if (!rows.length) throw new DeskError(400, "Collez au moins une ligne (Téléphone, Nom, Niveau, Formation, Ville, Statut).");
  if (rows.length > 300) throw new DeskError(400, "300 lignes maximum par import.");
  const report = { created: 0, duplicates: [], errors: [], rows: rows.length };
  const seen = new Set();
  rows.forEach((row, index) => {
    const line = index + 1;
    const check = phoneCheck(row.phone);
    if (check.error) { report.errors.push({ line, phone: row.phone, error: check.error }); return; }
    if (seen.has(check.phone)) { report.duplicates.push({ line, phone: row.phone, owner: "même import" }); return; }
    seen.add(check.phone);
    const dupes = findDuplicates(state, check.phone, { actor }).filter((item) => item.kind === "lead");
    if (dupes.length) { report.duplicates.push({ line, phone: row.phone, owner: dupes[0].ownerName }); return; }
    if (dryRun) { report.created += 1; return; }
    const { lead } = createProspect(state, { phone: row.phone, name: row.name, level: row.level, formation: row.formation, city: row.city, channel: "Fiche papier", confirmStudent: true, skipZone: true }, actor);
    const status = PAPER_STATUS.find(([re]) => re.test(row.status))?.[1] || "";
    const note = row.status ? `Statut sur papier : ${row.status}` : "";
    try {
      if (status === "rdv_nodate") applyAction(state, lead, { action: "callback", preset: "unscheduled", talked: false, note: `${note} (date du RDV non saisie : à fixer)` }, actor);
      else if (status === "other_city") applyAction(state, lead, { action: "other_city", city: row.city, note }, actor);
      else if (status === "not_interested") applyAction(state, lead, { action: "not_interested", note }, actor);
      else if (status === "callback") applyAction(state, lead, { action: "callback", preset: "unscheduled", note }, actor);
      else if (status) applyAction(state, lead, { action: status, note }, actor);
      else if (note) applyAction(state, lead, { action: "note", note }, actor);
    } catch (error) {
      report.errors.push({ line, phone: row.phone, error: `Créé, statut non appliqué : ${error.message}` });
    }
    report.created += 1;
  });
  return report;
}

// ---------------------------------------------------------------- payload for the UI
// The word for a prospect in discussion: the result the agent chose, « En discussion » when nothing says more.
function talkLabel(state, lead) {
  if (lead.waiting?.code) return WAITING[lead.waiting.code]?.short || lead.waiting.label || "En discussion";
  return isInterested(lead, appointmentsOf(state, lead.id)) ? "Intéressé" : "En discussion";
}
function leadView(state, lead, nowMs, cache) {
  const view = {
    id: lead.id, rev: lead.rev || 0, phone: lead.phone, phoneDisplay: phoneDisplay(lead.phone), phoneRaw: lead.phoneRaw || "",
    phone2: lead.phone2 || "", phone2Display: phoneDisplay(lead.phone2), waName: lead.waName || "", phoneUse: phoneUseOf(lead),
    waPhone: phoneFor(lead, "wa"), callPhone: phoneFor(lead, "call"),
    name: lead.name || "", level: lead.level || "", formationId: lead.formationId || "", formation: lead.formation || "", city: lead.city || "",
    channel: lead.channel || "", notes: lead.notes || "", interests: lead.interests || [],
    adCode: lead.adCode || "", capture: lead.capture || "", firstMessage: lead.firstMessage || "", lastRecontactAt: lead.lastRecontactAt || "",
    last: lastExchange(lead), inbox: lead.inbox ? { count: Number(lead.inbox.count) || 1, at: lead.inbox.at || "", text: lead.inbox.text || "" } : null, back: backInTouch(lead, nowMs),
    status: lead.status, stage: stageOf(lead), outcome: lead.outcome || null, qualification: lead.qualification || null,
    waiting: lead.waiting?.code && WAITING[lead.waiting.code] ? { code: lead.waiting.code, at: lead.waiting.at, label: WAITING[lead.waiting.code].short }
      : lead.waiting?.code === "perso" && lead.waiting.label ? { code: "perso", at: lead.waiting.at, label: String(lead.waiting.label).slice(0, 40) } : null,
    interested: isInterested(lead, cache ? cache.appts.get(lead.id) || [] : appointmentsOf(state, lead.id)),
    nextAction: computeNextAction(state, lead, nowMs), doNotContact: Boolean(lead.doNotContact),
    lost: LOST.has(lead.status) || Boolean(lead.doNotContact), // nothing left to work on: hidden by the focus mode
    archived: Boolean(lead.archived), imported: lead.imported || null, importTags: lead.importTags || [],
    intro: introOf(lead) ? { at: lead.outcome.at, repliedAt: lead.introReplyAt || "", waiting: introWaiting(lead, nowMs) } : null,
    registration: lead.registration || null, studentId: lead.studentId || "",
    agentId: lead.agentId || "", createdAt: lead.createdAt, updatedAt: lead.updatedAt, lastEditBy: lead.lastEditBy || "",
    callAttempts: Number(lead.callAttempts || 0), lastCallAt: lead.lastCallAt || "", lastTapAt: lead.lastTapAt || "", lastContactAt: lead.lastContactAt || "", lostReason: lead.lostReason || "",
    flags: flagsFor(state, lead, nowMs, cache),
    lastMessage: lead.lastMessage || null,
    nextRdv: nextRdvOf(state, lead, nowMs, cache),
    fromLaptop: lead.origin === "laptop" ? { syncedAt: lead.syncedAt || "" } : null,
  };
  return view;
}
// The coming RDV (or one that started less than 3 h ago), for messages.
function nextRdvOf(state, lead, nowMs, cache) {
  const appts = (cache?.appts.get(lead.id) || appointmentsOf(state, lead.id))
    .filter((appt) => APPT_ACTIVE.has(appt.status) && Date.parse(appt.startAt) > nowMs - 3 * 3600000)
    .sort((a, b) => String(a.startAt).localeCompare(String(b.startAt)));
  return appts.length ? { local: appts[0].local, createdAt: appts[0].createdAt || "", status: appts[0].status } : null;
}
function deskPayload(state, actor, nowMs = Date.now()) {
  const leads = visibleLeads(state, actor);
  const ids = new Set(leads.map((lead) => lead.id));
  const tasks = (state.deskTasks || []).filter((task) => ids.has(task.leadId) && (task.status === "open" || Date.parse(task.doneAt || task.cancelledAt || 0) > nowMs - 7 * DAY));
  const appts = (state.deskAppointments || []).filter((appt) => ids.has(appt.leadId));
  const cache = { tasks: indexBy(tasks.filter((task) => task.status === "open"), "leadId"), appts: indexBy([...appts].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))), "leadId") };
  const cfg = configOf(state);
  // Agents see other agents' RDV slots only as "busy" (no name, no phone).
  const busy = isSupervisor(actor) ? [] : (state.deskAppointments || []).filter((appt) => APPT_ACTIVE.has(appt.status) && !ids.has(appt.leadId) && Date.parse(appt.startAt) > nowMs - DAY).map((appt) => ({ local: appt.local }));
  const notices = noticesFor(state, actor).slice(-60);
  return {
    now: nowIso(nowMs), today: casaDay(nowMs), nowLocal: casaLocal(nowMs),
    me: { role: actor.role, agentId: actor.agentId, name: actor.by, supervisor: isSupervisor(actor), canVerify: permission(state, actor, "managerVerifiesRegistrations"), canReassign: permission(state, actor, "managerReassigns"), canConfigure: actor.role === "admin" || permission(state, actor, "managerEditsConfig"), canMarketing: actor.role === "admin" },
    config: {
      enabled: cfg.enabled, agents: actor.role === "admin" ? cfg.agents : [], cities: cfg.cities, levels: cfg.levels, channels: cfg.channels, lostReasons: cfg.lostReasons,
      hours: cfg.hours, slotCapacity: cfg.slotCapacity, presets: cfg.presets, confirm: cfg.confirm, followUp: cfg.followUp, reminders: cfg.reminders,
      extraFormations: cfg.extraFormations, customStatuses: cfg.customStatuses, rules: cfg.rules, goals: isSupervisor(actor) ? cfg.goals : { team: goalsFor(state, actor.agentId), agents: {} },
      goalLog: actor.role === "admin" ? cfg.goalLog.slice(-60) : [], permissions: actor.role === "admin" ? cfg.permissions : {},
      center: cfg.center, messages: cfg.messages, adminName: cfg.adminName,
    },
    vocab: { stages: STAGES, outcomes: OUTCOMES, qualifications: QUALIFICATIONS, nextActions: NEXT_ACTIONS, appointmentStatuses: APPT_STATUSES, taskTypes: TASK_TYPES, filters: FILTERS },
    formations: formationsOf(state).map(({ id, name, active, rule }) => ({ id, name, active, rule })),
    agents: (state.agents || []).filter((agent) => isSupervisor(actor) || agent.id === actor.agentId).map((agent) => ({ id: agent.id, name: agent.name, active: agent.active !== false })),
    leads: leads.map((lead) => leadView(state, lead, nowMs, cache)),
    tasks, appointments: appts, busy,
    queue: buildQueue(state, actor, nowMs),
    notices,
    stats: actor.role === "sales" ? agentDashboard(state, actor, nowMs) : null,
  };
}
function leadDetail(state, lead, actor) {
  return {
    lead: leadView(state, lead, Date.now()),
    history: (lead.history || []).slice(-300),
    tasks: tasksOf(state, lead.id),
    appointments: appointmentsOf(state, lead.id),
    fit: fitFor(state, lead),
    payment: lead.studentId && isSupervisor(actor) ? paymentsFor(state, lead.studentId) : lead.studentId ? { linked: true } : null,
    studentCandidates: isSupervisor(actor) && lead.registration?.status === "pending"
      ? (state.students || []).filter((student) => !student.crmLeadId && (numbersOf(lead).includes(Leads.normalizePhone(student.phone)) || (fold(lead.name) && fold(student.name) === fold(lead.name)))).map((student) => ({ id: student.id, name: student.name, registeredAt: student.registeredAt, phone: student.phone }))
      : [],
  };
}

// ---------- Prospects as a spreadsheet (daily backup on the laptop, CRM download) ----------
// Excel in French: « ; » between cells, UTF-8 with BOM so accents show. A cell that
// would start a formula (= + - @) is written as text.
const CSV_COLUMNS = [
  ["Agente", (l, s) => agentName(s, l.agentId)], ["Nom", (l) => l.name], ["Téléphone", (l) => phoneDisplay(l.phone)], ["Téléphone 2", (l) => phoneDisplay(l.phone2)], ["Nom WhatsApp", (l) => l.waName],
  ["Ville", (l) => l.city], ["Formation", (l) => l.formation], ["Niveau", (l) => l.level], ["Canal", (l) => l.channel],
  ["Code pub", (l) => l.adCode], ["Étape", (l) => STAGES[stageOf(l)] || ""], ["Statut", (l) => l.status], ["Attente", (l) => WAITING[l.waiting?.code]?.label || (l.waiting?.code === "perso" ? l.waiting.label || "" : "")],
  ["Dernier résultat", (l) => OUTCOMES[l.outcome?.code] || ""], ["Raison perdu", (l) => l.lostReason],
  ["RDV", (l) => String(l.appointmentAt || "").replace("T", " ")], ["Rappel", (l) => casaLocal(l.callbackAt).replace("T", " ")],
  ["Prochaine action", (l) => (l.nextAction?.dueAt ? `${l.nextAction.type || ""} ${casaLocal(l.nextAction.dueAt).replace("T", " ")}`.trim() : "")],
  ["Appels", (l) => l.callAttempts || 0], ["Inscription", (l) => l.registration?.status || ""], ["Ne plus contacter", (l) => (l.doNotContact ? "oui" : "")],
  ["Créé le", (l) => casaLocal(l.createdAt).replace("T", " ")], ["Mis à jour", (l) => casaLocal(l.updatedAt).replace("T", " ")],
  ["Notes", (l) => l.notes], ["Premier message", (l) => l.firstMessage], ["Id", (l) => l.id],
];
function csvCell(value) {
  let text = String(value ?? "").replace(/\r?\n|\r/g, " ");
  if (/^[=+\-@\t]/.test(text)) text = `'${text}`;
  return /[;"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
function prospectsCsv(state, leads) {
  const rows = [CSV_COLUMNS.map(([title]) => title).join(";")];
  (leads || []).forEach((lead) => rows.push(CSV_COLUMNS.map(([, get]) => csvCell(get(lead, state))).join(";")));
  return `﻿${rows.join("\r\n")}\r\n`;
}

module.exports = {
  prospectsCsv, WAITING,
  DeskError, DEFAULT_CONFIG, NO_LEVEL, STAGES, OUTCOMES, QUALIFICATIONS, NEXT_ACTIONS, APPT_STATUSES, TASK_TYPES, FILTERS, ACTIONS,
  casaLocal, casaDay, casaTime, casaToUtc, addDays, weekStart,
  normalizeConfig, normalizeDesk, configOf, formationsOf, deskEnabledFor, actorOf, canSeeLead, visibleLeads, leadForActor, deskLeads,
  phoneCheck, phoneDisplay, phoneFor, phoneUseOf, phoneLabel, numbersOf, NO_NUMBER, findDuplicates, stageOf, computeNextAction, fitFor,
  importWhatsAppList, undoImport, importsFor, IMPORT_KINDS,
  noteMessage, noteChat, readInbox, lastExchange, backInTouch,
  createProspect, recordRecontact, logIncoming, setAdCode, editProspect, addInterest, logTap, applyAction, scheduleCallback, bookAppointment, updateAppointment, updateTask, conflictsFor, slotError, resolveDue,
  assignLead, verifyRegistration, paymentsFor, addNotice, noticesFor, collectReminders,
  flagsFor, buildQueue, agentDashboard, teamDashboard, marketingReport, spendInRange, updateConfig, parsePaperRows, importPaperRows,
  ADS_RULE, adsReport, adsNumbers, rdvChanges, rdvChains, rdvChangeGuard,
  deskPayload, leadDetail, talkLabel, registering,
};
