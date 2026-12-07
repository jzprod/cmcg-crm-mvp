// Lead pipeline: Meta lead-form rows (via Google Sheets or CSV) and WhatsApp leads,
// matched to the ad that produced them, distributed to sales agents, and kept in
// step with the CRM outcomes (RDV / visit / registration) as their status changes.
const crypto = require("crypto");

const LEAD_STATUSES = ["new", "no_answer", "callback", "contacted", "booked", "visited", "registered", "not_interested", "other_city", "not_qualified", "wrong_number"];
const CLOSED_STATUSES = new Set(["registered", "not_interested", "other_city", "not_qualified", "wrong_number"]);
// The centre receives visitors from 11:00 to 20:00; the last RDV starts at 19:30.
const OPENING = { open: "11:00", lastSlot: "19:30" };
const DISTRIBUTION_MODES = ["balanced", "weighted", "adset", "slots", "manual"];

const DEFAULT_TEMPLATES = {
  first: "السلام عليكم {name} 🌸\nمعاك {agent} من مركز CMCG للتكوين بطنجة.\nشكراً بزاف على اهتمامك بالتكوينات ديالنا 🙏\nإمتى يناسبك نتواصلو باش نشرح ليك كلشي بالتفصيل؟",
  reminder: "السلام عليكم {name} 🌸\nكنتمناو تكون بألف خير 😊\nمعاك {agent} من مركز CMCG للتكوين بطنجة.\nبغينا غير نفكروك بالموعد ديالك معانا {day} على الساعة {time} ⏰\n\nإلا كان عندك أي سؤال، ولا بغيتي نصيفطو ليك موقع المركز 📍، ولا محتاج أي مساعدة، غير جاوبنا هنا وحنا رهن الإشارة.\n\nكنتسناوك بكل فرح، ومرحبا بك ديما عندنا 🤍",
};
// Earlier French defaults: replaced by the Arabic ones when nobody customised them.
const OLD_DEFAULTS = new Set([
  "Bonjour {name}, ici {agent} du centre CMCG Tanger. Merci pour votre demande d'information sur nos formations. Quand êtes-vous disponible pour en parler ?",
  "Bonjour {name}, ici {agent} du centre CMCG Tanger. Je vous rappelle votre rendez-vous {day} à {time}. À bientôt !",
]);

function clean(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function now() {
  return new Date().toISOString();
}

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

// Header -> field. Meta's Sheets integration, its CSV download, Zapier and French labels.
const FIELD_ALIASES = {
  externalId: ["id", "lead_id", "leadgen_id", "lead id", "id du prospect"],
  createdTime: ["created_time", "created time", "date", "created", "submitted_at", "date de création", "heure de création"],
  fullName: ["full_name", "full name", "name", "nom complet", "nom et prénom", "nom", "الاسم الكامل", "الاسم"],
  firstName: ["first_name", "first name", "prénom"],
  lastName: ["last_name", "last name", "nom de famille"],
  phone: ["phone_number", "phone number", "phone", "numéro de téléphone", "téléphone", "telephone", "mobile", "whatsapp", "رقم الهاتف", "الهاتف"],
  email: ["email", "e-mail", "adresse e-mail", "البريد الإلكتروني"],
  city: ["city", "ville", "المدينة"],
  adId: ["ad_id", "ad id", "id de la publicité"],
  adName: ["ad_name", "ad name", "nom de la publicité"],
  adSetId: ["adset_id", "ad_set_id", "ad set id", "id de l'ensemble de publicités"],
  adSetName: ["adset_name", "ad_set_name", "ad set name", "nom de l'ensemble de publicités"],
  campaignId: ["campaign_id", "campaign id", "id de la campagne"],
  campaignName: ["campaign_name", "campaign name", "nom de la campagne"],
  formId: ["form_id", "form id"],
  formName: ["form_name", "form name", "nom du formulaire"],
  platform: ["platform", "plateforme"],
  isOrganic: ["is_organic", "organic"],
};
const HEADER_TO_FIELD = new Map();
Object.entries(FIELD_ALIASES).forEach(([field, aliases]) => aliases.forEach((alias) => HEADER_TO_FIELD.set(alias, field)));
const HIDDEN_FIELDS = new Set(["lead_status", "inbox_url", "is_organic"]);

function headerKey(header) {
  return clean(header).toLocaleLowerCase().replace(/[?:*]+$/g, "").trim();
}

// Meta prefixes exported values: "p:+2126…", "ag:120…", "as:…", "c:…", "l:…", "f:…".
function stripMetaPrefix(value) {
  return clean(value).replace(/^(?:p|ag|as|c|l|f):/i, "");
}

// Moroccan numbers to international digits for wa.me / tel: (0612345678 -> 212612345678).
function normalizePhone(value, defaultCountry = "212") {
  let digits = stripMetaPrefix(value).replace(/[^\d+]/g, "");
  if (!digits) return "";
  if (digits.startsWith("+")) return digits.slice(1).replace(/\D/g, "");
  if (digits.startsWith("00")) return digits.slice(2);
  if (digits.startsWith(defaultCountry)) return digits;
  if (digits.startsWith("0") && digits.length === 10) return `${defaultCountry}${digits.slice(1)}`;
  if (digits.length === 9 && /^[5-7]/.test(digits)) return `${defaultCountry}${digits}`;
  return digits;
}

function toIsoDate(value) {
  const text = clean(value);
  if (!text) return "";
  const date = new Date(text);
  if (!Number.isNaN(date.getTime())) return date.toISOString();
  const match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (match) {
    const [, day, month, year, hour = "0", minute = "0"] = match;
    return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute))).toISOString();
  }
  return "";
}

// One sheet / CSV row -> lead fields. Unknown columns are the form's own questions.
// Meta's "Test lead" tool fills every column with "<test lead: dummy data for …>".
function isTestRow(row) {
  return Object.values(row || {}).some((value) => /^(?:p:)?<test lead/i.test(clean(value)));
}

// ---------- What the lead told us in the form (📍 city, 🎓 level, ⏰ call time, 📞 call or WhatsApp) ----------
// Questions are recognised by their emoji, else by their words, so the form can be reworded as long
// as each question keeps its emoji. Agents see these choices on the lead and the alerts respect them.
const PREF_QUESTIONS = [
  ["window", "⏰", /(إمتى|امتى|اوقات|أوقات|الوقت|وقت|quand|heure|créneau)/i],
  ["method", "📞", /(كيفاش تفضل|تفضل نتواصل|comment préférez|appel ou)/i],
  ["level", "🎓", /(المستوى|niveau)/i],
  ["city", "📍", /(فين ساكن|فاين ساكن|مدينة|ville|habitez)/i],
];

// "🌙 المغرب (17:00 – 20:00)" -> { label, start: "17:00", end: "20:00", days: "weekdays" }; "السبت" -> saturday;
// "أي وقت" or no hours -> days "any" (contact as soon as possible).
function parseCallWindow(answer) {
  const text = clean(answer);
  if (!text) return null;
  const label = text.slice(0, 80);
  const match = text.match(/(\d{1,2})(?:\s*[:h.]\s*(\d{2})?)?\s*(?:[–\-—−~]|à|a|إلى|الى|حتى|to)\s*(\d{1,2})(?:\s*[:h.]\s*(\d{2})?)?/i);
  if (!match || /(أي وقت|اي وقت|n.importe|any ?time)/i.test(text)) return { label, start: "", end: "", days: "any" };
  const hhmm = (hour, minute) => `${String(Number(hour)).padStart(2, "0")}:${String(Number(minute || 0)).padStart(2, "0")}`;
  const start = hhmm(match[1], match[2]);
  const end = hhmm(match[3], match[4]);
  if (Number(match[1]) > 23 || Number(match[3]) > 24 || start >= end) return { label, start: "", end: "", days: "any" };
  return { label, start, end, days: /(السبت|samedi|saturday)/i.test(text) ? "saturday" : "weekdays" };
}

function parseContactMethod(answer) {
  const text = clean(answer);
  const whatsapp = /(واتساب|واتس|whatsapp|ميساج|رسالة|message)/i.test(text);
  const call = /(عيط|اتصل|تصل|appel|appelez|call)/i.test(text);
  return whatsapp && !call ? "whatsapp" : call && !whatsapp ? "call" : "";
}

// answers ({ question: answer }) -> { window, method, level, city }, or null when the form asked none of them.
function contactPreferences(answers = {}) {
  const prefs = {};
  const entries = Object.entries(answers || {});
  PREF_QUESTIONS.forEach(([field, emoji, words]) => {
    const found = entries.find(([question]) => question.includes(emoji)) || entries.find(([question]) => words.test(question));
    if (!found || !clean(found[1])) return;
    if (field === "window") prefs.window = parseCallWindow(found[1]);
    else if (field === "method") prefs.method = parseContactMethod(found[1]);
    else prefs[field] = clean(found[1]).slice(0, 80);
  });
  return Object.keys(prefs).length ? prefs : null;
}

// Morocco wall-clock time (UTC+1, UTC+0 during Ramadan) for alerts and "when to call".
const MOROCCO = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" });
function moroccoParts(ms) {
  const parts = Object.fromEntries(MOROCCO.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute), weekday: parts.weekday };
}
function moroccoTime(year, month, day, hour, minute) {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let ms = wanted;
  for (let i = 0; i < 2; i += 1) {
    const seen = moroccoParts(ms);
    ms += wanted - Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute);
  }
  return ms;
}

// The time the lead chose, on its next days (Morocco time): [[startMs, endMs], ...], at most `max` days
// within the 9 days after the form. The first one starts at the form time when the form was sent inside
// the window. "Any time" or no choice -> [] (contact at once, as before).
function contactWindows(createdMs, window, { max = 3 } = {}) {
  if (!Number.isFinite(createdMs) || !window || window.days === "any" || !window.start || !window.end) return [];
  const [startHour, startMinute] = window.start.split(":").map(Number);
  const [endHour, endMinute] = window.end.split(":").map(Number);
  // Step from noon so a clock change (Ramadan) never skips or repeats a day.
  const first = moroccoParts(createdMs);
  const noon = moroccoTime(first.year, first.month, first.day, 12, 0);
  const list = [];
  for (let offset = 0; offset < 9 && list.length < max; offset += 1) {
    const date = moroccoParts(noon + offset * 86400000);
    const open = window.days === "saturday" ? date.weekday === "Sat" : !["Sat", "Sun"].includes(date.weekday);
    if (!open) continue;
    const start = moroccoTime(date.year, date.month, date.day, startHour, startMinute);
    const end = moroccoTime(date.year, date.month, date.day, endHour, endMinute);
    if (end > createdMs) list.push([Math.max(start, createdMs), end]);
  }
  return list;
}

// When the agent should first contact the lead: the start of the next window the lead chose (Mon–Fri,
// or Saturday) at or after the form, or the form time itself (inside the window, "any time", no choice).
function callDueAt(createdMs, window) {
  const first = contactWindows(createdMs, window, { max: 1 })[0];
  return first ? first[0] : createdMs;
}

// Saved on the lead: dueAt (first contact time) and windows (the chosen time on its next days, ISO).
function contactSchedule(createdAt, prefs) {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return {};
  const windows = contactWindows(created, prefs?.window);
  const iso = (ms) => new Date(ms).toISOString();
  return { dueAt: iso(windows.length ? windows[0][0] : created), ...(windows.length ? { windows: windows.map(([start, end]) => [iso(start), iso(end)]) } : {}) };
}

// Leads saved before the time-window warnings: add their windows (dueAt stays as it was).
function fillContactWindows(state) {
  let filled = 0;
  (state.crmLeads || []).forEach((lead) => {
    if (lead.windows || !lead.prefs?.window?.start) return;
    const { windows } = contactSchedule(lead.createdAt, lead.prefs);
    if (!windows) return;
    lead.windows = windows;
    filled += 1;
  });
  return filled;
}

// ---------- Time-window warnings ----------
// A lead who chose a time in the form must be contacted inside it. The agent is warned when the time
// comes ("now"), 30 minutes before it ends ("closing") and when it ended without contact ("missed");
// a missed lead comes back the next day at the same time (up to 3 days). The warnings stop as soon as
// the agent calls or messages the lead (from 15 minutes before its time) or gives it another status.
const WINDOW_CLOSING_MS = 30 * 60000;
const WINDOW_GRACE_MS = 15 * 60000;
const WINDOW_OPEN_STATUSES = new Set(["new", "no_answer"]);
function leadWindows(lead) {
  const saved = Array.isArray(lead?.windows) ? lead.windows.map(([start, end]) => [Date.parse(start), Date.parse(end)]).filter(([start, end]) => start < end) : [];
  return saved.length ? saved : contactWindows(Date.parse(lead?.createdAt), lead?.prefs?.window);
}
// Last call or WhatsApp message to the lead (taps included).
function lastTouchMs(lead) {
  return Math.max(0, ...[lead.lastContactAt, lead.lastCallAt, lead.lastWhatsappAt, lead.lastTapAt].map((value) => Date.parse(value || "") || 0));
}
// -> null (no time chosen, or already contacted), or { key: "later" | "now" | "closing" | "missed", round,
// start, end } where round is the day (0 = first) and start/end that day's window; missed adds next/nextEnd
// (the next day's window) while there is one, and lasts 24 hours after the last day.
function windowAlert(lead, nowMs = Date.now()) {
  if (!lead || !WINDOW_OPEN_STATUSES.has(lead.status)) return null;
  const windows = leadWindows(lead);
  if (!windows.length || lastTouchMs(lead) >= windows[0][0] - WINDOW_GRACE_MS) return null;
  let missed = null;
  for (let round = 0; round < windows.length; round += 1) {
    const [start, end] = windows[round];
    if (nowMs < start) return missed ? { ...missed, next: start, nextEnd: end } : { key: "later", round, start, end };
    if (nowMs < end) return { key: nowMs >= end - WINDOW_CLOSING_MS ? "closing" : "now", round, start, end };
    missed = { key: "missed", round, start, end };
  }
  return missed && nowMs - missed.end < 24 * 3600000 ? missed : null;
}
const AR_DAYS = { Mon: "الاثنين", Tue: "الثلاثاء", Wed: "الأربعاء", Thu: "الخميس", Fri: "الجمعة", Sat: "السبت", Sun: "الأحد" };
function moroccoClock(ms) {
  const parts = moroccoParts(ms);
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}
// "اليوم 17:00", "غداً 17:00", "الاثنين 17:00" (Morocco time), for the alert texts.
function moroccoWhen(ms, nowMs = Date.now()) {
  const dayOf = (value) => { const parts = moroccoParts(value); return Date.UTC(parts.year, parts.month - 1, parts.day); };
  const days = Math.round((dayOf(ms) - dayOf(nowMs)) / 86400000);
  return `${days === 0 ? "اليوم" : days === 1 ? "غداً" : AR_DAYS[moroccoParts(ms).weekday] || ""} ${moroccoClock(ms)}`;
}

function normalizeLeadRow(row) {
  const lead = { answers: {} };
  Object.entries(row || {}).forEach(([header, raw]) => {
    const key = headerKey(header);
    const value = clean(raw);
    if (!key || value === "") return;
    const field = HEADER_TO_FIELD.get(key);
    if (field) {
      if (!lead[field]) lead[field] = value;
    } else if (!HIDDEN_FIELDS.has(key)) {
      lead.answers[clean(header).replace(/_/g, " ")] = value;
    }
  });
  ["externalId", "adId", "adSetId", "campaignId", "formId"].forEach((field) => { if (lead[field]) lead[field] = stripMetaPrefix(lead[field]); });
  // Meta writes spaces as "_" and people type names in fancy Unicode (ℂ𝕠𝕟 → Con).
  const tidy = (value) => clean(String(value || "").normalize("NFKC").replace(/_+/g, " ").replace(/\s+/g, " "));
  const fullName = tidy(lead.fullName || [lead.firstName, lead.lastName].filter(Boolean).join(" "));
  Object.keys(lead.answers).forEach((question) => { lead.answers[question] = tidy(lead.answers[question]); });
  return {
    externalId: lead.externalId || "",
    createdAt: toIsoDate(lead.createdTime) || now(),
    name: fullName,
    phone: normalizePhone(lead.phone),
    phoneRaw: stripMetaPrefix(lead.phone),
    email: clean(lead.email),
    city: clean(lead.city),
    meta: {
      adId: lead.adId || "",
      adName: clean(lead.adName),
      adSetId: lead.adSetId || "",
      adSetName: clean(lead.adSetName),
      campaignId: lead.campaignId || "",
      campaignName: clean(lead.campaignName),
      formId: lead.formId || "",
      formName: clean(lead.formName),
      platform: clean(lead.platform),
    },
    answers: lead.answers,
    prefs: contactPreferences(lead.answers),
  };
}

const lower = (value) => clean(value).toLocaleLowerCase();

// Link a lead to the CRM's ad / ad set / campaign by Meta IDs, then by names.
// Link a lead to its ad using ONLY the Meta ids written by the lead form
// (ad_id, adset_id, campaign_id). Names are never used: two ads can share a name.
function attributeLead(state, lead) {
  const meta = lead.meta || {};
  const ad = meta.adId ? state.creatives.find((item) => item.metaAdId === meta.adId) || null : null;
  let adSet = meta.adSetId ? state.adSets.find((item) => item.metaAdSetId === meta.adSetId) || null : null;
  let campaign = meta.campaignId ? state.campaigns.find((item) => item.metaCampaignId === meta.campaignId) || null : null;
  if (ad && !adSet) adSet = state.adSets.find((item) => item.id === ad.adSetId) || null;
  if (adSet && !campaign) campaign = state.campaigns.find((item) => item.id === adSet.campaignId) || null;
  return { creativeId: ad?.id || "", adSetId: adSet?.id || "", campaignId: campaign?.id || "" };
}

// Rebuild every lead's results from its current status (used on startup).
function resyncLeadOutcomes(state) {
  const before = JSON.stringify((state.outcomes || []).filter((outcome) => outcome.leadId));
  (state.crmLeads || []).forEach((lead) => syncLeadOutcomes(state, lead));
  return JSON.stringify((state.outcomes || []).filter((outcome) => outcome.leadId)) !== before;
}

// Re-check every form lead's ad attribution (after a Meta import, or to fix older
// name-based matches) and move its RDV/visit/registration results with it.
function reattributeLeads(state) {
  let changed = 0;
  (state.crmLeads || []).forEach((lead) => {
    // Form leads and WhatsApp leads whose ad came from the Cloud API (never manual picks).
    if (lead.demo || !lead.meta || !(lead.source === "form" || lead.attributionSource === "api")) return;
    // Leads typed by hand keep what the agent chose (they have no Meta ids to re-check).
    if (lead.attributionSource !== "api" && (lead.manual || !lead.externalId)) {
      if (lead.source === "form" && !lead.campaignId && !lead.adSetId && !lead.creativeId) {
        applyManualSource(state, lead);
        if (lead.campaignId) { syncLeadOutcomes(state, lead); changed += 1; }
      }
      return;
    }
    const next = attributeLead(state, lead);
    if (next.creativeId === (lead.creativeId || "") && next.adSetId === (lead.adSetId || "") && next.campaignId === (lead.campaignId || "")) return;
    Object.assign(lead, next);
    syncLeadOutcomes(state, lead);
    changed += 1;
  });
  return changed;
}

// Templates keep their line breaks (WhatsApp shows them); only trim each line.
function templateText(value, fallback) {
  const text = String(value ?? "").split("\n").map((line) => line.replace(/[ \t]+/g, " ").trim()).join("\n").trim();
  return !text || OLD_DEFAULTS.has(text) ? fallback : text;
}

// "2026-10-10T19:30" -> null when inside opening hours, else the error to show.
function appointmentError(value) {
  const match = String(value || "").match(/T(\d{2}):(\d{2})/);
  if (!match) return null;
  const time = `${match[1]}:${match[2]}`;
  return time < OPENING.open || time > OPENING.lastSlot ? "المركز مفتوح من 11:00 إلى 20:00، اختاري موعداً بين 11:00 و19:30" : null;
}

function defaultDistribution() {
  return { mode: "balanced", agents: {}, templates: { ...DEFAULT_TEMPLATES } };
}

function normalizeDistribution(input = {}) {
  const base = defaultDistribution();
  const agents = {};
  Object.entries(input.agents || {}).forEach(([agentId, value]) => {
    const weight = Number(value?.weight);
    agents[agentId] = { active: value?.active !== false, hidden: value?.hidden === true, weight: Number.isFinite(weight) && weight >= 0 ? Math.round(weight * 100) / 100 : 1 };
  });
  return {
    mode: DISTRIBUTION_MODES.includes(input.mode) ? input.mode : base.mode,
    agents,
    templates: {
      first: templateText(input.templates?.first, base.templates.first),
      reminder: templateText(input.templates?.reminder, base.templates.reminder),
    },
  };
}

function agentSetting(distribution, agentId) {
  return distribution.agents[agentId] || { active: true, weight: 1 };
}

// Agents who receive automatic leads under this distribution.
function distributionPool(state, distribution) {
  const mode = distribution.mode;
  return (state.agents || []).filter((agent) => agent.active !== false && agentSetting(distribution, agent.id).active && !agentSetting(distribution, agent.id).hidden && (mode !== "weighted" || agentSetting(distribution, agent.id).weight > 0));
}

// slots: the owner depends only on WHEN the Meta form was sent (lead.createdAt), so the
// website's thank-you page (cmcg.ma/ar/merci, via GET /api/public/lead-agent) shows the
// same agent seconds after the form, before the sheet reaches the CRM. Five-minute windows go
// round the agents in the rotation (ordered by id): Souad, Wiam, Souad… twelve switches an
// hour, so every agent gets leads from every hour, ad and audience (similar quality, like a
// rotation). The order also moves by one each day.
//
// The rotation itself has a history (settings.leadPool, recorded on every save by
// recordPoolChange): pausing, resuming, adding or removing an agent changes the owner only
// for forms sent from that moment on. A form sent before keeps the agent the thank-you page
// showed, even when the sheet reaches the CRM later. Only an agent deleted or deactivated
// since then (she can no longer receive leads) hands her slots to the next agent of that rotation.
//
// A form sent in the last seconds of a window can reach the page in the next one: the CRM
// remembers which agent the page showed (rememberShown, 30 minutes) and gives the lead to her.
const SLOT_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const POOL_LOG_MAX = 300;
const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Ids of the agents in the 5-minute rotation right now (active, not paused, not hidden).
function slotPoolIds(state, distribution = state?.settings?.leadDistribution) {
  const slots = { ...normalizeDistribution(distribution || {}), mode: "slots" };
  return distributionPool(state || {}, slots).map((agent) => String(agent.id)).sort(byId);
}

// Called on every save: appends { from, ids } when the rotation differs from the last record.
function recordPoolChange(state, at = Date.now()) {
  if (!state || typeof state !== "object") return false;
  state.settings = state.settings && typeof state.settings === "object" ? state.settings : {};
  const log = Array.isArray(state.settings.leadPool) ? state.settings.leadPool : [];
  const ids = slotPoolIds(state);
  const last = log[log.length - 1];
  if (last && Array.isArray(last.ids) && last.ids.join("\n") === ids.join("\n")) return false;
  state.settings.leadPool = [...log, { from: new Date(at).toISOString(), ids }].slice(-POOL_LOG_MAX);
  return true;
}

// The rotation in effect at `ms`: the last record at or before it (before the first record, the
// oldest one). No record yet: the current rotation.
function poolIdsAt(state, ms, distribution) {
  const log = (Array.isArray(state?.settings?.leadPool) ? state.settings.leadPool : [])
    .filter((item) => item && Array.isArray(item.ids) && Number.isFinite(Date.parse(item.from)));
  if (!log.length) return slotPoolIds(state, distribution);
  let entry = log[0];
  for (const item of log) {
    if (Date.parse(item.from) <= ms) entry = item;
    else break;
  }
  return entry.ids.map(String);
}

function slotOwner(state, distribution, at = Date.now()) {
  let ms = at instanceof Date ? at.getTime() : typeof at === "number" ? at : Date.parse(at);
  if (!Number.isFinite(ms)) ms = Date.now();
  const start = Math.floor(ms / SLOT_MS) * SLOT_MS;
  const ids = poolIdsAt(state, ms, distribution);
  const canReceive = new Set((state?.agents || []).filter((agent) => agent.active !== false).map((agent) => String(agent.id)));
  let agentId = "";
  if (ids.length) {
    const index = (Math.floor(ms / SLOT_MS) + Math.floor(ms / DAY_MS)) % ids.length;
    agentId = [...ids.slice(index), ...ids.slice(0, index)].find((id) => canReceive.has(id)) || "";
  }
  return { agentId, slotStart: new Date(start).toISOString(), slotEnd: new Date(start + SLOT_MS).toISOString() };
}

// What the thank-you page showed, kept in memory for 30 minutes (the sheet arrives about a
// minute after the form). `at` is the page's estimate of when the form was sent: usually
// within a few seconds of the real created_time, later when the lead read the end screen a while.
const SHOWN_KEEP_MS = 30 * 60 * 1000;
const SHOWN_MAX = 2000;
const SHOWN_WINDOW = { before: 10 * 1000, after: 40 * 1000 }; // estimate minus real send time
let shownLog = [];
function rememberShown(atMs, agentId, now = Date.now()) {
  if (!agentId || !Number.isFinite(atMs)) return;
  shownLog = shownLog.filter((item) => now - item.seenAt < SHOWN_KEEP_MS).slice(-(SHOWN_MAX - 1));
  shownLog.push({ at: atMs, agentId: String(agentId), seenAt: now });
}
// The agent shown to the visit closest to this send time, or "" when no visit matches.
function shownAgentFor(sentMs, now = Date.now()) {
  let best = null;
  for (const item of shownLog) {
    const diff = item.at - sentMs;
    if (now - item.seenAt >= SHOWN_KEEP_MS || diff < -SHOWN_WINDOW.before || diff > SHOWN_WINDOW.after) continue;
    if (!best || Math.abs(diff) < best.distance) best = { agentId: item.agentId, distance: Math.abs(diff) };
  }
  return best?.agentId || "";
}
function clearShown() {
  shownLog = [];
}

// Who gets the next lead. balanced: fewest leads today, then this week.
// weighted: leads in the last 30 days in proportion to each agent's weight.
// adset: the agent named in the ad set, else balanced. manual: nobody.
// slots: the agent the thank-you page showed for this form, else the agent owning the
// five-minute window the form was sent in (slotOwner above).
// Strictly increasing time for automatic assignments (a sheet batch arrives in the same ms).
let lastAutoAssign = 0;
function nextAutoAssignTime() {
  lastAutoAssign = Math.max(Date.now(), lastAutoAssign + 1);
  return new Date(lastAutoAssign).toISOString();
}

function pickAgent(state, lead, distribution, at = new Date()) {
  const mode = distribution.mode;
  if (mode === "manual") return "";
  // By the time the form was sent (Meta created_time) and the rotation of that moment, never by
  // when the sheet arrived: an agent paused since then still gets the leads that saw her number.
  if (mode === "slots") {
    const created = Date.parse(lead.createdAt);
    const sent = Number.isFinite(created) ? created : new Date(at).getTime();
    const shown = shownAgentFor(sent);
    if (shown && (state.agents || []).some((agent) => String(agent.id) === shown && agent.active !== false)) return shown;
    return slotOwner(state, distribution, sent).agentId;
  }
  const pool = distributionPool(state, distribution);
  if (mode === "adset" && lead.adSetId) {
    const adSet = state.adSets.find((item) => item.id === lead.adSetId);
    if (adSet?.agentId && pool.some((agent) => agent.id === adSet.agentId)) return adSet.agentId;
  }
  if (!pool.length) return "";
  // Rotation, not catch-up: only automatic assignments count (not transfers or
  // leads typed by hand), and an agent back from a pause never gets a backlog.
  const autoAssigned = (state.crmLeads || [])
    .filter((item) => item.agentId && !item.demo && (item.autoAssignedAt || (item.history?.[0]?.type === "created" && item.history[0].auto && item.assignedAt)))
    .map((item) => ({ agentId: item.agentId, at: item.autoAssignedAt || item.assignedAt }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const lastAt = (agentId) => autoAssigned.find((item) => item.agentId === agentId)?.at || "";
  const byWait = (a, b) => String(lastAt(a.id)).localeCompare(String(lastAt(b.id))) || String(a.name).localeCompare(String(b.name));
  if (mode !== "weighted") return [...pool].sort(byWait)[0].id;
  // Weighted: smooth rotation over the last "sum of weights" automatic leads of the current team.
  const weightOf = (agentId) => agentSetting(distribution, agentId).weight || 1;
  const ids = new Set(pool.map((agent) => agent.id));
  const windowSize = Math.max(1, Math.round(pool.reduce((sum, agent) => sum + weightOf(agent.id), 0)));
  const recent = autoAssigned.filter((item) => ids.has(item.agentId)).slice(0, windowSize - 1);
  const share = (agentId) => recent.filter((item) => item.agentId === agentId).length / weightOf(agentId);
  return [...pool].sort((a, b) => share(a.id) - share(b.id) || weightOf(b.id) - weightOf(a.id) || byWait(a, b))[0].id;
}

function pushHistory(lead, type, details = {}, by = "") {
  lead.history = Array.isArray(lead.history) ? lead.history : [];
  lead.history.push({ at: now(), type, by, ...details });
}

// Keep CRM outcomes in step with the lead: an RDV once booked stays a "booked"
// outcome; "visited" adds a "showed" (visited without registering); "registered"
// replaces it with "registered". Outcomes carry leadId so they never duplicate.
const RDV_STATUSES = new Set(["booked", "visited", "registered"]);
// An RDV counts while the lead is booked/visited/registered, and stays counted
// when the person did not show up or did not register (status changed after the
// appointment time). Changed BEFORE the appointment = a test or a cancellation.
function leadHadRdv(lead) {
  if (!lead.bookedAt) return false;
  if (RDV_STATUSES.has(lead.status)) return true;
  const appointment = lead.appointmentAt ? new Date(lead.appointmentAt).getTime() : NaN;
  const changed = new Date(lead.statusAt || 0).getTime();
  return Number.isFinite(appointment) && changed >= appointment;
}
function syncLeadOutcomes(state, lead) {
  // Demo leads never touch the ad results.
  if (lead.demo) { state.outcomes = state.outcomes.filter((outcome) => outcome.leadId !== lead.id); return; }
  const wanted = new Map();
  const day = (iso) => String(iso || "").slice(0, 10);
  const firstContact = day(lead.createdAt);
  if (leadHadRdv(lead)) wanted.set("booked", day(lead.bookedAt));
  if (lead.status === "registered") wanted.set("registered", day(lead.registeredAt || lead.statusAt));
  else if (lead.status === "visited") wanted.set("showed", day(lead.visitedAt || lead.statusAt));
  state.outcomes = state.outcomes.filter((outcome) => outcome.leadId !== lead.id || wanted.has(outcome.type));
  const level = lead.creativeId ? "ad" : lead.adSetId ? "adSet" : lead.campaignId ? "campaign" : lead.agentId ? "agent" : "";
  if (!level) return;
  const targetId = lead.creativeId || lead.adSetId || lead.campaignId || lead.agentId;
  wanted.forEach((date, type) => {
    let outcome = state.outcomes.find((item) => item.leadId === lead.id && item.type === type);
    if (!outcome) {
      outcome = { id: newId("out"), leadId: lead.id, type, auto: true, createdAt: now() };
      state.outcomes.push(outcome);
    }
    Object.assign(outcome, {
      assignmentLevel: level,
      targetId,
      creativeId: lead.creativeId || "",
      adSetId: lead.adSetId || "",
      campaignId: lead.campaignId || "",
      agentId: lead.agentId || "",
      personName: lead.name || "",
      phone: lead.phone || "",
      date: date || day(now()),
      sourceDate: firstContact,
      notes: `Lead (${lead.source === "form" ? "lead form" : "WhatsApp"})`,
    });
  });
}

// Insert or update form leads. Duplicates are matched by Meta lead id, then by phone
// within the same form/campaign, so re-sending the whole sheet is safe.
function ingestLeadRows(state, rows, { distribution, source = "form", at = new Date() } = {}) {
  state.crmLeads = Array.isArray(state.crmLeads) ? state.crmLeads : [];
  const summary = { received: 0, added: 0, updated: 0, skipped: 0, assigned: {} };
  (rows || []).forEach((row) => {
    summary.received += 1;
    if (isTestRow(row)) { summary.test = (summary.test || 0) + 1; return; }
    const data = normalizeLeadRow(row);
    if (!data.phone && !data.name && !data.email) { summary.skipped += 1; return; }
    const existing = state.crmLeads.find((lead) => (data.externalId && lead.externalId === data.externalId)
      || (!data.externalId && data.phone && lead.phone === data.phone && lead.source === source
        && (lead.meta?.formId || lead.meta?.campaignName || "") === (data.meta.formId || data.meta.campaignName || "")));
    if (existing) {
      // Fill gaps only; never overwrite what agents changed.
      ["name", "email", "city", "phoneRaw"].forEach((key) => { if (!existing[key] && data[key]) existing[key] = data[key]; });
      if (!existing.phone && data.phone) existing.phone = data.phone;
      existing.meta = { ...data.meta, ...Object.fromEntries(Object.entries(existing.meta || {}).filter(([, value]) => value)) };
      existing.answers = { ...data.answers, ...(existing.answers || {}) };
      if (!existing.prefs && data.prefs) {
        existing.prefs = data.prefs;
        Object.assign(existing, contactSchedule(existing.createdAt, data.prefs));
      }
      if (!existing.creativeId && !existing.adSetId && !existing.campaignId) Object.assign(existing, attributeLead(state, existing));
      summary.updated += 1;
      return;
    }
    const lead = {
      id: newId("lea"),
      source,
      ...data,
      ...attributeLead(state, data),
      // When to contact: the start of the window the lead chose in the form (else the form time),
      // and that window on its next days for the time-window warnings.
      ...(data.prefs ? contactSchedule(data.createdAt, data.prefs) : {}),
      status: "new",
      statusAt: data.createdAt,
      agentId: "",
      assignedAt: "",
      appointmentAt: "",
      bookedAt: "",
      remindedAt: "",
      callAttempts: 0,
      notes: "",
      history: [],
      importedAt: now(),
      updatedAt: now(),
    };
    lead.agentId = pickAgent(state, lead, distribution, at);
    if (lead.agentId) {
      lead.assignedAt = now();
      lead.autoAssignedAt = nextAutoAssignTime();
      summary.assigned[lead.agentId] = (summary.assigned[lead.agentId] || 0) + 1;
    }
    pushHistory(lead, "created", { agentId: lead.agentId, auto: true });
    state.crmLeads.push(lead);
    summary.added += 1;
  });
  return summary;
}

// Remember where each Instant Form lead was imported from (spreadsheet + tab), next to
// its Meta lead id (externalId) and form id (meta.formId). Set once, never overwritten,
// so the Meta lead feedback only ever writes back to the sheet the lead came from.
function tagIntake(state, rows, { spreadsheetId = "", sheetName = "", sheetGid = "", via = "" } = {}) {
  if (!spreadsheetId) return 0;
  let tagged = 0;
  (rows || []).forEach((row) => {
    if (isTestRow(row)) return;
    const externalId = normalizeLeadRow(row).externalId;
    if (!externalId) return;
    const lead = (state.crmLeads || []).find((item) => item.externalId === externalId && item.source === "form");
    if (!lead || lead.intake?.spreadsheetId) return;
    lead.intake = { channel: "meta_instant_form", spreadsheetId, sheetName, sheetGid, formId: lead.meta?.formId || "", importedAt: lead.importedAt || now(), via };
    tagged += 1;
  });
  return tagged;
}

// Apply a status / RDV / note change from an agent and resync outcomes.
function updateLead(state, lead, body = {}, by = "") {
  const changes = {};
  if (body.status !== undefined) {
    const status = clean(body.status);
    if (!LEAD_STATUSES.includes(status)) throw new Error("اختاري نتيجة صحيحة");
    if (status !== lead.status) {
      changes.status = { from: lead.status, to: status };
      lead.status = status;
      lead.statusAt = now();
      if (status === "booked" && !lead.bookedAt) lead.bookedAt = now();
      if (status === "visited") lead.visitedAt = now();
      if (status === "registered") {
        lead.registeredAt = now();
        if (!lead.bookedAt) lead.bookedAt = now(); // a student who registers had an RDV
      }
      if (status === "no_answer") lead.callAttempts = Number(lead.callAttempts || 0) + 1;
    }
  }
  if (body.appointmentAt !== undefined) {
    const at = clean(body.appointmentAt);
    if (at && Number.isNaN(new Date(at).getTime())) throw new Error("اختاري تاريخ الموعد ووقته");
    if (at && appointmentError(at)) throw new Error(appointmentError(at));
    if (at !== lead.appointmentAt) {
      changes.appointmentAt = { from: lead.appointmentAt, to: at };
      lead.appointmentAt = at;
      lead.remindedAt = "";
      if (at && !lead.bookedAt) lead.bookedAt = now();
      if (at && ["new", "no_answer", "contacted"].includes(lead.status)) {
        lead.status = "booked";
        lead.statusAt = now();
        changes.status = { to: "booked" };
      }
    }
  }
  if (body.callbackAt !== undefined) {
    const at = clean(body.callbackAt);
    if (at && Number.isNaN(new Date(at).getTime())) throw new Error("اختاري وقت إعادة الاتصال");
    if (at !== (lead.callbackAt || "")) { lead.callbackAt = at; changes.callbackAt = at; }
  }
  if (body.notes !== undefined && clean(body.notes) !== lead.notes) { lead.notes = clean(body.notes); changes.notes = true; }
  if (body.name !== undefined && clean(body.name)) lead.name = clean(body.name);
  if (body.phone !== undefined && clean(body.phone)) lead.phone = normalizePhone(body.phone);
  if (body.lostReason !== undefined) lead.lostReason = clean(body.lostReason);
  if (body.contacted) {
    lead.callAttempts = Number(lead.callAttempts || 0) + 1;
    lead.lastContactAt = now();
    changes.contact = clean(body.contacted);
    if (["whatsapp", "reminder"].includes(changes.contact)) lead.lastWhatsappAt = now();
    else lead.lastCallAt = now();
  }
  if (body.reminded) { lead.remindedAt = now(); changes.reminded = true; }
  // Every tap on call / WhatsApp is logged, even before the result is chosen.
  if (body.tap) {
    const channel = clean(body.tap) === "whatsapp" ? "whatsapp" : clean(body.tap) === "reminder" ? "reminder" : "call";
    lead.lastTapAt = now();
    if (channel === "call") lead.lastCallAt = now(); else lead.lastWhatsappAt = now();
    pushHistory(lead, "tap", { channel }, by);
  }
  lead.updatedAt = now();
  if (Object.keys(changes).length) pushHistory(lead, "updated", changes, by);
  syncLeadOutcomes(state, lead);
  return lead;
}

// The current lead-form campaign: the campaign of the latest sheet lead (by Meta id).
function formCampaignFor(state) {
  const latest = (state.crmLeads || [])
    .filter((lead) => !lead.demo && lead.source === "form" && lead.externalId && lead.meta?.campaignId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  for (const lead of latest) {
    const campaign = (state.campaigns || []).find((item) => item.metaCampaignId === lead.meta.campaignId);
    if (campaign) return campaign;
  }
  return null;
}
// A hand-added lead on the leads dashboard belongs to the lead-form campaign
// unless the agent picked WhatsApp or a specific ad set.
function applyManualSource(state, lead) {
  if (lead.source === "form" && !lead.creativeId && !lead.adSetId && !lead.campaignId) {
    const campaign = formCampaignFor(state);
    if (campaign) { lead.campaignId = campaign.id; lead.attributionSource = "manual"; }
  }
  return lead;
}

function createManualLead(state, body = {}, { by = "", agentId = "" } = {}) {
  const data = normalizeLeadRow({ full_name: body.name, phone_number: body.phone, email: body.email, city: body.city });
  if (!data.phone) throw new Error("أدخلي رقم هاتف الشخص");
  const lead = {
    id: newId("lea"),
    source: body.source === "whatsapp" ? "whatsapp" : "form",
    ...data,
    createdAt: toIsoDate(body.createdAt) || now(),
    creativeId: "", adSetId: "", campaignId: "",
    status: "new", statusAt: now(),
    agentId: agentId || clean(body.agentId),
    assignedAt: now(),
    appointmentAt: "", bookedAt: "", remindedAt: "", callAttempts: 0,
    notes: clean(body.notes),
    history: [], importedAt: now(), updatedAt: now(),
  };
  const target = { creativeId: clean(body.creativeId), adSetId: clean(body.adSetId), campaignId: clean(body.campaignId) };
  const ad = target.creativeId ? state.creatives.find((item) => item.id === target.creativeId) : null;
  const adSet = state.adSets.find((item) => item.id === (target.adSetId || ad?.adSetId));
  const campaign = state.campaigns.find((item) => item.id === (target.campaignId || adSet?.campaignId));
  Object.assign(lead, { creativeId: ad?.id || "", adSetId: adSet?.id || "", campaignId: campaign?.id || "" });
  lead.attributionSource = lead.creativeId || lead.adSetId || lead.campaignId ? "manual" : "";
  lead.manual = true;
  applyManualSource(state, lead);
  pushHistory(lead, "created", { agentId: lead.agentId }, by);
  state.crmLeads.push(lead);
  if (body.status && body.status !== "new") updateLead(state, lead, { status: body.status }, by);
  return lead;
}

// A message arrived through the WhatsApp Cloud API webhook. Creates the lead or
// updates the existing one (matched by phone). The first acquisition source is
// kept forever; later ad clicks are only appended to lead.referrals.
// Returns { lead, created }.
function upsertWhatsappLead(state, message, { distribution, agentId = "" } = {}) {
  state.crmLeads = Array.isArray(state.crmLeads) ? state.crmLeads : [];
  const phone = normalizePhone(message.from);
  if (!phone) return { lead: null, created: false };
  const referral = message.referral || null;
  const fromAd = Boolean(referral && (referral.ctwaClid || (referral.sourceType === "ad" && referral.sourceId)));
  const existing = state.crmLeads
    .filter((lead) => !lead.demo && lead.phone === phone)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  const touch = (lead) => {
    lead.lastInboundAt = message.at || now();
    lead.inboundCount = Number(lead.inboundCount || 0) + 1;
    if (!lead.name && message.name) lead.name = clean(message.name);
    if (!lead.waPhoneNumberId && message.phoneNumberId) lead.waPhoneNumberId = message.phoneNumberId;
    lead.updatedAt = now();
  };
  if (existing) {
    touch(existing);
    if (referral) {
      existing.referrals = [...(existing.referrals || []), { ...referral, at: message.at || now() }].slice(-10);
      // An older lead with no ad yet keeps its source; only a lead with no
      // acquisition record at all takes this first confirmed ad.
      if (fromAd && !existing.acquisition && !existing.creativeId && !existing.adSetId && !existing.campaignId) {
        existing.acquisition = { via: "ctwa", confirmed: true, ...referral, at: message.at || now() };
        existing.attributionSource = "api";
        if (referral.ctwaClid) existing.ctwaClid = referral.ctwaClid;
        existing.meta = { ...(existing.meta || {}), adId: referral.sourceId || existing.meta?.adId || "" };
        Object.assign(existing, attributeLead(state, existing));
        syncLeadOutcomes(state, existing);
      }
    }
    pushHistory(existing, "inbound", { channel: "whatsapp", fromAd }, "whatsapp");
    return { lead: existing, created: false };
  }
  const lead = {
    id: newId("lea"),
    source: "whatsapp",
    externalId: "",
    createdAt: message.at || now(),
    name: clean(message.name),
    phone,
    phoneRaw: message.from,
    email: "", city: "",
    meta: { adId: fromAd ? referral.sourceId : "", adName: referral?.headline || "", platform: "whatsapp" },
    answers: message.text ? { "أول رسالة": message.text } : {},
    acquisition: fromAd ? { via: "ctwa", confirmed: true, ...referral, at: message.at || now() } : { via: "organic", confirmed: true, at: message.at || now() },
    attributionSource: fromAd ? "api" : "",
    ctwaClid: referral?.ctwaClid || "",
    referrals: referral ? [{ ...referral, at: message.at || now() }] : [],
    waPhoneNumberId: message.phoneNumberId || "",
    lastInboundAt: message.at || now(),
    inboundCount: 1,
    creativeId: "", adSetId: "", campaignId: "",
    status: "new", statusAt: now(),
    agentId: "", assignedAt: "",
    appointmentAt: "", bookedAt: "", remindedAt: "", callAttempts: 0,
    notes: "", history: [], importedAt: now(), updatedAt: now(),
  };
  if (fromAd) Object.assign(lead, attributeLead(state, lead));
  lead.agentId = agentId && state.agents.some((agent) => agent.id === agentId) ? agentId : pickAgent(state, lead, distribution || normalizeDistribution({}), new Date());
  if (lead.agentId) { lead.assignedAt = now(); if (!agentId) lead.autoAssignedAt = nextAutoAssignTime(); }
  pushHistory(lead, "created", { agentId: lead.agentId, auto: true, channel: "whatsapp", fromAd }, "whatsapp");
  state.crmLeads.push(lead);
  return { lead, created: true };
}

// The agent answered from the WhatsApp Business app (coexistence echo).
function recordWhatsappEcho(state, echo) {
  const phone = normalizePhone(echo.to);
  const lead = (state.crmLeads || []).filter((item) => !item.demo && item.phone === phone).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  if (!lead) return null;
  lead.lastWhatsappAt = echo.at || now();
  lead.lastTapAt = lead.lastWhatsappAt;
  pushHistory(lead, "tap", { channel: "whatsapp", echo: true }, "whatsapp");
  return lead;
}

function fillTemplate(template, lead, { agentName = "", locale = "fr-FR" } = {}) {
  const at = lead.appointmentAt ? new Date(lead.appointmentAt) : null;
  const firstName = clean(lead.name).split(" ")[0] || "";
  const values = {
    name: firstName,
    fullname: clean(lead.name),
    agent: agentName,
    day: at ? at.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" }) : "",
    time: at ? at.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) : "",
  };
  return String(template || "").replace(/\{(\w+)\}/g, (match, key) => (key in values ? values[key] : match)).replace(/\s+/g, " ").trim();
}

// vCard so agents can save the lead with a prefilled name in one tap.
function leadVcard(lead, { campaignName = "", label = "CMCG" } = {}) {
  const escape = (value) => String(value || "").replace(/([,;\\])/g, "\\$1").replace(/\n/g, "\\n");
  const name = clean(lead.name) || lead.phone;
  const display = `${name} · ${label}${campaignName ? ` ${campaignName}` : ""}`;
  return [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `FN:${escape(display)}`,
    `N:${escape(name)};;;;`,
    lead.phone ? `TEL;TYPE=CELL:+${lead.phone}` : "",
    lead.email ? `EMAIL:${escape(lead.email)}` : "",
    `ORG:${escape(label)}`,
    `NOTE:${escape(`Lead ${lead.source === "form" ? "formulaire" : "WhatsApp"} du ${String(lead.createdAt).slice(0, 10)}`)}`,
    "END:VCARD",
  ].filter(Boolean).join("\r\n");
}

// Split test: a campaign is "form" when it produced form leads or its objective is
// leads; everything else is click-to-WhatsApp. An explicit override wins.
function channelOfCampaign(state, campaign, overrides = {}) {
  if (!campaign) return "";
  if (overrides[campaign.id]) return overrides[campaign.id];
  if ((state.crmLeads || []).some((lead) => lead.source === "form" && lead.campaignId === campaign.id)) return "form";
  return /lead/i.test(campaign.objective || "") ? "form" : "whatsapp";
}

// Demo leads to show the agents' screen: for each agent, one hot new lead and
// one RDV today (or tomorrow after closing time) still waiting for its reminder.
const DEMO_PEOPLE = [
  ["سلمى بناني", "Salma Bennani"], ["ياسين العمراني", "Yassine Amrani"], ["خديجة العلوي", "Khadija Alaoui"],
  ["مهدي برادة", "Mehdi Berrada"], ["نورة الشرايبي", "Nora Chraibi"], ["حمزة التازي", "Hamza Tazi"],
  ["إيمان الفاسي", "Imane Fassi"], ["عمر الإدريسي", "Omar El Idrissi"],
];
function createDemoLeads(state, agentIds, at = new Date()) {
  const created = [];
  const local = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const nextSlot = () => {
    const slot = new Date(at.getTime() + 90 * 60000);
    const minutes = slot.getMinutes();
    if (minutes % 30) slot.setMinutes(minutes < 30 ? 30 : 60, 0, 0); else slot.setSeconds(0, 0);
    const hhmm = `${String(slot.getHours()).padStart(2, "0")}:${String(slot.getMinutes()).padStart(2, "0")}`;
    if (hhmm >= OPENING.open && hhmm <= OPENING.lastSlot && local(slot) === local(at)) return `${local(slot)}T${hhmm}`;
    const tomorrow = new Date(at.getTime() + 86400000);
    return `${local(tomorrow)}T15:00`;
  };
  agentIds.forEach((agentId, index) => {
    [0, 1].forEach((n) => {
      const [arabic, latin] = DEMO_PEOPLE[(index * 2 + n) % DEMO_PEOPLE.length];
      const lead = {
        id: newId("lea"), demo: true, source: n === 0 ? "form" : "whatsapp",
        externalId: "", createdAt: new Date(at.getTime() - (n === 0 ? 4 : 26 * 60) * 60000).toISOString(),
        name: `🧪 ${latin}`, phone: `21260000${String(index * 2 + n).padStart(4, "0")}`, phoneRaw: "", email: "", city: "طنجة",
        meta: { adName: "إعلان تجريبي", formName: "CMCG First Form" },
        answers: n === 0 ? { "التكوين حضوري فقط فمدينة طنجة. واش تقدر تحضر للمركز بانتظام؟": "نعم", "2️⃣ شنو هو المستوى الدراسي ديالك؟": "باك" } : {},
        creativeId: "", adSetId: "", campaignId: "",
        status: "new", statusAt: now(), agentId, assignedAt: now(),
        appointmentAt: "", bookedAt: "", remindedAt: "", callAttempts: 0,
        notes: n === 1 ? `رسالة تجريبية (${arabic}): موعد لتجربة رسالة التذكير.` : `رسالة تجريبية (${arabic}): رسالة ساخنة لتجربة الاتصال.`,
        history: [], importedAt: now(), updatedAt: now(),
      };
      pushHistory(lead, "created", { agentId, demo: true });
      state.crmLeads.push(lead);
      if (n === 1) updateLead(state, lead, { appointmentAt: nextSlot() }, "demo");
      created.push(lead);
    });
  });
  return created;
}
function removeDemoLeads(state) {
  const demoIds = new Set((state.crmLeads || []).filter((lead) => lead.demo).map((lead) => lead.id));
  state.crmLeads = (state.crmLeads || []).filter((lead) => !demoIds.has(lead.id));
  state.outcomes = state.outcomes.filter((outcome) => !demoIds.has(outcome.leadId));
  return demoIds.size;
}

// Move leads between agents. from: agent ids ("" = unassigned); statuses: which
// leads move (RDVs are left out unless asked); to: one or more agents, filled in
// turn so the leads are spread evenly. A lead never moves to the agent it is on.
// dryRun returns the plan without changing anything.
function transferLeads(state, { from = [], statuses = ["new"], to = [], by = "", dryRun = false } = {}) {
  const fromSet = new Set(from);
  const statusSet = new Set(statuses.filter((status) => LEAD_STATUSES.includes(status)));
  const targets = to.filter((agentId) => state.agents.some((agent) => agent.id === agentId));
  if (!statusSet.size) throw new Error("اختاري حالة واحدة على الأقل");
  if (!targets.length) throw new Error("اختاري إلى من ستُحوَّل الرسائل");
  const leads = (state.crmLeads || [])
    .filter((lead) => fromSet.has(lead.agentId || "") && statusSet.has(lead.status))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const name = (agentId) => state.agents.find((agent) => agent.id === agentId)?.name || "";
  const plan = {};
  let turn = 0;
  const moves = [];
  leads.forEach((lead) => {
    const options = targets.filter((agentId) => agentId !== lead.agentId);
    if (!options.length) return;
    const agentId = options[turn % options.length];
    turn += 1;
    plan[agentId] = (plan[agentId] || 0) + 1;
    moves.push([lead, agentId]);
  });
  if (!dryRun) {
    moves.forEach(([lead, agentId]) => {
      pushHistory(lead, "reassigned", { from: name(lead.agentId), to: name(agentId), transfer: true }, by);
      lead.agentId = agentId;
      lead.assignedAt = now();
      lead.updatedAt = now();
      syncLeadOutcomes(state, lead);
    });
  }
  return { moved: moves.length, plan };
}

// Per-agent activity for today and this month (no personal data): calls and
// messages logged, RDVs booked, registrations, leads received and still new.
function leadStats(state, at = new Date()) {
  const day = at.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const leads = state.crmLeads || [];
  const hidden = state.settings?.leadDistribution?.agents || {};
  return (state.agents || []).filter((agent) => agent.active !== false && !hidden[agent.id]?.hidden).map((agent) => {
    const mine = leads.filter((lead) => lead.agentId === agent.id);
    const actionsToday = mine.reduce((sum, lead) => sum + (lead.history || []).filter((item) => String(item.at).slice(0, 10) === day && (item.contact || item.status)).length, 0);
    return {
      agentId: agent.id,
      name: agent.name,
      code: agent.code || "",
      actionsToday,
      leadsToday: mine.filter((lead) => String(lead.assignedAt || lead.createdAt).slice(0, 10) === day).length,
      rdvsToday: mine.filter((lead) => leadHadRdv(lead) && String(lead.bookedAt).slice(0, 10) === day).length,
      rdvsMonth: mine.filter((lead) => leadHadRdv(lead) && String(lead.bookedAt).slice(0, 7) === month).length,
      registeredMonth: mine.filter((lead) => lead.status === "registered" && String(lead.registeredAt).slice(0, 7) === month).length,
      waiting: mine.filter((lead) => lead.status === "new").length,
    };
  });
}

module.exports = {
  formCampaignFor, applyManualSource, nextAutoAssignTime, createDemoLeads, removeDemoLeads, reattributeLeads, resyncLeadOutcomes, leadHadRdv, upsertWhatsappLead, recordWhatsappEcho, transferLeads, leadStats, appointmentError, OPENING,
  LEAD_STATUSES, CLOSED_STATUSES, DISTRIBUTION_MODES, DEFAULT_TEMPLATES,
  normalizePhone, normalizeLeadRow, contactPreferences, parseCallWindow, parseContactMethod, callDueAt, contactWindows, contactSchedule, fillContactWindows, leadWindows, lastTouchMs, windowAlert, moroccoClock, moroccoWhen, WINDOW_CLOSING_MS, moroccoParts, isTestRow, attributeLead, pickAgent, distributionPool, slotOwner, slotPoolIds, recordPoolChange, poolIdsAt, rememberShown, shownAgentFor, clearShown, ingestLeadRows, tagIntake, updateLead, createManualLead,
  syncLeadOutcomes, normalizeDistribution, defaultDistribution, fillTemplate, leadVcard, channelOfCampaign,
};
