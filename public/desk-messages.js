// Sales Desk WhatsApp messages: the templates, which one fits a prospect right
// now, and the text with the prospect's details filled in. Shared by the browser
// (Desk UI in the CRM and in the laptop app) and Node (desk.js, tests).
// The text only pre-fills WhatsApp: the agent reads it and presses Send herself.
// Nothing is ever sent automatically.
(function exposeDeskMessages(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.DeskMessages = api;
}(typeof globalThis !== "undefined" ? globalThis : this, function createDeskMessages() {
  const SITUATIONS = {
    new: "Nouveau prospect (premier message)",
    no_answer: "Après un appel sans réponse",
    rdv: "RDV fixé (confirmation)",
    rdv_soon: "RDV aujourd'hui ou demain (rappel)",
    no_show: "RDV manqué",
    follow_up: "Relance (en discussion, visité)",
    "": "Jamais suggéré (menu seulement)",
  };
  const VARIABLES = ["prenom", "nom", "agent", "formation", "rdv", "date", "heure", "centre", "adresse", "maps", "video"];
  // A line whose link or date is missing is left out instead of being sent half empty.
  const LINE_VARIABLES = new Set(["rdv", "date", "heure", "adresse", "maps", "video"]);
  const DEFAULT_MESSAGES = [
    { id: "bienvenue", label: "Premier message", when: "new", text: "Bonjour {prenom}, merci pour votre message !\nJe suis {agent}, du {centre}.\nQuelle formation vous intéresse, et quel est votre niveau d'études ? Je peux aussi vous appeler : à quelle heure êtes-vous disponible ?" },
    { id: "appel_manque", label: "Appel sans réponse", when: "no_answer", text: "Bonjour {prenom}, c'est {agent} du {centre}.\nJe viens d'essayer de vous appeler au sujet de la formation {formation}.\nÀ quelle heure puis-je vous rappeler ?" },
    { id: "confirmation_rdv", label: "Confirmation du RDV", when: "rdv", files: ["localisation"], text: "Bonjour {prenom}, votre rendez-vous au {centre} est bien noté : {rdv}.\nAdresse : {adresse}\nItinéraire : {maps}\nVidéo pour trouver le centre : {video}\nÀ bientôt ! {agent}" },
    { id: "rappel_rdv", label: "Rappel du RDV", when: "rdv_soon", files: ["localisation"], text: "Bonjour {prenom}, petit rappel : nous vous attendons {rdv} au {centre}.\nMerci d'arriver 10 minutes avant {heure}.\nItinéraire : {maps}\nPouvez-vous me confirmer votre présence ?" },
    { id: "rdv_manque", label: "RDV manqué", when: "no_show", text: "Bonjour {prenom}, nous vous attendions au {centre}.\nPas de souci : quel jour pouvez-vous passer ? Je vous réserve un nouveau créneau." },
    { id: "relance", label: "Relance", when: "follow_up", text: "Bonjour {prenom}, c'est {agent} du {centre}.\nAvez-vous pu réfléchir à la formation {formation} ? Je reste disponible pour toutes vos questions." },
    { id: "localisation", label: "Localisation du centre", when: "", files: ["localisation"], text: "Voici l'adresse du {centre} : {adresse}\nItinéraire Google Maps : {maps}\nVidéo pour trouver le centre : {video}" },
  ];
  const MAX_MESSAGES = 15;
  const MAX_TEXT = 1000;
  const MAX_FILES = 5;

  const cleanLine = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  const httpUrl = (value) => {
    const text = String(value ?? "").trim();
    if (!text || text.length > 500) return "";
    try { const url = new URL(text); return url.protocol === "https:" || url.protocol === "http:" ? url.href : ""; } catch { return ""; }
  };
  const fold = (text) => String(text ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  // Attached files: names, or starts of names, of files in the centre media folder
  // of each laptop ("localisation" = every file whose name starts with it).
  function normalizeFiles(input) {
    const list = Array.isArray(input) ? input : String(input ?? "").split(",");
    const out = [];
    list.forEach((item) => {
      const name = cleanLine(item, 60).replace(/[\\/:*?"<>|]/g, "").trim();
      if (name && out.length < MAX_FILES && !out.some((other) => fold(other) === fold(name))) out.push(name);
    });
    return out;
  }
  // The laptop's files (name, ...) that a message attaches, in the order given;
  // files that match one entry are taken in name order.
  function matchFiles(patterns, files) {
    const base = (name) => fold(name).replace(/\.[a-z0-9]{1,5}$/, "");
    const out = [];
    normalizeFiles(patterns).forEach((pattern) => {
      const key = base(pattern);
      (files || []).filter((file) => base(file.name).startsWith(key)).sort((a, b) => fold(a.name).localeCompare(fold(b.name)))
        .forEach((file) => { if (!out.includes(file)) out.push(file); });
    });
    return out;
  }
  const slug = (text) => String(text).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "message";

  function normalizeCenter(input = {}) {
    const src = input && typeof input === "object" ? input : {};
    return { name: cleanLine(src.name, 60) || "CMCG", address: cleanLine(src.address, 200), mapsUrl: httpUrl(src.mapsUrl), videoUrl: httpUrl(src.videoUrl) };
  }
  // undefined = never configured: the defaults. An empty list stays empty (the admin's choice).
  function normalizeMessages(input) {
    if (!Array.isArray(input)) return DEFAULT_MESSAGES.map((item) => ({ ...item }));
    const seen = new Set();
    const out = [];
    input.forEach((item) => {
      if (!item || typeof item !== "object" || out.length >= MAX_MESSAGES) return;
      const label = cleanLine(item.label, 60);
      const text = String(item.text ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").slice(0, MAX_TEXT).trim();
      if (!label || !text) return;
      let id = /^[a-z0-9_-]{1,40}$/.test(String(item.id || "")) ? item.id : slug(label);
      while (seen.has(id)) id = `${id.slice(0, 36)}_${seen.size}`;
      seen.add(id);
      const files = normalizeFiles(item.files);
      out.push({ id, label, when: Object.prototype.hasOwnProperty.call(SITUATIONS, item.when) ? item.when : "", text, ...(files.length ? { files } : {}) });
    });
    return out;
  }

  // The RDV, always with the weekday, the date and the exact time:
  // rdv "demain, vendredi 12 décembre à 15h00", date "vendredi 12 décembre", heure "15h00".
  const DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
  const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
  const nextDay = (day) => { const [y, m, d] = day.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10); };
  function rdvParts(local, today) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(local || ""))) return { rdv: "", date: "", heure: "" };
    const day = local.slice(0, 10);
    const heure = `${local.slice(11, 13)}h${local.slice(14, 16)}`;
    const when = new Date(`${day}T12:00:00Z`);
    const date = `${DAYS[when.getUTCDay()]} ${when.getUTCDate()} ${MONTHS[when.getUTCMonth()]}`;
    const prefix = day === today ? "aujourd'hui, " : today && day === nextDay(today) ? "demain, " : "";
    return { rdv: `${prefix}${date} à ${heure}`, date, heure };
  }
  const rdvLabel = (local, today) => rdvParts(local, today).rdv;

  function varsFor(lead, { agent = "", center = {}, today = "" } = {}) {
    const place = normalizeCenter(center);
    const name = String(lead?.name || "").trim().replace(/\s+/g, " ");
    return {
      prenom: name.split(" ")[0] || "",
      nom: name,
      agent: String(agent || "").trim(),
      formation: String(lead?.formation || "").trim(),
      ...rdvParts(lead?.nextRdv?.local, today),
      centre: place.name, adresse: place.address, maps: place.mapsUrl, video: place.videoUrl,
    };
  }
  // {position}: not a word but a thing to send, the current position of the phone on
  // the USB cable (laptop app). It never appears in the text.
  const POSITION = /\{position\}/;
  const hasPosition = (text) => POSITION.test(String(text || ""));
  // {video_localisation}: a thing to send too, the video file linked on the agent's laptop
  // (⚙ > Location video). It leaves from the laptop, never from the phone's gallery.
  // ({video} is something else: the link written in the text.)
  const VIDEO_FILE = /\{video_localisation\}/;
  const hasVideo = (text) => VIDEO_FILE.test(String(text || ""));
  const ATTACHED = /[ \t]*\{(?:position|video_localisation)\}[ \t]*/g;
  function render(text, vars = {}) {
    const lines = [];
    String(text || "").split("\n").forEach((raw) => {
      const line = raw.replace(ATTACHED, " ");
      if ((hasPosition(raw) || hasVideo(raw)) && !line.trim()) return;
      let missing = false;
      const filled = line.replace(/\{(\w+)\}/g, (all, key) => {
        if (!VARIABLES.includes(key)) return all;
        const value = String(vars[key] ?? "").trim();
        if (!value && LINE_VARIABLES.has(key)) missing = true;
        return value;
      });
      if (missing) return;
      lines.push(filled.replace(/[ \t]{2,}/g, " ").replace(/ +([,.])/g, "$1").replace(/ +$/g, "").replace(/^ +/g, ""));
    });
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  // Which message fits now (a key of SITUATIONS, or "" for none). lead is the
  // Desk lead view: status, flags, nextRdv {local, createdAt}, lastCallAt,
  // lastMessage {id, when, at}, doNotContact. A message already opened for the
  // same moment is not suggested again.
  const CLOSED = new Set(["registered", "not_interested", "other_city", "not_qualified", "wrong_number"]);
  function situation(lead, { today = "", nowMs = Date.now() } = {}) {
    if (!lead || lead.doNotContact || CLOSED.has(lead.status)) return "";
    const last = lead.lastMessage && lead.lastMessage.at ? lead.lastMessage : null;
    const sentSince = (when, iso) => Boolean(last && last.when === when && (!iso || last.at > iso));
    const sentWithin = (when, hours) => Boolean(last && (!when || last.when === when) && nowMs - Date.parse(last.at) < hours * 3600000);
    const flags = lead.flags || [];
    if (lead.nextRdv?.local) {
      if (!sentSince("rdv", lead.nextRdv.createdAt) && !sentSince("rdv_soon", lead.nextRdv.createdAt)) return "rdv";
      const day = lead.nextRdv.local.slice(0, 10);
      const soon = today && (day === today || day === nextDay(today));
      // The confirmation already gives the date: the reminder waits 16 h after any RDV message.
      return soon && !sentWithin("rdv", 16) && !sentWithin("rdv_soon", 16) ? "rdv_soon" : "";
    }
    if (flags.includes("rdv_manques")) return sentWithin("no_show", 20) ? "" : "no_show";
    if (lead.status === "new") return last ? "" : "new";
    if (lead.status === "no_answer" && lead.outcome?.code === "wa_intro") return ""; // intro sent: the answer is awaited, no call was missed
    if (lead.status === "no_answer") return sentSince("no_answer", lead.lastCallAt) ? "" : "no_answer";
    if (["contacted", "callback", "visited"].includes(lead.status)) return sentWithin("", 48) ? "" : "follow_up";
    return "";
  }
  function suggest(lead, messages, options) {
    const key = situation(lead, options);
    return key ? (messages || []).find((item) => item.when === key) || null : null;
  }

  return { SITUATIONS, VARIABLES, DEFAULT_MESSAGES, MAX_FILES, normalizeCenter, normalizeMessages, normalizeFiles, matchFiles, rdvParts, rdvLabel, varsFor, render, hasPosition, hasVideo, situation, suggest };
}));
