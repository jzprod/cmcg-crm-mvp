// CMCG Sales Desk (French UI). The agents' replacement for the A4 lead sheet:
// Tableau des prospects (paper columns), Aujourd'hui (agenda + PROSPECT SUIVANT),
// Calendrier RDV, Mes résultats, and for supervisors Équipe / Marketing / Réglages.
// Talks only to /api/desk/*: ownership, roles, feature flag and concurrent-edit
// protection are enforced by the server. Uses app.js globals (escapeHtml, toast,
// showPanel, currentUser, state) and leads-ui.js enablePush when present.
(() => {
  const D = {
    data: null, loading: false, again: false, error: "", loadedAt: 0,
    view: "", filter: "tous", search: "", agent: "", limit: 100,
    drawer: null, drawerId: "", pop: null, saving: {}, undo: [],
    cal: { mode: "day", day: "" }, team: null, teamRange: "month", mkt: null, mktRange: { from: "", to: "" },
    notifOpen: false, skip: new Set(), selected: new Set(), dupe: null, dupeFor: "", pendingRender: false,
    columns: (() => { try { return JSON.parse(localStorage.getItem("cmcg-desk-cols") || "{}"); } catch { return {}; } })(),
    importText: "", importReport: null, settingsDraft: null,
  };
  const root = () => document.getElementById("deskRoot");
  const panelActive = () => document.getElementById("desk")?.classList.contains("active");
  const esc = (value) => escapeHtml(String(value ?? ""));
  // What a person wrote (a message, a note, a name): never translated, read in its own direction.
  const asWritten = (text) => `<bdi data-ar-keep>${esc(text)}</bdi>`;
  const sup = () => Boolean(D.data?.me?.supervisor);
  const byId = () => D.byId || new Map();

  const STATUS_LABEL = { new: "Nouveau", no_answer: "Sans réponse", callback: "À rappeler", contacted: "En discussion", booked: "RDV", visited: "Venu, pas inscrit", registered: "Inscrit", not_interested: "Pas intéressé", other_city: "Autre ville", not_qualified: "Non qualifié", wrong_number: "Numéro incorrect" };
  const TONE = { new: "neutral", no_answer: "warn", callback: "warn", contacted: "info", booked: "blue", visited: "teal", registered: "good", not_interested: "muted", other_city: "muted", not_qualified: "muted", wrong_number: "bad" };
  const PICKS = [
    ["rdv", "RDV", "blue", "r", "Fixer la date et l'heure"],
    ["bv", "BV", "warn", "b", "Boîte vocale"],
    ["no_answer", "Sans réponse", "warn", "s", "Ça sonne, personne"],
    ["callback", "À rappeler", "warn", "a", "Programmer un rappel"],
    ["interested", "Intéressé", "info", "i", "A répondu, en discussion"],
    // Qualified, no date yet: a follow-up (Relance) is set two days later.
    ["location_wait", "Localisation", "teal", "l", "Envoyée : il dira quand il vient"],
    ["thinking", "Va réfléchir", "teal", "f", "Relance dans 2 jours"],
    ["wa_intro", "Intro WhatsApp", "wa", "w", "Envoyée : j'attends sa réponse"],
  ];
  // One of these and the prospect does not qualify: it leaves the work list (focus mode).
  const OUT_PICKS = [
    ["not_interested", "Pas intéressé", "rose", "p", "Raison facultative"],
    ["other_city", "Autre ville", "slate", "v", "Pas à Tanger : hors zone"],
    ["ad_mistake", "Clic par erreur", "plum", "e", "« Bel ghalat » sur la pub"],
    ["low_level", "Pas le niveau", "sand", "n", "Niveau d'études trop bas"],
  ];
  const ALL_PICKS = [...PICKS, ...OUT_PICKS];
  // "Venu au centre" and "Inscrit" are not results of a call: they are the last steps,
  // set from the prospect's window (part "Au centre").
  const MORE = [["busy", "Occupé"], ["wrong_number", "Numéro incorrect"], ["not_qualified", "Autre raison (non qualifié)"], ["note", "Ajouter une note"]];
  const DIRECT = new Set(["bv", "no_answer", "busy", "interested", "wa_intro", "location_wait", "thinking"]);
  const EVENT_LABEL = {
    created: "Prospect ajouté", assigned: "Attribué", reassigned: "Réattribué", attempt: "Appel", tap: "Lien ouvert", note: "Note",
    callback_scheduled: "Rappel programmé", callback_completed: "Rappel effectué", rdv_booked: "RDV fixé", rdv_rescheduled: "RDV reporté",
    rdv_confirmed: "RDV confirmé", rdv_to_confirm: "RDV à confirmer", rdv_cancelled: "RDV annulé", rdv_no_show: "Non présenté", rdv_attended: "Visite effectuée", recontact: "A réécrit sur WhatsApp",
    reopened: "Prospect rouvert", registration_requested: "Inscription signalée", registration_verified: "Inscription vérifiée", registration_rejected: "Inscription refusée",
    qualification: "Qualification", edited: "Modifié", interest_added: "Nouvelle formation d'intérêt", do_not_contact: "Ne plus contacter",
    task_done: "Tâche terminée", task_cancelled: "Tâche annulée", task_rescheduled: "Tâche reprogrammée", updated: "Statut", reminded: "Rappel",
  };
  const FIELD_LABEL = { phone: "Téléphone", phone2: "2ᵉ téléphone", phoneUse: "Numéros", name: "Nom", level: "Niveau", formation: "Formation", formationId: "Formation", city: "Ville", channel: "Canal", notes: "Remarque" };
  const AGENT_COLORS = ["#0f766e", "#1d4ed8", "#9333ea", "#b45309", "#be123c", "#0369a1", "#4d7c0f", "#7c2d12"];
  const agentColor = (id) => AGENT_COLORS[[...String(id || "")].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % AGENT_COLORS.length];

  // ---------------------------------------------------------------- time (Africa/Casablanca)
  const PARTS = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  function casaLocal(value) {
    const ms = typeof value === "number" ? value : Date.parse(value || "");
    if (!Number.isFinite(ms)) return "";
    const p = Object.fromEntries(PARTS.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  }
  const today = () => casaLocal(Date.now()).slice(0, 10);
  function addDays(day, count) { const [y, m, d] = day.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + count)).toISOString().slice(0, 10); }
  const DAY_FMT = new Intl.DateTimeFormat("fr-FR", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const LONG_FMT = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  function dayLabel(day, long = false) {
    if (!day) return "";
    const t = today();
    if (day === t) return "aujourd'hui";
    if (day === addDays(t, 1)) return "demain";
    if (day === addDays(t, -1)) return "hier";
    const [y, m, d] = day.split("-").map(Number);
    return (long ? LONG_FMT : DAY_FMT).format(new Date(Date.UTC(y, m - 1, d)));
  }
  function whenLabel(iso, { local = false } = {}) {
    const text = local ? iso : casaLocal(iso);
    if (!text) return "";
    return `${dayLabel(text.slice(0, 10))} ${text.slice(11, 16)}`;
  }
  function ago(iso) {
    const minutes = Math.round((Date.now() - Date.parse(iso || 0)) / 60000);
    if (!Number.isFinite(minutes)) return "";
    if (minutes < 1) return "à l'instant";
    if (minutes < 60) return `il y a ${minutes} min`;
    if (minutes < 48 * 60) return `il y a ${Math.round(minutes / 60)} h`;
    return `il y a ${Math.round(minutes / 1440)} j`;
  }
  function slotsOf(hours) {
    const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
    const out = [];
    for (let m = toMin(hours.open); m <= toMin(hours.lastSlot); m += hours.slotMinutes) out.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
    return out;
  }
  const pct = (value) => (value === null || value === undefined ? "—" : `${Math.round(value * 100)} %`);
  const mad = (value) => (value === null || value === undefined ? "indisponible" : `${Math.round(value).toLocaleString("fr-FR")} DH`);

  // ---------------------------------------------------------------- API
  async function deskApi(path, { method = "GET", body } = {}) {
    const response = await fetch(`/api/desk${path}`, {
      method, credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-CMCG-Desk": "1" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (response.headers.get("content-type") || "").includes("json") ? await response.json() : { error: await response.text() };
    if (!response.ok) {
      const error = new Error(data.error || "Erreur du serveur");
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }
  function editing() {
    const el = document.activeElement;
    return Boolean(el && root()?.contains(el) && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) || Boolean(D.pop);
  }
  async function load({ quiet = false } = {}) {
    if (D.loading) { D.again = true; return; }
    D.loading = true;
    try {
      D.data = await deskApi("/data");
      D.error = "";
      D.loadedAt = Date.now();
      index();
    } catch (error) {
      D.error = error.message;
    } finally {
      D.loading = false;
    }
    if (D.again) { D.again = false; return load({ quiet }); }
    if (!quiet) { render(); return; }
    if (editing() && !saidNews()) { D.pendingRender = true; return; }
    if (aiming()) { D.pendingRender = true; renderSoon(); return; }
    renderQuiet();
  }
  // Nothing is typed in the window where a status is chosen: her message shows there as soon as it arrives.
  function saidNews() {
    if (D.pop?.step !== "pick" || D.pop.busy || D.pop.sending || ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return false;
    const said = byId().get(D.pop.leadId)?.inbox;
    return Boolean(said) && said.at !== D.pop.inboxAt;
  }
  // The list follows the messages: it moves by itself, but not while the mouse is going to one of
  // its lines. And when it has just moved under a mouse that was still, the next click is not taken
  // for a click on the line that has come there (someone else would be called).
  const AIM_MS = 1500;
  const HELD_MS = 700;
  const mouse = { x: -1, y: -1, at: 0 };
  let slidAt = 0;
  let calmTimer = null;
  document.addEventListener("pointermove", (event) => {
    if (event.pointerType && event.pointerType !== "mouse") return;
    mouse.x = event.clientX; mouse.y = event.clientY;
    if (event.target?.closest?.(".dk-sheet")) mouse.at = Date.now();
  }, { passive: true });
  document.addEventListener("click", (event) => {
    if (!event.detail || Date.now() - slidAt > HELD_MS || !event.target?.closest?.(".dk-sheet tr[data-row]")) return;
    event.preventDefault(); event.stopImmediatePropagation();
    toast("La liste vient de bouger : cliquez à nouveau.");
  }, true);
  const aiming = () => Date.now() - mouse.at < AIM_MS && !document.hidden && Boolean(root()?.querySelector(".dk-sheet"));
  const rowUnder = () => document.elementFromPoint(mouse.x, mouse.y)?.closest?.("tr[data-row]")?.dataset.row || "";
  function renderSoon() {
    clearTimeout(calmTimer);
    calmTimer = setTimeout(() => { if (!D.pendingRender || editing()) return; if (aiming()) renderSoon(); else renderQuiet(); }, HELD_MS);
  }
  // Further down the list, the lines she is reading keep their place on the screen.
  function renderQuiet() {
    const sheet = root()?.querySelector(".dk-sheet");
    const under = sheet ? rowUnder() : "";
    const top = sheet ? sheet.getBoundingClientRect().top : 0;
    const seen = sheet && sheet.scrollTop > 8 ? [...sheet.querySelectorAll("tr[data-row]")].map((row) => ({ id: row.dataset.row, y: row.getBoundingClientRect().top })).filter((row) => row.y >= top).slice(0, 9) : [];
    render();
    const now = root()?.querySelector(".dk-sheet");
    const slid = now ? seen.map((was) => { const row = now.querySelector(`tr[data-row="${CSS.escape(was.id)}"]`); return row ? row.getBoundingClientRect().top - was.y : null; }).filter((y) => y !== null).sort((a, b) => a - b) : [];
    if (slid.length) now.scrollTop += slid[Math.floor(slid.length / 2)]; // most of them: one that went to the top does not take the list with it
    if (under && rowUnder() !== under) slidAt = Date.now();
  }
  function index() {
    const data = D.data;
    D.byId = new Map(data.leads.map((lead) => [lead.id, lead]));
    D.tasksBy = new Map();
    data.tasks.filter((task) => task.status === "open").forEach((task) => { if (!D.tasksBy.has(task.leadId)) D.tasksBy.set(task.leadId, []); D.tasksBy.get(task.leadId).push(task); });
    D.apptBy = new Map();
    [...data.appointments].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).forEach((appt) => { if (!D.apptBy.has(appt.leadId)) D.apptBy.set(appt.leadId, []); D.apptBy.get(appt.leadId).push(appt); });
    if (!D.view) {
      let saved = "";
      try { saved = localStorage.getItem("cmcg-desk-view") || ""; } catch {}
      D.view = saved && allowedViews().includes(saved) ? saved : "table";
    }
    if (!allowedViews().includes(D.view)) D.view = "table";
  }
  function dropLead(id) {
    if (!D.data) return;
    D.data.leads = D.data.leads.filter((lead) => lead.id !== id);
    D.byId.delete(id);
    if (D.drawerId === id) { D.drawerId = ""; D.drawer = null; }
    if (D.pop?.leadId === id) D.pop = null;
  }
  function applyLead(view) {
    if (!view || !D.data) return;
    const list = D.data.leads;
    const at = list.findIndex((lead) => lead.id === view.id);
    if (at >= 0) list[at] = view; else list.unshift(view);
    D.byId.set(view.id, view);
  }
  const activeAppt = (leadId) => (D.apptBy.get(leadId) || []).filter((appt) => ["fixe", "a_confirmer", "confirme"].includes(appt.status)).pop() || null;
  const openTasks = (leadId) => (D.tasksBy.get(leadId) || []).slice().sort((a, b) => (a.dueAt || "9999").localeCompare(b.dueAt || "9999"));
  const agentName = (id) => D.data?.agents.find((agent) => agent.id === id)?.name || (id ? "Agent" : "Non attribué");
  // Her number for a normal call and her number for WhatsApp: the one the agent assigned to
  // it, else the first there is. None: she wrote on WhatsApp without showing a number.
  const callNo = (lead) => lead.callPhone || lead.phone || lead.phone2 || "";
  const waNo = (lead) => lead.waPhone || lead.phone || lead.phone2 || "";
  const noNumber = (lead) => !lead.phone && !lead.phone2;
  // Where a number is shown: her number, else the name WhatsApp gives her.
  const phoneText = (lead) => lead.phoneDisplay || (lead.waName ? `@ ${lead.waName}` : "");
  const NO_NUMBER = "Pas encore de numéro : demandez-le-lui dans WhatsApp, puis saisissez-le dans la colonne Téléphone.";
  const telHref = (lead) => (callNo(lead) ? `tel:+${callNo(lead)}` : "#");
  // Where WhatsApp opens. "app" (laptop app): whatsapp://, straight into the WhatsApp
  // Desktop app, the chat opens in its one window. Otherwise (CRM in a browser,
  // phone): wa.me, which hands over to the WhatsApp app installed on the device.
  // WhatsApp Web is not used: it cannot reuse its tab (one new tab per click).
  // text only pre-fills the message box: the agent reads it and presses Send herself.
  const waMode = () => (window.DESK_WA_MODE === "app" ? "app" : "link");
  const waHref = (lead, text = "") => {
    const message = text ? encodeURIComponent(text) : "";
    if (!waNo(lead)) return "#";
    if (waMode() === "app") return `whatsapp://send?phone=${waNo(lead)}${message ? `&text=${message}` : ""}`;
    return `https://wa.me/${waNo(lead)}${message ? `?text=${message}` : ""}`;
  };
  // whatsapp:// is handed to the desktop app (a new tab would stay empty).
  const waTarget = () => (waMode() === "app" ? "" : ' target="_blank" rel="noopener"');

  // ---------------------------------------------------------------- WhatsApp messages (pre-filled, sent by the agent)
  const MSG = window.DeskMessages || null;
  const msgList = () => (MSG ? D.data?.config?.messages || [] : []);
  function msgVars(lead) {
    const me = D.data.me;
    const agent = me.agentId ? agentName(me.agentId) : lead.agentId ? agentName(lead.agentId) : "";
    return MSG.varsFor(lead, { agent, center: D.data.config.center, today: today() });
  }
  const suggestedMsg = (lead) => (MSG && !lead.doNotContact ? MSG.suggest(lead, msgList(), { today: today() }) : null);
  // Address, Maps link and access video in one message (the admin's "localisation" text, else the default one).
  function locationMsg() {
    const place = D.data.config.center || {};
    if (!MSG || (!place.address && !place.mapsUrl && !place.videoUrl)) return null;
    return msgList().find((item) => item.id === "localisation") || MSG.DEFAULT_MESSAGES.find((item) => item.id === "localisation");
  }
  // The centre files a message brings along (laptop app: the "CMCG Médias" folder).
  const localFiles = () => (window.DESK_LOCAL && Array.isArray(window.DESK_LOCAL_FILES) ? window.DESK_LOCAL_FILES : []);
  const messageById = (id) => msgList().find((item) => item.id === id) || (MSG ? MSG.DEFAULT_MESSAGES.find((item) => item.id === id) : null);
  const filesOf = (message) => (MSG && message?.files?.length && window.DESK_LOCAL ? MSG.matchFiles(message.files, localFiles()) : []);
  const fileIcon = (file) => (file.kind === "video" ? "🎬" : file.kind === "image" ? "🖼️" : file.kind === "audio" ? "🎤" : "📎");
  const sizeLabel = (bytes) => (bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + " Mo" : Math.max(1, Math.round((bytes || 0) / 1024)) + " Ko");
  function fileLink(lead, file, cls = "dk-btn") {
    const inner = cls === "dk-msg-item"
      ? "<b>" + fileIcon(file) + " " + esc(file.label) + "</b><small>" + esc(file.ext.toUpperCase()) + " · " + esc(sizeLabel(file.size)) + "</small>"
      : fileIcon(file) + " " + esc(file.label);
    // Phone on the USB cable: one click, the phone sends the file (copied from this PC).
    if (byPhone()) return '<button type="button" class="' + cls + '" data-dk-file-send="' + esc(file.id) + '" data-label="' + esc(file.label) + '" data-id="' + lead.id + '" title="Un clic : le téléphone envoie ce fichier sur WhatsApp">' + inner + "</button>";
    return '<a class="' + cls + '" href="' + esc(waHref(lead)) + '"' + waTarget() + ' data-dk-file="' + esc(file.id) + '" data-label="' + esc(file.label) + '" data-id="' + lead.id + '" title="Ouvre la discussion et copie le fichier : collez avec Ctrl+V">' + inner + "</a>";
  }
  // link: always the link that opens WhatsApp on this PC with the text written (what is left
  // when the phone could not send).
  function msgLink(lead, message, { cls = "dk-btn", icon = ICON.wa, label = null, inner = "", link = false } = {}) {
    const text = MSG.render(message.text, msgVars(lead));
    const content = inner || `${icon ? (icon.startsWith("<svg") ? icon : `<span aria-hidden="true">${icon}</span> `) : ""}${esc(label ?? message.label)}`;
    if (byPhone() && !link) return `<button type="button" class="${cls}" data-dk-msg-send="${esc(message.id)}" data-id="${lead.id}" title="${esc(`Un clic : le téléphone l'envoie sur WhatsApp.\n\n${text}`)}">${content}</button>`;
    return `<a class="${cls}" href="${esc(waHref(lead, text))}"${waTarget()} data-dk-tap="whatsapp" data-template="${esc(message.id)}" data-id="${lead.id}" title="${esc(text)}">${content}</a>`;
  }
  const suggestedLink = (lead, cls) => { const message = suggestedMsg(lead); return message ? msgLink(lead, message, { cls }) : ""; };
  function messageBar(lead) {
    if (!MSG || lead.doNotContact) return "";
    const suggested = suggestedMsg(lead);
    const place = locationMsg();
    if (quickOn()) ensureQm();
    const others = inMyOrder(msgList().filter((item) => item.id !== suggested?.id && item.id !== place?.id));
    const files = localFiles();
    const attached = suggested ? filesOf(suggested) : [];
    const firstLine = (item) => MSG.render(item.text, msgVars(lead)).split("\n")[0];
    return `<section class="dk-sec dk-msgs"><h4>Envoyer sur WhatsApp</h4>
      <div class="dk-msg-row">
        ${suggested ? msgLink(lead, suggested, { cls: "dk-btn is-msg" }) : ""}
        ${place ? msgLink(lead, place, { icon: "📍", label: "Localisation" }) : ""}
        ${files.length <= 3 ? files.map((file) => fileLink(lead, file)).join("") : `<details class="dk-more-msgs"><summary>📎 Fichiers du centre (${files.length})</summary><div class="dk-msg-menu">${files.map((file) => fileLink(lead, file, "dk-msg-item")).join("")}</div></details>`}
        ${others.length ? `<details class="dk-more-msgs"><summary>${suggested ? "Autres messages" : "Messages"}</summary><div class="dk-msg-menu">${others.map((item) => msgLink(lead, item, { cls: "dk-msg-item", inner: `<b>${esc(item.label)}</b><small>${esc(firstLine(item))}</small>` })).join("")}</div></details>` : ""}
        ${waNo(lead) ? `<button type="button" class="dk-link" data-dk-copy="+${esc(waNo(lead))}">Copier le numéro</button>` : ""}
      </div>
      ${suggested ? `<p class="dk-msg-preview"><span>Suggéré :</span> ${asWritten(MSG.render(suggested.text, msgVars(lead)))}</p>` : ""}
      ${attached.length ? `<p class="dk-msg-files">+ ${attached.length} fichier(s) joint(s) : ${attached.map((file) => `${fileIcon(file)} ${esc(file.label)}`).join(", ")}</p>`
        : suggested?.files?.length && window.DESK_LOCAL ? `<p class="dk-muted">Aucun fichier « ${esc(suggested.files.join(", "))} » dans le dossier des médias de ce PC : seul le texte part.</p>` : ""}
      <p class="dk-muted">${byPhone() ? "Un clic sur un message ou un fichier : le téléphone branché en USB l'envoie sur WhatsApp. Rien à faire sur le téléphone."
        : `WhatsApp s'ouvre avec le texte déjà écrit : relisez, puis appuyez sur Entrée.${window.DESK_LOCAL ? " S'il y a des fichiers : ensuite Ctrl + V, puis Entrée." : ""}${typeof window.deskWaSend === "function" ? " Seul le message d'un RDV part tout seul, au moment de fixer le RDV." : " Rien n'est envoyé automatiquement."}`}</p>
    </section>`;
  }
  // What goes out on WhatsApp when an RDV is fixed: by default the admin's message for the
  // "RDV fixé" situation (the confirmation: date, time, address, Maps link, access video)
  // and its files from the centre's media folder. In the RDV window she may choose another
  // message (the centre's or one of hers), change its text for this RDV, or send nothing.
  const rdvMessage = () => (MSG ? msgList().find((item) => item.when === "rdv") || MSG.DEFAULT_MESSAGES.find((item) => item.id === "confirmation_rdv") || null : null);
  const RDV_MSG_KEY = "cmcg-desk-rdv-msg";
  const RDV_NONE = "none";
  // [{ key, message, own, group }] : the confirmation first, then the centre's other messages, then hers.
  function rdvChoices() {
    if (!MSG) return [];
    const main = rdvMessage();
    const list = main ? [{ key: main.id, message: main, own: false, group: "" }] : [];
    inMyOrder(msgList().filter((item) => item.text && item.id !== main?.id)).forEach((item) => list.push({ key: item.id, message: item, own: false, group: "Autres messages du centre" }));
    if (quickOn()) inMyOrder(D.qm?.items || []).forEach((item) => list.push({ key: `own:${item.id}`, message: item, own: true, group: "Mes messages" }));
    return list;
  }
  // What she typed in the RDV window (note, text of the message) survives a refresh of it.
  function keepRdvTyped() {
    if (D.pop?.step !== "rdv") return;
    const note = root()?.querySelector("[data-dk-pop-note]");
    if (note) D.pop.note = note.value;
    const typed = root()?.querySelector("[data-dk-rdv-text]");
    if (typed) D.pop.rdvText = typed.value;
  }
  // The formation of this RDV: chosen in the window, else the prospect's.
  const foldText = (text) => String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const rdvFormation = (lead) => (typeof D.pop?.formation === "string" ? D.pop.formation : lead?.formation || "");
  const rdvKeyFor = (formation) => `${RDV_MSG_KEY}:${foldText(formation)}`;
  // A message is the one of a formation when its name carries the formation's name:
  // « RDV Compta » is for Compta, « RDV Compta complète » is not.
  function namedFor(label, formation) {
    const name = ` ${foldText(label)} `;
    const wanted = foldText(formation);
    if (!wanted || !name.includes(` ${wanted} `)) return false;
    return !formationNames().some((other) => { const longer = foldText(other); return longer !== wanted && ` ${longer} `.includes(` ${wanted} `) && name.includes(` ${longer} `); });
  }
  // Which message is proposed: her choice in this window; else what she sent last time for this
  // formation (kept on this PC); else a message that carries the formation's name (hers first);
  // else her last choice, unless it is the message of another formation; else the confirmation.
  function rdvChosenKey() {
    if (D.pop && typeof D.pop.rdvMsg === "string") return D.pop.rdvMsg;
    const read = (key) => { try { return localStorage.getItem(key) || ""; } catch { return ""; } }; // (private mode: the confirmation)
    const list = rdvChoices();
    const formation = rdvFormation(D.pop ? byId().get(D.pop.leadId) : null);
    const known = (key) => key === RDV_NONE || list.some((item) => item.key === key);
    const forIt = formation ? read(rdvKeyFor(formation)) : "";
    if (forIt && known(forIt)) return forIt;
    if (formation) {
      const named = [...list.filter((item) => item.own), ...list.filter((item) => !item.own)].find((item) => namedFor(item.message.label, formation));
      if (named) return named.key;
    }
    const saved = read(RDV_MSG_KEY) || (read("cmcg-desk-rdv-send") === "0" ? RDV_NONE : "");
    if (saved === RDV_NONE) return RDV_NONE;
    const last = list.find((item) => item.key === saved);
    const ofAnother = last && formation && formationNames().some((other) => foldText(other) !== foldText(formation) && namedFor(last.message.label, other));
    return (last && !ofAnother ? last : list[0])?.key || RDV_NONE;
  }
  // { message, own, text } to send for this RDV (text: hers when she changed it), or null for nothing.
  function rdvPick() {
    const choice = rdvChoices().find((item) => item.key === rdvChosenKey());
    if (!choice) return null;
    const changed = typeof D.pop?.rdvText === "string" && D.pop.rdvText !== choice.message.text;
    return { message: changed ? { ...choice.message, text: D.pop.rdvText } : choice.message, own: choice.own, changed };
  }
  function rdvSendHtml(lead, day = "") {
    if (!MSG || lead.doNotContact) return "";
    if (quickOn()) ensureQm();
    const list = rdvChoices();
    if (!list.length) return "";
    const key = rdvChosenKey();
    const pick = rdvPick();
    const auto = typeof window.deskWaSend === "function";
    const option = (item) => `<option value="${esc(item.key)}" ${item.key === key ? "selected" : ""}>${esc(item.message.label)}</option>`;
    const groups = [...new Set(list.map((item) => item.group))];
    const options = groups.map((group) => { const items = list.filter((item) => item.group === group).map(option).join(""); return group ? `<optgroup label="${esc(group)}">${items}</optgroup>` : items; }).join("");
    let view = "";
    if (pick) {
      // As the prospect will read it, with the day and the hour chosen so far.
      const when = { ...(D.pop?.time ? { ...lead, nextRdv: { ...(lead.nextRdv || {}), local: `${day}T${D.pop.time}` } } : lead), formation: rdvFormation(lead) };
      const shown = MSG.render(pick.message.text, msgVars(when));
      const files = filesOf(pick.message);
      const video = MSG.hasVideo(pick.message.text);
      const extras = [MSG.hasPosition(pick.message.text) ? "📍 position du téléphone" : "", video ? `🎬 vidéo de localisation${videoReady() ? "" : " (pas reliée sur ce PC)"}` : "", ...files.map((file) => `${fileIcon(file)} ${file.label}`)].filter(Boolean);
      const how = !auto ? "WhatsApp s'ouvre avec ce texte" : byPhone() ? "Part par le téléphone" : "Part par WhatsApp sur ce PC";
      view = D.pop?.rdvEdit
        ? `<textarea class="dk-in" data-dk-rdv-text rows="5" maxlength="2000" aria-label="Texte du message">${esc(pick.message.text)}</textarea><small class="dk-muted">Les mots entre { } sont remplacés : {rdv} date et heure, {prenom}, {adresse}, {maps}.</small>`
        : `<p class="dk-rdv-msg-view" title="${esc(shown)}"${shown.trim() ? " data-ar-keep" : ""}>${shown.trim() ? esc(shown) : "<i>Pas de texte pour ce prospect.</i>"}</p>`;
      view += `<div class="dk-rdv-msg-foot"><small>${esc([how, ...extras].join(" · "))}</small><button type="button" class="dk-link" data-dk-rdv-edit>${D.pop?.rdvEdit ? "Voir le résultat" : "Modifier le texte"}</button></div>`;
    }
    return `<div class="dk-rdv-msg${pick ? "" : " is-none"}"><label class="dk-field"><span>${ICON.wa} Message envoyé une fois le RDV fixé</span><select data-dk-rdv-msg>${options}<option value="${RDV_NONE}" ${key === RDV_NONE ? "selected" : ""}>Ne rien envoyer</option></select></label>${view}</div>`;
  }
  // Laptop app: the message leaves by itself (through the phone on the USB cable, else
  // WhatsApp on this PC, which pastes the text and the files in the chat it has verified
  // on screen). CRM in a browser, or any doubt: one button, the agent sends.
  async function sendRdvInfo(leadId, pick = null) {
    const lead = byId().get(leadId);
    const message = pick?.message || rdvMessage();
    if (!lead || !message || lead.doNotContact) return;
    const chosen = { message, own: pick?.own === true };
    const manual = (info = "") => { D.pop = { leadId, step: "rdv_send", rect: null, info, pick: chosen }; render(); };
    if (typeof window.deskWaSend !== "function") return manual();
    const files = filesOf(message);
    const text = MSG.render(message.text, msgVars(lead));
    const position = MSG.hasPosition(message.text);
    const video = MSG.hasVideo(message.text);
    if (video && !videoReady()) return manual(`Pas envoyé : ${VIDEO_MISSING}.`);
    const written = Boolean(text.trim() || files.length || video);
    if (!written && !position) return manual(`« ${message.label} » n'a rien à envoyer à ce prospect (texte vide).`);
    try {
      if (written) {
        toast(sendingNote(message.label));
        const res = await waSend({ leadId, template: chosen.own ? "perso" : message.id, label: message.label, text, fileIds: files.map((file) => file.id), locationVideo: video });
        // Stopped half-way (text written, or files waiting in WhatsApp's preview): the
        // message says what is left to do there; sending again would make a duplicate.
        const halfWay = ["enter", "files", "send-files"].includes(res.stage) && res.message;
        if (res.sent) afterTap(leadId, res);
        if (halfWay) return toast(res.message, "error");
        if (!res.sent) return manual(res.message || "L'envoi automatique n'a pas pu se faire.");
        const parts = [res.text ? `texte${res.textSeen ? "" : " (à vérifier dans WhatsApp)"}` : "", res.files ? `${res.files} fichier(s)${res.filesSeen ? "" : " (à vérifier dans WhatsApp)"}` : ""].filter(Boolean).join(" + ");
        toast(`« ${message.label} » envoyé sur WhatsApp${byPhone() ? " par le téléphone" : ""} : ${parts}${(res.text && !res.textSeen) || (res.files && !res.filesSeen) ? "" : " ✓"}`, "good");
      }
      if (position) await sendPosition(leadId);
    } catch (error) {
      manual(error.message || "L'envoi automatique n'a pas pu se faire.");
    }
  }
  // ---------------------------------------------------------------- quick messages (laptop app)
  // The agent's own messages (kept on her PC) and the centre's. « Envoyer » and the app
  // opens the prospect's chat, checks it on screen, pastes the text and files, sends.
  const quickOn = () => Boolean(window.deskQuick && typeof window.deskWaSend === "function" && MSG);
  // The phone on the USB cable (laptop app): it calls, hangs up, sends its position, records a voice message.
  const usbOn = () => typeof window.deskUsbCall === "function" && window.deskUsbOn?.() === true;
  const quickButton = (lead, cls = "dk-act is-quick") => (quickOn() && !lead.doNotContact && !lead.fromLaptop
    ? `<button type="button" class="${cls}" data-dk-quick="${lead.id}" aria-label="Messages rapides" title="Messages rapides : un clic sur Envoyer et le message part sur WhatsApp">${ICON.send}${cls.includes("dk-mini") ? " Messages" : ""}</button>` : "");
  // Her messages are also buttons in the status window: read once, then kept after each change.
  const takeQm = (res) => { D.qm.items = res.messages || []; if (Array.isArray(res.order)) D.qm.order = res.order; };
  // A list of messages in the order she chose in « Messages rapides »; those she has not
  // placed keep their own order, after.
  function inMyOrder(list) {
    const order = D.qm?.order || [];
    if (!order.length) return list;
    const rank = new Map(order.map((id, index) => [id, index]));
    const at = (item) => (rank.has(item.id) ? rank.get(item.id) : Number.MAX_SAFE_INTEGER);
    return list.map((item, index) => ({ item, index })).sort((a, b) => (at(a.item) - at(b.item)) || a.index - b.index).map((entry) => entry.item);
  }
  function ensureQm() {
    if (!quickOn() || D.qm) return;
    D.qm = { items: [], order: [], loading: true, edit: null, error: "" };
    window.deskQuick.list().then(takeQm).catch((error) => { D.qm.error = error.message; })
      .finally(() => { D.qm.loading = false; if (D.pop && ["pick", "quick", "rdv"].includes(D.pop.step)) { keepRdvTyped(); render(); } });
  }
  async function openQuick(leadId, anchor, back = "", answer = false) {
    D.qm = { items: D.qm?.items || [], order: D.qm?.order || [], loading: true, edit: null, error: "", manage: false };
    // From the status window: same window, and a way back to the result of the call.
    if (back && D.pop?.leadId === leadId) { Object.assign(D.pop, { step: "quick", back, answer, error: "" }); render(); }
    else openPop(leadId, "quick", anchor, { answer });
    focusReply();
    try { takeQm(await window.deskQuick.list()); } catch (error) { D.qm.error = error.message; }
    D.qm.loading = false;
    if (D.pop?.step === "quick") { render(); focusReply(); }
  }
  // ---- Who wrote, and the answer
  const unreadOf = (lead) => (lead.inbox ? Math.max(1, Number(lead.inbox.count) || 1) : 0);
  const unreadBadge = (lead) => { const n = unreadOf(lead); return n ? `<b class="dk-act-n" aria-hidden="true">${n > 9 ? "9+" : n}</b>` : ""; };
  const unreadTitle = (lead) => { const n = unreadOf(lead); return n ? `${n} message${n > 1 ? "s" : ""} non lu${n > 1 ? "s" : ""}. ` : ""; };
  // Under the status, on her line of the list: what she wrote, until somebody opens it.
  const saidHtml = (lead) => (lead.inbox ? `<span class="dk-said">${ICON.wa}<b>a écrit ${esc(ago(lead.inbox.at))}</b>${lead.inbox.text ? asWritten(lead.inbox.text) : ""}</span>` : "");
  // Her conversation in WhatsApp on this PC, whatever the mode. The window she clicks in stays
  // as it is, with what is typed in it: nothing is closed and nothing is drawn again.
  const waOpen = (lead, label = "Conversation WhatsApp", cls = "dk-wa-open") => (lead.doNotContact || !waNo(lead) ? ""
    : `<a class="${cls}" href="${esc(waHref(lead))}"${waTarget()} data-dk-wa-open="${lead.id}" title="${waMode() === "app" ? "Ouvre la conversation dans WhatsApp sur ce PC. Cette fenêtre reste ouverte." : "Ouvre la conversation dans WhatsApp. Cette fenêtre reste ouverte."}">${ICON.wa}<span>${label}</span></a>`);
  function saidBar(lead) {
    if (!lead.inbox) return "";
    const answer = quickOn() && !lead.fromLaptop && !lead.doNotContact && waNo(lead)
      ? `<button type="button" class="dk-btn is-msg" data-dk-quick="${lead.id}" data-back="pick" data-answer="1">${ICON.send} Répondre</button>` : waOpen(lead, "Répondre", "dk-btn is-msg");
    return `<div class="dk-saidbar"><span class="dk-saidbar-ico">${ICON.wa}${unreadOf(lead) > 1 ? unreadBadge(lead) : ""}</span><div><b>A écrit ${esc(ago(lead.inbox.at))}</b>${lead.inbox.text ? `<p>« ${asWritten(lead.inbox.text)} »</p>` : ""}</div>${answer}${window.DESK_LOCAL && !lead.fromLaptop ? `<button type="button" class="dk-link" data-dk="said-read" data-id="${lead.id}" title="Déjà lu, ou déjà répondu dans WhatsApp">Marquer comme lu</button>` : ""}</div>`;
  }
  const replyHtml = () => {
    const leaving = D.pop?.sending === "reply";
    return `<div class="dk-reply"><textarea class="dk-in" data-dk-reply rows="2" maxlength="2000" placeholder="Écrivez votre réponse… (Entrée pour envoyer)" aria-label="Votre réponse" ${leaving ? "disabled" : ""}>${esc(D.pop?.reply || "")}</textarea><button type="button" class="dk-btn is-msg" data-dk="reply-send" ${leaving ? "disabled" : ""}>${ICON.send} ${leaving ? "Envoi…" : "Envoyer"}</button></div>`;
  };
  // Only when she came to answer: a call that runs keeps Space to hang up.
  function focusReply() {
    const box = D.pop?.step === "quick" && D.pop.answer ? root()?.querySelector("[data-dk-reply]") : null;
    if (!box || box.disabled || document.activeElement === box) return;
    box.focus(); box.setSelectionRange(box.value.length, box.value.length);
  }
  document.addEventListener("input", (event) => { if (D.pop && event.target.matches?.("[data-dk-reply]")) D.pop.reply = event.target.value; });
  async function sendReply() {
    const leadId = D.pop?.leadId;
    const lead = byId().get(leadId);
    const text = (root()?.querySelector("[data-dk-reply]")?.value || "").trim();
    if (!lead || lead.doNotContact || D.pop.sending) return;
    if (!text) { root()?.querySelector("[data-dk-reply]")?.focus(); return; }
    const here = () => D.pop?.leadId === leadId && D.pop.sending === "reply";
    Object.assign(D.pop, { reply: text, sending: "reply", error: "" });
    render();
    toast(sendingNote("Réponse"));
    let wrong = "";
    try {
      const res = await waSend({ leadId, template: "perso", label: "Réponse", text, fileIds: [] });
      if (res.sent) { afterTap(leadId, res); toast(res.textSeen === false ? "Réponse envoyée : à vérifier dans WhatsApp." : "Réponse envoyée sur WhatsApp ✓", "good"); } else wrong = res.message || "L'envoi automatique n'a pas pu se faire.";
    } catch (error) { wrong = error.message || "erreur"; }
    if (wrong) toast(`Pas envoyé : ${wrong}`, "error");
    if (!here()) return;
    D.pop.sending = "";
    if (wrong) D.pop.error = `Pas envoyé : ${wrong}`; else Object.assign(D.pop, { reply: "", answer: false, step: "pick" }); // the status is still to be said
    render(); focusReply();
  }
  // Read on the phone, or answered there: nothing is left to open. Only what is on her screen is marked.
  async function markRead(leads) {
    const items = leads.filter((lead) => lead?.inbox && !lead.fromLaptop).map((lead) => ({ id: lead.id, at: lead.inbox.at }));
    if (!items.length) return;
    await deskApi("/read", { method: "POST", body: { items } });
    await load();
  }
  // What leaves with the text: the phone's position, the files of the media folder.
  // Laptop app: a message (text, files, location video) leaves through the phone on the USB
  // cable when calls go through it (⚙ > Calls through the phone), unless messages were
  // switched back to WhatsApp on this PC there. Without the phone: WhatsApp on this PC.
  const byPhone = () => Boolean(window.deskUsbOn?.() && typeof window.deskUsbMessage === "function" && window.deskUsbMessagesOn?.() !== false);
  const waSend = (payload) => (byPhone() ? window.deskUsbMessage(payload) : window.deskWaSend(payload));
  const sendingNote = (label) => (byPhone() ? `Envoi de « ${label} » : le téléphone l'envoie sur WhatsApp… quelques secondes.` : `Envoi de « ${label} » sur WhatsApp… ne touchez ni la souris ni le clavier quelques secondes.`);
  // The video file linked on this PC (⚙ > Location video), for « Vidéo de localisation ».
  const videoReady = () => { const video = window.DESK_LOCAL && window.DESK_LOCAL_VIDEO; return Boolean(video && !video.missing && !video.tooBig); };
  const VIDEO_MISSING = "Vidéo de localisation pas reliée à un fichier de ce PC (⚙ → Location video)";
  const extrasOf = (message) => [MSG.hasPosition(message.text) ? "📍 Localisation actuelle (téléphone)" : "", MSG.hasVideo(message.text) ? `🎬 Vidéo de localisation${videoReady() ? "" : " (pas reliée sur ce PC)"}` : "", ...filesOf(message).map((file) => `${fileIcon(file)} ${file.label || file.name}`)].filter(Boolean);
  // One message, one button: a click and it leaves. What would stop it is said on the button.
  function quickTile(lead, message, own) {
    const text = MSG.render(message.text, msgVars(lead));
    const extras = extrasOf(message);
    const noVideo = MSG.hasVideo(message.text) && !videoReady();
    const empty = !text.trim() && !extras.length;
    const sending = D.pop?.sending === message.id;
    const note = noVideo ? "Vidéo de localisation pas reliée sur ce PC" : empty ? "Rien à envoyer à ce prospect" : extras.join(" · ");
    return `<button type="button" class="dk-quick-tile${noVideo || empty ? " is-off" : ""}${sending ? " is-sending" : ""}" data-dk-quick-send="${esc(message.id)}" data-own="${own ? 1 : 0}" title="${esc([text, ...extras].filter(Boolean).join("\n"))}" ${noVideo || empty || D.pop?.sending ? "disabled" : ""}>
      <span class="dk-quick-tile-ico">${ICON.send}</span><span class="dk-quick-tile-txt"><b>${esc(message.label)}</b><small${text.trim() ? " data-ar-keep" : ""}>${esc(text.replace(/\s+/g, " ").trim() || note)}</small>${text.trim() && note ? `<i>${esc(note)}</i>` : ""}</span></button>`;
  }
  function quickItem(lead, message, own, at = 0, count = 1) {
    const missing = message.files?.length && !filesOf(message).length;
    const text = MSG.render(message.text, msgVars(lead));
    const extras = extrasOf(message);
    const sortable = count > 1 && typeof window.deskQuick?.order === "function";
    const move = (way, label, off) => `<button type="button" class="dk-sort-btn" data-dk-quick-move="${way}" data-id="${esc(message.id)}" data-own="${own ? 1 : 0}" aria-label="${label} « ${esc(message.label)} »" title="${label}" ${off ? "disabled" : ""}>${ICON[way]}</button>`;
    const sort = sortable ? `<div class="dk-quick-sort">${move("up", "Monter", at === 0)}<span class="dk-sort-grip" draggable="true" data-dk-quick-grip="${esc(message.id)}" data-own="${own ? 1 : 0}" title="Glisser pour changer l'ordre" aria-hidden="true">${ICON.grip}</span>${move("down", "Descendre", at === count - 1)}</div>` : "";
    return `<li class="dk-quick-item" data-dk-quick-row="${esc(message.id)}" data-own="${own ? 1 : 0}">${sort}<div class="dk-quick-txt"><b>${esc(message.label)}</b>${text.trim() ? `<p>${esc(text)}</p>` : ""}${!text.trim() && String(message.text || "").replace(/\{(position|video_localisation)\}/g, "").trim() ? `<small class="dk-quick-miss">Texte vide pour ce prospect : une ligne dont {adresse}, {maps}, {rdv}… est vide est retirée.</small>` : ""}${extras.length ? `<small>${extras.map(esc).join(" · ")}</small>` : ""}${missing ? `<small class="dk-quick-miss">Fichier « ${esc(message.files.join(", "))} » absent de ce PC : il ne partira pas.</small>` : ""}${MSG.hasVideo(message.text) && !videoReady() ? `<small class="dk-quick-miss">${VIDEO_MISSING} : ce message ne partira pas.</small>` : ""}</div>
      <div class="dk-quick-act"><button type="button" class="dk-btn is-msg" data-dk-quick-send="${esc(message.id)}" data-own="${own ? 1 : 0}">${ICON.send} Envoyer</button>${own ? `<button type="button" class="dk-link" data-dk-quick-edit="${esc(message.id)}">Modifier</button><button type="button" class="dk-link" data-dk-quick-del="${esc(message.id)}">Supprimer</button>` : ""}</div></li>`;
  }
  // What she drops in a message: a click writes it where the cursor is, a drag where it is released.
  const COMPONENTS = [
    ["Client", [["{prenom}", "Prénom"], ["{nom}", "Nom complet"], ["{formation}", "Formation"]]],
    ["RDV", [["{rdv}", "Date et heure du RDV"], ["{date}", "Jour"], ["{heure}", "Heure"]]],
    ["Centre", [["{adresse}", "Adresse"], ["{maps}", "Lien Google Maps"], ["{video}", "Lien de la vidéo"], ["{centre}", "Nom du centre"], ["{agent}", "Mon prénom"]]],
  ];
  function quickPreview(lead, edit) {
    const text = MSG.render(edit.text, msgVars(lead));
    const extras = extrasOf(edit);
    const empty = String(edit.text || "").trim() ? "Rien à écrire pour ce prospect : une ligne dont le RDV, l'adresse ou le lien manque est retirée." : "Pas de texte.";
    return `<span>Aperçu pour ${esc(lead.name ? lead.name.split(/\s+/)[0] : phoneText(lead))}</span>${text ? `<p>${esc(text)}</p>` : `<p class="dk-muted">${empty}</p>`}${extras.length ? `<small>+ ${extras.map(esc).join(" · ")}</small>` : ""}`;
  }
  function refreshQuickForm() {
    const edit = D.qm?.edit;
    const lead = D.pop ? byId().get(D.pop.leadId) : null;
    const box = root()?.querySelector("[data-dk-quick-preview]");
    if (!edit || !lead || !box) return;
    box.innerHTML = quickPreview(lead, edit);
    for (const [token, on] of [["{position}", MSG.hasPosition(edit.text)], ["{video_localisation}", MSG.hasVideo(edit.text)]]) {
      const chip = root().querySelector(`[data-dk-comp="${token}"]`);
      chip?.classList.toggle("is-on", on);
      chip?.setAttribute("aria-pressed", String(on));
    }
  }
  function dropComponent(token) {
    const area = root()?.querySelector("[data-dk-quick-text]");
    const edit = D.qm?.edit;
    if (!area || !edit) return;
    if (token === "{position}" || token === "{video_localisation}") {
      // A thing to send, not a word: one click adds it (on its own line), another takes it away.
      const there = new RegExp(`[ \\t]*\\${token.slice(0, -1)}\\}[ \\t]*\\n?`, "g");
      area.value = area.value.includes(token) ? area.value.replace(there, "") : `${area.value.replace(/\s+$/, "")}${area.value.trim() ? "\n" : ""}${token}`;
    } else {
      const at = area.selectionStart ?? area.value.length;
      const before = area.value.slice(0, at);
      const piece = `${before && !/[\s(«]$/.test(before) ? " " : ""}${token}`;
      area.value = before + piece + area.value.slice(area.selectionEnd ?? at);
      area.focus();
      area.setSelectionRange(before.length + piece.length, before.length + piece.length);
    }
    area.value = area.value.slice(0, 2000);
    edit.text = area.value;
    refreshQuickForm();
  }
  function quickHtml(lead) {
    const q = D.qm || {};
    const backLink = D.pop?.back === "pick" ? `<button type="button" class="dk-link" data-dk-step="pick">← Retour au résultat de l'appel</button>` : "";
    if (q.edit) {
      const m = q.edit;
      const files = localFiles();
      return `<div class="dk-quick-form">${q.error ? `<p class="dk-pop-warn">${esc(q.error)}</p>` : ""}
        <label class="dk-field"><span>Nom du bouton</span><input class="dk-in" data-dk-quick-label maxlength="60" value="${esc(m.label || "")}" placeholder="Ex. Localisation + vidéo" autofocus /></label>
        <label class="dk-field"><span>Message</span><textarea class="dk-in" data-dk-quick-text rows="5" maxlength="2000" placeholder="Bonjour {prenom}, votre RDV : {rdv}">${esc(m.text || "")}</textarea></label>
        <div class="dk-comps"><p class="dk-comps-help">Cliquez (ou glissez dans le texte) pour ajouter. Chaque élément est remplacé pour le prospect ; s'il manque (pas de nom, pas de RDV), il est laissé de côté.</p>
          ${COMPONENTS.map(([group, items]) => `<div class="dk-comps-row"><b>${group}</b><div>${items.map(([token, label]) => `<button type="button" class="dk-comp" draggable="true" data-dk-comp="${token}" title="Ajoute ${token}">${esc(label)}</button>`).join("")}</div></div>`).join("")}
          <div class="dk-comps-row"><b>À joindre</b><div><button type="button" class="dk-comp is-loc${MSG.hasPosition(m.text) ? " is-on" : ""}" data-dk-comp="{position}" aria-pressed="${MSG.hasPosition(m.text)}" title="La position du téléphone branché en USB, envoyée par le trombone de WhatsApp">${ICON.pin} Localisation actuelle</button><button type="button" class="dk-comp is-loc${MSG.hasVideo(m.text) ? " is-on" : ""}" data-dk-comp="{video_localisation}" aria-pressed="${MSG.hasVideo(m.text)}" title="Le fichier vidéo relié sur ce PC (⚙ → Location video). Il reste sur ce PC : rien n'est pris dans la galerie du téléphone">${ICON.film} Vidéo de localisation</button>${videoReady() ? `<small class="dk-comps-note">Vidéo reliée : ${esc(window.DESK_LOCAL_VIDEO.name)}</small>` : `<small class="dk-comps-note is-miss">${VIDEO_MISSING}</small>`}</div></div>
        </div>
        <div class="dk-quick-preview" data-dk-quick-preview>${quickPreview(lead, m)}</div>
        ${files.length ? `<fieldset class="dk-quick-files"><legend>Médias du dossier « CMCG Médias » (5 au plus)</legend>${files.map((file) => `<label class="dk-check"><input type="checkbox" data-dk-quick-file value="${esc(file.name)}" ${(m.files || []).includes(file.name) ? "checked" : ""}/><span>${fileIcon(file)} ${esc(file.label || file.name)}</span></label>`).join("")}</fieldset>` : `<p class="dk-muted">Aucun fichier dans le dossier « CMCG Médias » de ce PC.</p>`}
        ${typeof window.deskMediaOpen === "function" ? `<p class="dk-muted"><button type="button" class="dk-link" data-dk="media-open">Ouvrir le dossier des médias</button> : déposez-y photos, vidéos et documents, ils apparaissent ici.</p>` : ""}
        <div class="dk-pop-foot"><button type="button" class="dk-link" data-dk-qm="cancel">Annuler</button><button type="button" class="dk-btn is-primary" data-dk-qm="save">Enregistrer</button></div></div>`;
    }
    const own = q.items || [];
    const center = centreShown();
    const answer = lead.doNotContact ? "" : `${lead.inbox ? saidHtml(lead).replace('class="dk-said"', 'class="dk-said is-whole"') : ""}${replyHtml()}`;
    const how = byPhone() ? "Un clic : le téléphone branché en USB envoie le message sur WhatsApp (texte, puis fichiers copiés depuis ce PC). Quelques secondes par fichier."
      : "Un clic : l'application ouvre la discussion du prospect dans WhatsApp, vérifie que c'est bien lui, colle le texte et les fichiers puis envoie. Ne touchez ni la souris ni le clavier pendant quelques secondes.";
    // To send: every message is a button, all on one screen.
    if (!q.manage) {
      return `${q.error ? `<p class="dk-pop-warn">${esc(q.error)}</p>` : ""}
        ${answer}
        <div class="dk-quick-head">${backLink || "<span></span>"}<div class="dk-quick-tools">${own.length ? `<button type="button" class="dk-btn" data-dk-qm="manage">${ICON.note} Modifier mes messages</button>` : ""}<button type="button" class="dk-btn" data-dk-qm="new">＋ Nouveau message</button></div></div>
        ${q.loading ? `<p class="dk-muted">Chargement…</p>` : own.length ? `<h5 class="dk-quick-h">Mes messages</h5><div class="dk-quick-grid">${own.map((m) => quickTile(lead, m, true)).join("")}</div>`
          : `<p class="dk-muted">Pas encore de message à vous. Créez ceux que vous envoyez souvent : localisation, horaires, prix… Chacun devient un bouton ici et dans la fenêtre du statut.</p>`}
        ${center.length ? `<h5 class="dk-quick-h">Messages du centre</h5><div class="dk-quick-grid">${center.map((m) => quickTile(lead, m, false)).join("")}</div>` : ""}
        <p class="dk-muted dk-quick-how">${how}</p>`;
    }
    // To change them: order, text, removal.
    const sortNote = (own.length > 1 || center.length > 1) && typeof window.deskQuick?.order === "function" ? `<p class="dk-muted dk-quick-sortnote">Ordre : les flèches montent ou descendent un message ; la poignée ${ICON.grip} le glisse. La fenêtre du statut suit le même ordre.</p>` : "";
    return `${q.error ? `<p class="dk-pop-warn">${esc(q.error)}</p>` : ""}
      <div class="dk-quick-head"><button type="button" class="dk-link" data-dk-qm="manage">← Retour aux messages</button><div class="dk-quick-tools"><button type="button" class="dk-btn" data-dk-qm="new">＋ Nouveau message</button></div></div>
      ${sortNote}
      ${q.loading ? `<p class="dk-muted">Chargement…</p>` : own.length ? `<h5 class="dk-quick-h">Mes messages</h5><ul class="dk-quick-list">${own.map((m, i) => quickItem(lead, m, true, i, own.length)).join("")}</ul>` : ""}
      ${center.length ? `<h5 class="dk-quick-h">Messages du centre</h5><ul class="dk-quick-list">${center.map((m, i) => quickItem(lead, m, false, i, center.length)).join("")}</ul>` : ""}`;
  }
  // Her order. An arrow moves a message one place; dragged by its handle, it takes the place
  // of the message it is released on. Kept on this PC for her (hers and the centre's).
  const centreShown = () => inMyOrder(msgList().filter((m) => m.text));
  function focusMove(id, way) {
    const find = (w) => [...(root()?.querySelectorAll(`[data-dk-quick-move="${w}"]`) || [])].find((node) => node.dataset.id === id && !node.disabled);
    (find(way) || find(way === "up" ? "down" : "up"))?.focus();
  }
  async function moveQuick(id, own, to) {
    const q = D.qm;
    if (!q || typeof window.deskQuick?.order !== "function") return;
    const list = own ? [...(q.items || [])] : centreShown();
    const from = list.findIndex((m) => m.id === id);
    const target = typeof to === "number" ? from + to : list.findIndex((m) => m.id === to);
    if (from < 0 || target < 0 || target >= list.length || target === from) return;
    list.splice(target, 0, list.splice(from, 1)[0]);
    const ids = [...(own ? list : q.items || []), ...(own ? centreShown() : list)].map((m) => m.id);
    if (own) q.items = list;
    q.order = ids;
    q.error = "";
    const body = root()?.querySelector(".dk-win-body");
    const scroll = body ? body.scrollTop : 0;
    render();
    const after = root()?.querySelector(".dk-win-body");
    if (after) after.scrollTop = scroll;
    focusMove(id, typeof to === "number" && to > 0 ? "down" : "up");
    try { takeQm(await window.deskQuick.order(ids)); }
    catch (error) {
      q.error = `Ordre non enregistré : ${error.message || "erreur"}`;
      try { takeQm(await window.deskQuick.list()); } catch { /* the error above says it */ }
      render();
    }
  }
  // The phone on the USB cable sends where it is, through WhatsApp's paperclip.
  async function sendPosition(leadId) {
    if (!usbOn() || typeof window.deskUsbLocation !== "function") { toast("Localisation non envoyée : elle part du téléphone branché en USB (⚙ > Calls through the phone).", "error"); return false; }
    toast("Localisation : le téléphone ouvre WhatsApp et l'envoie… quelques secondes.");
    try {
      const res = await window.deskUsbLocation(leadId);
      if (res.sent) { afterTap(leadId, res); toast("Localisation actuelle envoyée sur WhatsApp depuis le téléphone ✓", "good"); return true; }
      toast(res.message || "La localisation n'est pas partie.", "error");
    } catch (error) { toast(error.message || "Le téléphone n'a pas répondu.", "error"); }
    return false;
  }
  async function sendFile(leadId, fileId, label) {
    const lead = byId().get(leadId);
    if (!lead || lead.doNotContact) return;
    toast(sendingNote(label));
    try {
      const res = await waSend({ leadId, template: "file", label, text: "", fileIds: [fileId] });
      if (res.sent) afterTap(leadId, res);
      toast(res.sent && !res.message ? `« ${label} » envoyé sur WhatsApp${byPhone() ? " par le téléphone" : ""} ✓` : res.message || "Le fichier n'est pas parti.", res.sent && !res.message ? "good" : "error");
    } catch (error) { toast(`Pas envoyé : ${error.message || "erreur"}`, "error"); }
  }
  async function sendQuick(leadId, id, own) {
    const lead = byId().get(leadId);
    const message = own ? (D.qm?.items || []).find((m) => m.id === id) : messageById(id);
    if (!lead || !message || lead.doNotContact) return;
    const files = filesOf(message);
    const text = MSG.render(message.text, msgVars(lead));
    const position = MSG.hasPosition(message.text);
    const video = MSG.hasVideo(message.text);
    if (video && !videoReady()) return toast(`Pas envoyé : ${VIDEO_MISSING}.`, "error");
    const written = Boolean(text.trim() || files.length || video);
    if (!written && !position) return toast(`Rien à envoyer à ce prospect : « ${message.label} » a besoin d'un RDV, d'une adresse ou d'un lien qui manque.`, "error");
    // From the status window she comes back to it: the result of the call is still to note.
    const stay = D.pop && D.pop.leadId === leadId && (D.pop.step === "pick" || D.pop.back === "pick");
    if (stay) { D.pop.step = "pick"; D.pop.sending = id; render(); } else closePop();
    const done = () => { if (D.pop?.leadId === leadId && D.pop.sending === id) { D.pop.sending = ""; render(); } };
    try {
      if (written) {
        toast(sendingNote(message.label));
        const res = await waSend({ leadId, template: own ? "perso" : message.id, label: message.label, text, fileIds: files.map((file) => file.id), locationVideo: video });
        const halfWay = ["enter", "files", "send-files"].includes(res.stage) && res.message;
        if (res.sent) afterTap(leadId, res);
        if (halfWay) return toast(res.message, "error");
        if (!res.sent) return toast(`Pas envoyé : ${res.message || "l'envoi automatique n'a pas pu se faire."}`, "error");
        const parts = [res.text ? `texte${res.textSeen ? "" : " (à vérifier dans WhatsApp)"}` : "", res.files ? `${res.files} fichier(s)${res.filesSeen ? "" : " (à vérifier dans WhatsApp)"}` : ""].filter(Boolean).join(" + ");
        toast(`« ${message.label} » envoyé sur WhatsApp : ${parts}${(res.text && !res.textSeen) || (res.files && !res.filesSeen) ? "" : " ✓"}`, "good");
      }
      if (position) await sendPosition(leadId);
    } catch (error) {
      toast(`Pas envoyé : ${error.message || "erreur"}`, "error");
    } finally { done(); }
  }
  async function quickClick(t) {
    const q = D.qm;
    const comp = t.closest("[data-dk-comp]");
    if (comp && q?.edit) { dropComponent(comp.dataset.dkComp); return true; }
    const node = t.closest("[data-dk-qm],[data-dk-quick-send],[data-dk-quick-edit],[data-dk-quick-del],[data-dk-quick-move]");
    if (!node || !q || !D.pop) return false;
    if (node.dataset.dkQuickMove) { await moveQuick(node.dataset.id, node.dataset.own === "1", node.dataset.dkQuickMove === "up" ? -1 : 1); return true; }
    if (node.dataset.dkQuickSend) { await sendQuick(D.pop.leadId, node.dataset.dkQuickSend, node.dataset.own === "1"); return true; }
    if (node.dataset.dkQuickEdit) { const m = q.items.find((item) => item.id === node.dataset.dkQuickEdit); if (m) { q.edit = { ...m, files: [...(m.files || [])] }; q.error = ""; render(); } return true; }
    if (node.dataset.dkQuickDel) {
      const m = q.items.find((item) => item.id === node.dataset.dkQuickDel);
      if (!m || !window.confirm(`Supprimer le message « ${m.label} » ?`)) return true;
      try { takeQm(await window.deskQuick.remove(m.id)); } catch (error) { q.error = error.message; }
      render(); return true;
    }
    const act = node.dataset.dkQm;
    if (act === "manage") { q.manage = !q.manage; q.error = ""; render(); return true; }
    if (act === "new") { q.edit = { label: "", text: "", files: [] }; q.error = ""; render(); return true; }
    if (act === "cancel") { q.edit = null; q.error = ""; render(); return true; }
    if (act === "save") {
      const box = root();
      const edit = { ...q.edit, label: box.querySelector("[data-dk-quick-label]")?.value || "", text: box.querySelector("[data-dk-quick-text]")?.value || "",
        files: [...box.querySelectorAll("[data-dk-quick-file]:checked")].map((input) => input.value).slice(0, 5) };
      q.edit = edit;
      try { takeQm(await window.deskQuick.save({ id: edit.id || "", label: edit.label, text: edit.text, files: edit.files })); q.edit = null; q.error = ""; toast("Message enregistré ✓", "good"); }
      catch (error) { q.error = error.message; }
      render(); return true;
    }
    return false;
  }
  // What is typed in the form survives a refresh of the screen.
  document.addEventListener("input", (event) => { if (D.pop && event.target.matches?.("[data-dk-rdv-text]")) D.pop.rdvText = event.target.value; });
  document.addEventListener("input", (event) => {
    if (D.pop?.step !== "phones" || !event.target.matches?.("[data-dk-ph]")) return;
    keepPhonesTyped();
    const none = !D.pop.ph.two.trim();
    root()?.querySelectorAll('[data-dk-use$=":2"]').forEach((button) => { button.disabled = none; if (none) { button.classList.remove("is-active"); button.setAttribute("aria-pressed", "false"); } });
    if (none) root()?.querySelectorAll('[data-dk-use$=":1"]').forEach((button) => { button.classList.add("is-active"); button.setAttribute("aria-pressed", "true"); });
    const say = root()?.querySelector("[data-dk-phones-say]");
    if (say) say.textContent = phonesSay(D.pop.ph);
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Enter" && D.pop?.step === "phones" && event.target.matches?.("[data-dk-ph]")) { event.preventDefault(); savePhones(); } });
  document.addEventListener("input", (event) => {
    const edit = D.qm?.edit;
    if (!edit) return;
    if (event.target.matches?.("[data-dk-quick-label]")) edit.label = event.target.value;
    if (event.target.matches?.("[data-dk-quick-text]")) { edit.text = event.target.value; refreshQuickForm(); }
  });
  document.addEventListener("change", (event) => {
    const edit = D.qm?.edit;
    if (!edit || !event.target.matches?.("[data-dk-quick-file]")) return;
    edit.files = [...root().querySelectorAll("[data-dk-quick-file]:checked")].map((input) => input.value).slice(0, 5);
    refreshQuickForm();
  });
  // A component dragged from its button: the text field takes it where it is released.
  document.addEventListener("dragstart", (event) => {
    const comp = event.target.closest?.("[data-dk-comp]");
    if (!comp || !event.dataTransfer) return;
    event.dataTransfer.setData("text/plain", comp.dataset.dkComp);
    event.dataTransfer.effectAllowed = "copy";
  });
  // A message dragged by its handle: released on another message of the same list, it takes its place.
  let dragRow = null;
  const dropRow = (event) => {
    const row = dragRow && event.target.closest?.("[data-dk-quick-row]");
    return row && (row.dataset.own === "1") === dragRow.own && row.dataset.dkQuickRow !== dragRow.id ? row : null;
  };
  const dragMarks = (...names) => root()?.querySelectorAll(names.map((name) => `.dk-quick-item.${name}`).join(",")).forEach((node) => node.classList.remove(...names));
  document.addEventListener("dragstart", (event) => {
    const grip = event.target.closest?.("[data-dk-quick-grip]");
    if (!grip || !event.dataTransfer) return;
    const row = grip.closest("[data-dk-quick-row]");
    dragRow = { id: grip.dataset.dkQuickGrip, own: grip.dataset.own === "1" };
    event.dataTransfer.setData("application/x-cmcg-message", dragRow.id);
    event.dataTransfer.effectAllowed = "move";
    // Dimmed once the browser has taken its picture of the row, and only while it is still carried.
    if (row) { event.dataTransfer.setDragImage(row, 20, 20); setTimeout(() => { if (dragRow) row.classList.add("is-drag"); }, 0); }
  });
  document.addEventListener("dragover", (event) => {
    if (!dragRow) return;
    const row = dropRow(event);
    if (row?.classList.contains("is-over")) { event.preventDefault(); return; }
    dragMarks("is-over");
    if (!row) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    row.classList.add("is-over");
  });
  document.addEventListener("drop", (event) => {
    const row = dropRow(event);
    if (!row) return;
    event.preventDefault();
    const moved = dragRow;
    dragRow = null;
    moveQuick(moved.id, moved.own, row.dataset.dkQuickRow);
  });
  document.addEventListener("dragend", () => { dragRow = null; dragMarks("is-drag", "is-over"); });
  // ---------------------------------------------------------------- during the call (status window, laptop app)
  // Hang up the phone on the USB cable, record a voice message on it, send its position
  // or one of her own messages, without leaving the window where the result is noted.
  let voiceTick = null;
  const voiceSeconds = () => { const v = D.voice; return v ? Math.floor((v.total + (v.state === "recording" ? Date.now() - v.since : 0)) / 1000) : 0; };
  const clockLabel = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  function setVoice(next) {
    D.voice = next;
    clearInterval(voiceTick);
    // The phone keeps the real time; this one only shows that it runs.
    if (next) voiceTick = setInterval(() => root()?.querySelectorAll("[data-dk-voice-time]").forEach((node) => { node.textContent = clockLabel(voiceSeconds()); }), 1000);
  }
  async function voiceAct(action, leadId) {
    if (typeof window.deskUsbVoice !== "function") return;
    const target = action === "start" ? leadId : D.voice?.leadId || leadId;
    if (!target) return;
    D.voiceBusy = action;
    render();
    if (action === "start") toast("Message vocal : le téléphone ouvre WhatsApp et lance l'enregistrement…");
    try {
      const res = await window.deskUsbVoice(target, action);
      if (res.ok === false) toast(res.message || "Le téléphone n'a pas répondu.", "error");
      else if (res.state === "sent") { setVoice(null); afterTap(target, res); toast("Message vocal envoyé sur WhatsApp depuis le téléphone ✓", "good"); }
      else if (res.state === "none") {
        setVoice(null);
        if (res.message) toast(res.message, "error"); else if (action === "cancel") toast("Enregistrement supprimé.");
      } else {
        const v = D.voice && D.voice.leadId === target ? D.voice : { leadId: target, total: 0, since: Date.now(), state: "" };
        if (res.state === "paused" && v.state === "recording") v.total += Date.now() - v.since;
        if (res.state === "recording" && v.state !== "recording") v.since = Date.now();
        v.state = res.state;
        setVoice(v);
        if (res.message) toast(res.message, "error");
        else if (action === "start") toast("Le téléphone enregistre : parlez, puis « Envoyer ».", "good");
      }
    } catch (error) { toast(error.message || "Le téléphone n'a pas répondu.", "error"); }
    D.voiceBusy = "";
    render();
  }
  function voiceStrip(extra = "") {
    const v = D.voice;
    if (!v) return "";
    const lead = byId().get(v.leadId);
    const busy = D.voiceBusy ? "disabled" : "";
    const paused = v.state === "paused";
    return `<div class="dk-voice${paused ? " is-paused" : ""}${extra}" role="group" aria-label="Message vocal en cours"><i class="dk-voice-dot" aria-hidden="true"></i><b>${paused ? "Vocal en pause" : "Le téléphone enregistre"}${lead && D.pop?.leadId !== v.leadId ? ` · ${esc(lead.name || phoneText(lead))}` : ""}</b><time data-dk-voice-time>${clockLabel(voiceSeconds())}</time>
      <button type="button" class="dk-cb" data-dk="${paused ? "voice-resume" : "voice-pause"}" ${busy}>${paused ? ICON.mic : ICON.pause}<span>${paused ? "Reprendre" : "Pause"}</span></button>
      <button type="button" class="dk-cb is-send" data-dk="voice-send" ${busy}>${ICON.send}<span>Envoyer</span></button>
      <button type="button" class="dk-cb is-drop" data-dk="voice-cancel" ${busy} aria-label="Supprimer l'enregistrement" title="Supprimer l'enregistrement">${ICON.trash}</button></div>`;
  }
  function callBar(lead) {
    if (lead.doNotContact) return "";
    const usb = usbOn();
    const live = window.deskCallLive?.() === true; // a call runs, on the phone or in WhatsApp on this PC
    const quick = quickOn() && !lead.fromLaptop;
    if (!usb && !quick && !live) return "";
    if (quick) ensureQm();
    const sending = D.pop?.sending || "";
    const off = sending || D.voiceBusy ? "disabled" : "";
    const own = quick ? D.qm?.items || [] : [];
    const button = (cls, key, attrs, inner, title) => `<button type="button" class="dk-cb ${cls}${sending === key ? " is-busy" : ""}" ${attrs} title="${esc(title)}" ${off}>${inner}</button>`;
    const more = quick ? `<button type="button" class="dk-cb is-more" data-dk-quick="${lead.id}" data-back="pick" ${off}>${ICON.note}<span>${own.length ? "Tous les messages" : "Créer un message"}</span></button>` : "";
    return `<div class="dk-callbar"><h5 title="Le téléphone et WhatsApp, sans quitter cette fenêtre">Pendant l'appel</h5><div class="dk-callbar-row">
      ${usb || live ? button("is-hang", "hangup", `data-dk="usb-hangup"`, `${ICON.hangup}<span>Raccrocher</span>`, "Raccroche l'appel en cours, normal ou WhatsApp (touche Espace)") : ""}
      ${usb && typeof window.deskUsbVoice === "function" ? (D.voice ? voiceStrip() : button("is-voice", "voice", `data-dk="voice-start" data-id="${lead.id}"`, `${ICON.mic}<span>Vocal</span>`, "Le téléphone enregistre un message vocal WhatsApp : vous parlez, puis Envoyer")) : ""}
      ${usb && typeof window.deskUsbLocation === "function" ? button("is-loc", "location", `data-dk="usb-location" data-id="${lead.id}"`, `${ICON.pin}<span>Localisation</span>`, "Le téléphone envoie sa position actuelle dans WhatsApp (trombone > Localisation)") : ""}
      ${more}
      ${own.map((m) => { const parts = [MSG.render(m.text, msgVars(lead)), ...extrasOf(m)].filter(Boolean); return button(`is-msg${parts.length ? "" : " is-empty"}`, m.id, `data-dk-quick-send="${esc(m.id)}" data-own="1"`, `${ICON.send}<span>${esc(m.label)}</span>`, parts.join("\n+ ") || "Rien à envoyer à ce prospect : il manque un RDV, une adresse ou un lien"); }).join("")}
    </div></div>`;
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* older browsers: fall back below */ }
    const area = document.createElement("textarea");
    area.value = text; area.setAttribute("readonly", ""); area.style.position = "fixed"; area.style.opacity = "0";
    document.body.appendChild(area); area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
  // A call started, a discussion opened: she is the last one in touch, on top of the list the next time it is drawn.
  function touched(leadId, res) {
    if (!res?.lead) return;
    applyLead(res.lead);
    if (D.pop?.step === "pick" && D.pop.leadId === leadId && !D.pop.busy) render(); else D.pendingRender = true;
  }
  // The tap answer carries the refreshed prospect: the suggestion moves on (a sent
  // confirmation is not suggested again) and the history shows the message.
  function afterTap(leadId, res) {
    if (!res?.lead) return;
    applyLead(res.lead);
    if (D.drawerId === leadId && D.drawer && !D.drawer.loading) D.drawer = res;
    if (editing()) D.pendingRender = true; else render();
  }

  function allowedViews() {
    const me = D.data?.me || {};
    const views = ["table", "today", "calendar"];
    if (me.role === "sales") views.push("results");
    if (me.supervisor) views.push("team");
    if (me.canMarketing) views.push("marketing");
    if (me.canConfigure) views.push("settings");
    return views;
  }
  function setView(view) {
    D.view = view;
    try { localStorage.setItem("cmcg-desk-view", view); } catch {}
    if (view === "team") loadTeam();
    if (view === "marketing") loadMarketing();
    render();
  }

  // ---------------------------------------------------------------- status label
  function statusLabel(lead) {
    if (lead.archived) return lead.imported?.kind === "old_client" ? "Ancien client" : lead.imported?.kind === "old_chat" ? "Ancienne discussion" : "Ancien RDV";
    if (lead.registration?.status === "pending" && lead.status !== "registered") return "Inscription à vérifier";
    if (lead.status === "registered") return lead.studentId ? "Inscrit ✓" : "Inscrit";
    if (lead.waiting && lead.status === "contacted") return lead.waiting.label;
    if (lead.interested) return "Intéressé"; // the word she clicked
    if (lead.status === "not_qualified" && lead.qualification?.code === "clic_erreur") return "Clic par erreur";
    if (lead.status === "not_qualified" && lead.qualification?.code === "niveau") return "Niveau insuffisant";
    if (lead.intro) return lead.intro.repliedAt ? "A répondu sur WhatsApp" : lead.intro.waiting ? "Intro envoyée" : "Intro sans réponse";
    if (lead.status === "no_answer" && lead.outcome?.code === "voicemail") return "BV";
    if (lead.status === "no_answer" && lead.outcome?.code === "busy") return "Occupé";
    return STATUS_LABEL[lead.status] || lead.status;
  }
  function statusTone(lead) {
    if (lead.registration?.status === "pending" && lead.status !== "registered") return "good-soft";
    if (lead.waiting && lead.status === "contacted") return "teal";
    return TONE[lead.status] || "neutral";
  }
  // What put this prospect at this place of the list: the last exchange, whichever side it came from.
  const TOUCHED = { in: "a écrit", ring: "a appelé", call: "appel lancé", wa: "sur WhatsApp", chat: "discussion ouverte" };
  function touchBit(lead) {
    const { kind = "", at = "" } = lead.last || {};
    if (!TOUCHED[kind] || lead.inbox || fireOf(lead)) return "";
    if (kind === "call" && unnoted(lead)) return ""; // said already: « résultat à noter »
    if (kind === "in" ? Date.parse(at) <= Date.parse(lead.intro?.repliedAt || 0) : Date.now() - Date.parse(at) > 24 * 3600000) return "";
    return `${TOUCHED[kind]} ${ago(at)}`;
  }
  function statusSub(lead) {
    const bits = [];
    const appt = activeAppt(lead.id);
    if (appt) bits.push(`RDV ${whenLabel(appt.local, { local: true })}${appt.status === "confirme" ? " ✓" : ""}`);
    const task = openTasks(lead.id).find((item) => item.type !== "confirm_rdv");
    if (task) bits.push(task.dueAt ? `${Date.parse(task.dueAt) < Date.now() ? "⚠ " : ""}Rappel ${whenLabel(task.dueAt)}` : "Rappel : date à préciser");
    // Her status stays when a later call is not answered: the line says so.
    if (UNREACHED_OUTCOME(lead) && (lead.status === "contacted" || (appt && lead.status === "booked"))) bits.push(lead.outcome.code === "voicemail" ? "dernier appel : BV" : "dernier appel : sans réponse");
    if (unnoted(lead)) bits.push(`⚠ appelé ${ago(lead.lastTapAt)} : résultat à noter`);
    if (lead.callAttempts > 1 && ["no_answer", "callback"].includes(lead.status)) bits.push(`${lead.callAttempts} essais`);
    const last = touchBit(lead);
    if (last) bits.push(last);
    if (lead.status === "not_interested" && lead.lostReason) bits.push(lead.lostReason);
    if (lead.doNotContact) bits.push("Ne plus contacter");
    if (lead.archived) bits.push(`WhatsApp « ${lead.imported?.label || ""} »${lead.imported?.kind === "old_client" ? " · payé (déclaré)" : ""}`);
    (lead.importTags || []).forEach((tag) => bits.push(tag.kind === "old_client" ? `+ ancien client « ${tag.label} »` : tag.kind === "old_chat" ? "+ ancienne discussion" : `+ ancien RDV « ${tag.label} »`));
    return bits.join(" · ");
  }
  // A call was started and its window closed without a result: said on the line until one is noted (a day at most).
  function unnoted(lead) {
    const at = Date.parse(lead.lastTapAt || 0) || 0;
    const noted = Math.max(...[lead.outcome?.at, lead.lastCallAt, lead.lastContactAt].map((value) => Date.parse(value || 0) || 0));
    return !lead.lost && !lead.archived && at > noted && Date.now() - at > 2 * 60000 && Date.now() - at < 24 * 3600000;
  }
  function UNREACHED_OUTCOME(lead) { return ["no_answer", "voicemail", "busy"].includes(lead.outcome?.code); }
  // A new prospect nobody has called yet carries a flame: hot under an hour, warm the
  // first day, then only a reminder of how long it has been waiting.
  function fireOf(lead) {
    if (!lead.flags?.includes("nouveaux") || lead.lost) return null;
    const minutes = Math.max(0, Math.round((Date.now() - Date.parse(lead.createdAt || 0)) / 60000));
    if (!Number.isFinite(minutes)) return null;
    const since = minutes < 1 ? "à l'instant" : minutes < 60 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} j`;
    return { heat: minutes < 60 ? "hot" : minutes < 24 * 60 ? "warm" : "old", since, title: minutes < 60 ? "Nouveau prospect : appelez vite, tant qu'il pense encore à la formation" : `Nouveau prospect, pas encore appelé (reçu il y a ${since})` };
  }
  // A prospect of an agent's laptop (detailed sync): read-only in the CRM.
  const pcBadge = (lead) => (lead.fromLaptop ? `<span class="dk-pc" title="${esc(`Suivi dans l'application CMCG Agent (ordinateur de l'agent) : lecture seule ici. Dernière synchro : ${lead.fromLaptop.syncedAt ? whenLabel(lead.fromLaptop.syncedAt) : "—"}`)}">PC</span>` : "");
  const chip = (lead) => (lead.fromLaptop ? `<span class="dk-chipline">${statusChip(lead)}${pcBadge(lead)}</span>` : statusChip(lead));
  const statusChip = (lead) => {
    if (lead.archived) { // imported from an old WhatsApp list: kept apart from the work lists
      const [tone, icon, why] = {
        old_client: ["client", ICON.school, "Ancien client (payé, déclaré) importé d'une étiquette WhatsApp : hors de la liste de travail. Un statut le remet au travail."],
        old_chat: ["chat", ICON.wa, "Discussion WhatsApp d'avant l'application : ni « Nouveau » ni flamme, hors de la liste de travail. Un statut, ou un nouveau message de sa part, la remet au travail."],
      }[lead.imported?.kind] || ["rdv", ICON.cal, "Ancien RDV importé d'une étiquette WhatsApp : hors de la liste de travail. Un statut le remet au travail."];
      return `<span class="dk-chip is-past is-${tone}" title="${esc(why)}">${icon}${esc(statusLabel(lead))}</span>`;
    }
    const fire = fireOf(lead);
    if (fire) return `<span class="dk-chip is-fire is-${fire.heat}" title="${esc(fire.title)}">${ICON.fire}${esc(statusLabel(lead))}<i>${esc(fire.since)}</i></span>`;
    if (lead.intro) { // already contacted on WhatsApp: the picture says "do not write again, wait"
      const since = ago(lead.intro.repliedAt || lead.intro.at).replace("il y a ", "");
      const state = lead.intro.repliedAt ? "replied" : lead.intro.waiting ? "waiting" : "stale";
      const title = { replied: "Le prospect a répondu à votre message WhatsApp : appelez-le", waiting: "Intro déjà envoyée sur WhatsApp : on attend sa réponse, inutile de le recontacter", stale: "Intro WhatsApp envoyée, pas de réponse depuis plus d'un jour : à appeler" }[state];
      return `<span class="dk-chip is-intro is-${state}" title="${esc(title)}">${state === "replied" ? ICON.wa : ICON.waSent}${esc(statusLabel(lead))}<i>${esc(since)}</i></span>`;
    }
    return `<span class="dk-chip is-${statusTone(lead)}">${esc(statusLabel(lead))}</span>`;
  };

  // ---------------------------------------------------------------- filters
  // Focus mode (on by default): prospects with nothing left to do (other city, not
  // qualified, mistaken click, wrong number, not interested, do not contact) leave the
  // list. Turning it off lasts for the day: tomorrow the list is clean again.
  const FOCUS_KEY = "cmcg-desk-focus-off";
  const LOST_FILTERS = ["non_interesses", "non_qualifies", "hors_zone"];
  function focusOn() {
    if (D.focusOffDay === undefined) { try { D.focusOffDay = localStorage.getItem(FOCUS_KEY) || ""; } catch { D.focusOffDay = ""; } }
    return D.focusOffDay !== today();
  }
  function setFocus(on) {
    D.focusOffDay = on ? "" : today();
    try { if (on) localStorage.removeItem(FOCUS_KEY); else localStorage.setItem(FOCUS_KEY, D.focusOffDay); } catch { /* private mode: kept until the page is closed */ }
    if (on && LOST_FILTERS.includes(D.filter)) D.filter = "tous";
    D.limit = 100;
  }
  // Old contacts imported from WhatsApp lists live only in their own two lists (and in
  // search results, after the others): never among the prospects being worked.
  const ARCHIVE_FILTERS = ["anciens_rdv", "anciens_clients", "anciennes_discussions"];
  const showArchive = () => ARCHIVE_FILTERS.includes(D.filter);
  // lead.back: closed or old, and in touch again (desk.js backInTouch): among the others until her status is said.
  const inFocus = (leads) => {
    const list = showArchive() ? leads : leads.filter((lead) => !lead.archived || lead.back);
    return focusOn() ? list.filter((lead) => !lead.lost || lead.back) : list;
  };
  const hiddenCount = () => (focusOn() ? scoped().filter((lead) => lead.lost && !lead.archived && !lead.back).length : 0);
  function counts() {
    const out = {};
    (D.data?.vocab.filters || []).forEach(([key]) => { out[key] = 0; });
    scoped().forEach((lead) => {
      if (focusOn() && lead.lost && !lead.back) return;
      lead.flags.forEach((flag) => { if (!lead.archived || lead.back || ARCHIVE_FILTERS.includes(flag)) out[flag] = (out[flag] || 0) + 1; });
    });
    return out;
  }
  function scoped() {
    const leads = D.data?.leads || [];
    if (!sup() || !D.agent) return leads;
    return leads.filter((lead) => (D.agent === "__none" ? !lead.agentId : lead.agentId === D.agent));
  }
  function matches(leads) {
    const query = D.search.trim().toLocaleLowerCase("fr");
    const digits = query.replace(/\D/g, "");
    // In Arabic the lists and the statuses are read in Arabic: they are searched as they are read.
    const arabic = query && document.documentElement.lang === "ar" && window.DeskAr ? window.DeskAr.say : null;
    return leads.filter((lead) => {
      if (D.filter !== "tous" && !lead.flags.includes(D.filter)) return false;
      if (!query) return true;
      if (digits.length >= 3 && [lead.phone, lead.phone2 || ""].some((number) => number.includes(digits.replace(/^0/, ""))) || (digits.length >= 3 && lead.phoneRaw.replace(/\D/g, "").includes(digits))) return true;
      const text = [lead.name, lead.waName, lead.formation, lead.city, lead.level, statusLabel(lead), lead.channel, sup() ? agentName(lead.agentId) : "", lead.notes, ...(arabic ? [lead.formation, lead.city, lead.level, statusLabel(lead), lead.channel].filter(Boolean).map((item) => arabic(item)) : [])].join(" ").toLocaleLowerCase("fr");
      return text.includes(query);
    });
  }
  // As in WhatsApp: the last one in touch first, whoever wrote or called, from the app, from
  // WhatsApp or from the phone (desk.js lastExchange).
  const lastMs = (lead) => Date.parse(lead.last?.at || lead.createdAt || 0) || 0;
  const byLast = (a, b) => lastMs(b) - lastMs(a) || String(b.createdAt).localeCompare(String(a.createdAt));
  function filtered() {
    const list = matches(inFocus(scoped())).sort(byLast);
    // A search also finds old contacts, listed after the prospects being worked.
    if (showArchive() || !D.search.trim()) return list;
    return list.concat(matches(scoped().filter((lead) => lead.archived && !lead.back)).sort(byLast));
  }
  // A search that finds nothing must say when the answer is only hidden by the focus mode.
  function hiddenMatches() { return focusOn() && D.search.trim() ? matches(scoped().filter((lead) => lead.lost && !lead.back)).length : 0; }

  // ---------------------------------------------------------------- shell
  function render() {
    const el = root();
    if (!el) return;
    D.pendingRender = false;
    if (!D.data) {
      el.innerHTML = D.error
        ? `<div class="dk-empty"><h3>Sales Desk indisponible</h3><p>${esc(D.error)}</p><button class="dk-btn" data-dk="reload">Réessayer</button></div>`
        : `<div class="dk-skeleton"><div></div><div></div><div></div><div></div></div>`;
      return;
    }
    const views = { table: tableView, today: todayView, calendar: calendarView, results: resultsView, team: teamView, marketing: marketingView, settings: settingsView };
    const scroll = el.querySelector(".dk-sheet")?.scrollTop || 0;
    const modalWas = el.querySelector(".dk-modal-body");
    const modalAt = modalWas ? { lead: modalWas.dataset.lead, top: modalWas.scrollTop } : null;
    el.innerHTML = `${headerHtml()}<div class="dk-body">${(views[D.view] || tableView)()}</div>${D.drawer ? drawerHtml() : ""}${D.pop ? popHtml() : ""}${D.voice && !D.pop ? voiceStrip(" is-float") : ""}${D.notifOpen ? notifHtml() : ""}${D.importOpen ? importHtml() : ""}`;
    const sheet = el.querySelector(".dk-sheet");
    if (sheet) sheet.scrollTop = scroll;
    const modalNow = el.querySelector(".dk-modal-body");
    if (modalNow && modalAt && modalNow.dataset.lead === modalAt.lead) modalNow.scrollTop = modalAt.top;
    if (D.pop) positionPop();
    switchBanner();
  }
  // Screen colours: the original rose / light blue, or the CMCG logo colours. The
  // choice is kept in this browser by public/theme.js (absent: no switch shown).
  const THEMES = [["cmcg", "CMCG", "Couleurs du logo CMCG : vert, bleu et orange"], ["rose", "Rose", "Couleurs rose et bleu ciel"]];
  function themeSwitch() {
    if (!window.CMCGTheme) return "";
    const current = window.CMCGTheme.get();
    return `<div class="dk-theme" role="group" aria-label="Couleurs de l'écran">${THEMES.map(([key, label, title]) => `<button type="button" class="is-${key}" data-dk-theme="${key}" aria-pressed="${current === key}" aria-label="${esc(title)}" title="${esc(title)}"><i></i><span aria-hidden="true">${label}</span></button>`).join("")}</div>`;
  }
  function syncThemeSwitch() {
    const current = window.CMCGTheme?.get();
    document.querySelectorAll("[data-dk-theme]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.dkTheme === current)));
  }
  window.addEventListener("cmcg-theme", syncThemeSwitch); // changed in another window
  function headerHtml() {
    const me = D.data.me;
    const labels = { table: "Prospects", today: "Aujourd'hui", calendar: "Calendrier RDV", results: "Mes résultats", team: "Équipe", marketing: "Marketing", settings: "Réglages" };
    const dueNow = D.data.queue.filter((item) => item.group <= 3).length;
    const notif = notifications();
    const next = nextItem();
    return `<header class="dk-head">
      <div class="dk-brand"><span class="dk-logo">C</span><div><strong>Sales Desk</strong><small>${esc(me.name)}${me.role === "manager" ? " · Responsable" : me.role === "admin" ? " · Admin" : ""}</small></div></div>
      <nav class="dk-tabs" aria-label="Sales Desk">${allowedViews().map((view) => `<button type="button" class="${D.view === view ? "is-active" : ""}" data-dk-view="${view}">${labels[view]}${view === "today" && dueNow ? ` <b class="dk-badge">${dueNow}</b>` : ""}</button>`).join("")}</nav>
      <div class="dk-head-actions">
        ${typeof window.deskHeadExtra === "function" ? `<span class="dk-head-extra" data-dk-head-extra>${window.deskHeadExtra()}</span>` : ""}
        ${me.role === "sales" && !window.DESK_LOCAL ? `<button type="button" class="dk-link" data-dk="old-view" title="Revenir à l'écran Leads (formulaire)">Écran Leads</button>` : ""}
        ${themeSwitch()}
        <button type="button" class="dk-icon-btn" data-dk="notif" aria-label="Notifications">${ICON.bell}${notif.count ? `<b class="dk-badge is-red">${notif.count}</b>` : ""}</button>
        <button type="button" class="dk-next" data-dk="next" ${next ? "" : "disabled"} title="${esc(next ? next.reason : "Rien en attente")}">PROSPECT SUIVANT ${ICON.arrow}</button>
        ${typeof window.deskHeadMenu === "function" ? window.deskHeadMenu() : ""}
      </div>
    </header>${D.data.config.enabled || me.role !== "admin" ? "" : `<div class="dk-flag">Le Sales Desk est <b>désactivé pour les agents</b> (vous le voyez en tant qu'admin). Activez-le dans Réglages, pour tous ou pour quelques agents.</div>`}`;
  }
  const ICON = {
    bell: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6V11a7 7 0 0 0-5.5-6.84V3a1.5 1.5 0 0 0-3 0v1.16A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2Z"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 11h11.2l-4.6-4.6L13 5l7 7-7 7-1.4-1.4 4.6-4.6H5v-2Z"/></svg>',
    up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 8 6 6-1.4 1.4-4.6-4.6-4.6 4.6L6 14l6-6Z"/></svg>',
    down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 16-6-6 1.4-1.4 4.6 4.6 4.6-4.6L18 10l-6 6Z"/></svg>',
    grip: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4.5a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2Zm6 0a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2ZM9 10.4a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2Zm6 0a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2ZM9 16.3a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2Zm6 0a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2Z"/></svg>',
    call: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1L6.6 10.8Z"/></svg>',
    wa: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.15l-.3-.18-3 .78.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.25-.12-1.46-.72-1.69-.8-.23-.08-.39-.12-.56.12-.16.25-.64.8-.78.97-.14.16-.29.18-.54.06a6.7 6.7 0 0 1-3.3-2.9c-.25-.43.25-.4.71-1.33a.45.45 0 0 0-.02-.43c-.06-.12-.56-1.35-.77-1.85-.2-.48-.41-.42-.56-.42h-.48a.92.92 0 0 0-.66.31 2.8 2.8 0 0 0-.87 2.07 4.86 4.86 0 0 0 1.02 2.58 11.1 11.1 0 0 0 4.25 3.76c1.58.68 2.2.74 2.99.62.48-.07 1.46-.6 1.67-1.18.2-.58.2-1.07.14-1.18-.06-.1-.22-.16-.47-.28Z"/></svg>',
    open: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6 1.4-1.4 7.4 7.4-7.4 7.4L9 18Z"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4 6.4 5Z"/></svg>',
    more: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm10 0h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM5 13h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2Zm12 0a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z"/></svg>',
    cal: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 2v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2V2h-2v2H9V2H7Zm12 8v10H5V10h14Zm-9 3H7v3h3v-3Z"/></svg>',
    clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16Zm.75-13h-1.5v6.2l5.1 3.05.75-1.25-4.35-2.6V7Z"/></svg>',
    note: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25ZM20.7 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83Z"/></svg>',
    tag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.63 5.84A2 2 0 0 0 16 5H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h11a2 2 0 0 0 1.63-.84L22 12l-4.37-6.16Z"/></svg>',
    send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 21 23 12 2 3v7l15 2-15 2v7Z"/></svg>',
    hangup: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08a.96.96 0 0 1-.29-.7c0-.28.11-.53.29-.71C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67c.18.18.29.43.29.71 0 .28-.11.53-.29.71l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.11-.7-.28a11.27 11.27 0 0 0-2.67-1.85 1 1 0 0 1-.56-.9v-3.1C15.15 9.25 13.6 9 12 9Z"/></svg>',
    mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5.3-3a5.3 5.3 0 0 1-10.6 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-1.7Z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 19h4V5H6v14Zm8-14v14h4V5h-4Z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z"/></svg>',
    block: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM4 12a8 8 0 0 1 12.9-6.3L5.7 16.9A8 8 0 0 1 4 12Zm8 8a8 8 0 0 1-4.9-1.7L18.3 7.1A8 8 0 0 1 12 20Z"/></svg>',
    voicemail: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.5 6A5.5 5.5 0 0 0 13 11.5c0 1.33.47 2.55 1.26 3.5H9.74A5.48 5.48 0 0 0 11 11.5 5.5 5.5 0 1 0 5.5 17h13a5.5 5.5 0 0 0 0-11Zm-13 9a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Zm13 0a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z"/></svg>',
    missed: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 5.5 12 11l7-7-1-1-6 6-4.5-4.5H11V3H5v6h1.5V5.5Zm17.21 11.17A17.02 17.02 0 0 0 12 12C7.46 12 3.34 13.78.29 16.67a1 1 0 0 0 0 1.42l2.48 2.48a1 1 0 0 0 1.41.01c.79-.74 1.69-1.36 2.66-1.85.33-.16.56-.5.56-.9v-3.1a14.7 14.7 0 0 1 9.2-.01v3.1c0 .39.23.74.56.9.98.49 1.87 1.12 2.67 1.85a1 1 0 0 0 1.41-.01l2.48-2.48a1 1 0 0 0-.01-1.41Z"/></svg>',
    heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 21.35-1.45-1.32C5.4 15.36 2 12.28 2 8.5A5.45 5.45 0 0 1 7.5 3c1.74 0 3.41.81 4.5 2.09A6.04 6.04 0 0 1 16.5 3 5.45 5.45 0 0 1 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35Z"/></svg>',
    thumbDown: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3H6c-.83 0-1.54.5-1.84 1.22l-3.02 7.05c-.09.23-.14.47-.14.73v2a2 2 0 0 0 2 2h6.31l-.95 4.57-.03.32c0 .41.17.79.44 1.06L9.83 23l6.59-6.59c.36-.36.58-.86.58-1.41V5a2 2 0 0 0-2-2Zm4 0v12h4V3h-4Z"/></svg>',
    pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7Zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z"/></svg>',
    film: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h11a2 2 0 0 1 2 2v2.4l4-2.6v10.4l-4-2.6V17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z"/></svg>',
    school: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13.18v4L12 21l7-3.82v-4L12 17l-7-3.82ZM12 3 1 9l11 6 9-4.91V17h2V9L12 3Z"/></svg>',
    hourglass: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 2v6h.01L6 8.01 10 12l-4 4 .01.01H6V22h12v-5.99h-.01L18 16l-4-4 4-3.99-.01-.01H18V2H6Z"/></svg>',
    minus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm5 11H7v-2h10v2Z"/></svg>',
    fire: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.48 12.35c-1.57-4.08-7.16-4.3-5.81-10.23.1-.44-.37-.78-.75-.55C9.29 3.71 6.68 8 8.87 13.62c.18.46-.36.89-.75.59-1.81-1.37-2-3.34-1.84-4.75.06-.52-.62-.77-.91-.34C4.69 10.16 4 11.84 4 14.37c.38 5.6 5.11 7.32 6.81 7.54 2.43.31 5.06-.14 6.95-1.87 2.08-1.93 2.84-5.01 1.72-7.69Zm-9.28 5.03c1.44-.35 2.18-1.39 2.38-2.31.33-1.43-.96-2.83-.09-5.09.33 1.87 3.27 3.04 3.27 5.08.08 2.53-2.66 4.7-5.56 2.32Z"/></svg>',
    target: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm8.94 3A8.99 8.99 0 0 0 13 3.06V1h-2v2.06A8.99 8.99 0 0 0 3.06 11H1v2h2.06A8.99 8.99 0 0 0 11 20.94V23h2v-2.06A8.99 8.99 0 0 0 20.94 13H23v-2h-2.06ZM12 19a7 7 0 1 1 0-14 7 7 0 0 1 0 14Z"/></svg>',
    users: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5C15 14.17 10.33 13 8 13Zm8 0c-.29 0-.62.02-.97.05A4.22 4.22 0 0 1 17 16.5V19h6v-2.5c0-2.33-4.67-3.5-7-3.5Z"/></svg>',
    alarm: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 5.72 17.4 1.86l-1.29 1.53 4.6 3.86L22 5.72ZM7.88 3.39 6.6 1.86 2 5.71l1.29 1.53 4.59-3.85ZM12.5 8H11v6l4.75 2.85.75-1.23-4-2.37V8ZM12 4a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 16a7 7 0 1 1 0-14 7 7 0 0 1 0 14Z"/></svg>',
    calNext: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 12h-5v5h5v-5ZM16 1v2H8V1H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-1V1h-2Zm3 18H5V8h14v11Z"/></svg>',
    calOff: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.31 17 2.44-2.44L14.19 17l1.06-1.06-2.44-2.44 2.44-2.44L14.19 10l-2.44 2.44L9.31 10l-1.06 1.06 2.44 2.44-2.44 2.44L9.31 17ZM19 3h-1V1h-2v2H8V1H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Zm0 16H5V8h14v11Z"/></svg>',
    visit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-2.67 0-8 1.34-8 4v2h9.3a7 7 0 0 1 1.5-5.7c-1-.2-2-.3-2.8-.3Zm7.3 7.4-3.2-3.2 1.4-1.4 1.8 1.8 3.8-3.8 1.4 1.4-5.2 5.2Z"/></svg>',
    cursor: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 2.5v17l4.5-4.2 3 6.4 2.7-1.3-3-6.3 6.3-.6L5 2.5Z"/></svg>',
    undo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8Z"/></svg>',
    book: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2ZM6 4h5v8l-2.5-1.5L6 12V4Z"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z"/></svg>',
    star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21 12 17.27Z"/></svg>',
    waSent: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2Zm-9.4 11.8-3-3 1.4-1.4 1.6 1.6 4.6-4.6 1.4 1.4-6 6Z"/></svg>',
  };
  // Look of the cards above the table: a picture and a tint for each list.
  const FILTER_LOOK = {
    tous: ["users", "pink"], messages: ["wa", "wa"], nouveaux: ["fire", "hot"], a_contacter: ["call", "sky"], intro: ["waSent", "wa"], a_rappeler: ["clock", "amber"], rappels_retard: ["alarm", "red"],
    qualifies: ["star", "green"], interesses: ["heart", "sky"], localisation: ["pin", "teal"], reflexion: ["hourglass", "teal"],
    rdv_aujourdhui: ["cal", "indigo"], rdv_a_venir: ["calNext", "violet"], rdv_manques: ["calOff", "orange"], rdv_a_noter: ["cal", "red"], visites: ["visit", "teal"], inscrits: ["school", "green"],
    sans_reponse: ["voicemail", "slate"], non_interesses: ["thumbDown", "grey"], non_qualifies: ["minus", "grey"], hors_zone: ["pin", "grey"],
    anciens_rdv: ["cal", "slate"], anciens_clients: ["school", "violet"], anciennes_discussions: ["wa", "slate"],
  };
  // One picture per status, in the status window and at the top of each of its steps.
  const PICK_ICON = { wa_intro: "waSent", rdv: "cal", bv: "voicemail", no_answer: "missed", callback: "clock", interested: "heart", location_wait: "pin", thinking: "hourglass", not_interested: "thumbDown", other_city: "pin", ad_mistake: "cursor", low_level: "book", registered: "school", busy: "hourglass", wrong_number: "block", not_qualified: "minus", note: "note" };
  const STEP_HEAD = {
    rdv: ["cal", "blue", "Fixer un RDV"], callback: ["clock", "warn", "À rappeler"], quick: ["send", "info", "Messages rapides"],
    not_interested: ["thumbDown", "rose", "Pas intéressé"], other_city: ["pin", "slate", "Autre ville"], ad_mistake: ["cursor", "plum", "Clic par erreur"], low_level: ["book", "sand", "Pas le niveau"],
    not_qualified: ["minus", "muted", "Non qualifié"], visited: ["visit", "teal", "Venu au centre"], registered: ["school", "good", "Inscrit au centre"],
    note: ["note", "info", "Ajouter une note"], wrong_number: ["block", "bad", "Numéro incorrect"], rdv_send: ["send", "good", "RDV fixé"], suggest: ["clock", "warn", "Rappel proposé"],
    rdv_reason: ["alarm", "bad", "RDV déjà fixé"], phones: ["call", "info", "Ses numéros"],
  };
  // Niveau, Formation, Ville, Canal: lists to click, never free text (a text box with
  // suggestions hides the other choices as soon as it holds a value). A value written
  // before the list changed stays visible on its own line.
  function choiceSelect(cls, attrs, value, list, placeholder, label) {
    const options = value && !list.includes(value) ? [value, ...list] : list;
    return `<select class="${cls} dk-choice${value ? "" : " is-empty"}" ${attrs} aria-label="${esc(label)}"><option value="">${esc(placeholder)}</option>${options.map((item) => `<option value="${esc(item)}" ${item === value ? "selected" : ""}>${esc(item)}</option>`).join("")}</select>`;
  }
  const formationNames = () => D.data.formations.filter((item) => item.active).map((item) => item.name);
  const markEmpty = (el) => { if (el?.matches?.("select.dk-choice")) el.classList.toggle("is-empty", !el.value); };
  function contactLinks(lead, { labels = false } = {}) {
    if (lead.doNotContact) return `<span class="dk-dnc" title="Le prospect a demandé à ne plus être contacté">Ne plus contacter</span>`;
    // Known by her WhatsApp name only: nothing can be dialled, and WhatsApp has no link to a name.
    if (noNumber(lead)) return `<button type="button" class="dk-need-no" data-dk-need-no="${lead.id}" title="Elle a écrit sur WhatsApp sans montrer son numéro. Répondez-lui dans WhatsApp sur le téléphone, demandez son numéro, puis saisissez-le ici.">${ICON.wa}<span>N° à demander</span>${unreadBadge(lead)}</button>`;
    return `<a class="dk-act is-call" href="${telHref(lead)}" data-dk-tap="call" data-id="${lead.id}" aria-label="Appeler ${esc(lead.name)}" title="Appel téléphonique (carte SIM)">${ICON.call}${labels ? "<span>Appeler</span>" : ""}</a>`
      // WhatsApp has no "call" link: the chat opens and the agent clicks its call icon.
      + `<a class="dk-act is-wacall" href="${esc(waHref(lead))}"${waTarget()} data-dk-tap="wacall" data-id="${lead.id}" aria-label="Appel WhatsApp ${esc(lead.name)}" title="${waMode() === "app" ? "Appel WhatsApp : l'application ouvre la discussion et lance l'appel" : "Appel WhatsApp : la discussion s'ouvre, cliquez sur l'icône d'appel"}">${ICON.call}${labels ? "<span>Appel WhatsApp</span>" : "<i>WA</i>"}</a>`
      + `<a class="dk-act is-wa${lead.inbox ? " has-msg" : ""}" href="${esc(waHref(lead))}"${waTarget()} data-dk-tap="whatsapp" data-id="${lead.id}" aria-label="WhatsApp ${esc(lead.name)}" title="${unreadTitle(lead)}${byPhone() ? "Discussion WhatsApp, ouverte sur le téléphone" : "Discussion WhatsApp"}">${ICON.wa}${labels ? "<span>WhatsApp</span>" : ""}${unreadBadge(lead)}</a>`;
  }

  // ---------------------------------------------------------------- VIEW A: Tableau des prospects
  // The lists of every day are cards, always there and always at the same place, even at 0. The others (past RDV
  // with no result, the agent's own statuses, the lost, the old lists) come with their first prospect, as small
  // labels on a thin line under the cards, where a long name is read whole.
  const OWN = "perso:";
  const TO_NOTE = "rdv_a_noter";
  const isSideList = (key) => key === TO_NOTE || key.startsWith(OWN) || LOST_FILTERS.includes(key) || ARCHIVE_FILTERS.includes(key);
  const ownLists = (c) => Object.keys(c).filter((key) => key.startsWith(OWN)).concat(D.filter.startsWith(OWN) && !c[D.filter] ? [D.filter] : [])
    .sort((a, b) => a.localeCompare(b, "fr")).map((key) => [key, key.slice(OWN.length)]);
  const FILTER_TITLE = { messages: "Ont écrit sur WhatsApp et personne n'a encore ouvert leur message", qualifies: "Ont répondu et ne sont pas classés « non qualifié » : intéressés, localisation, va réfléchir, à rappeler, RDV, venus, inscrits" };
  function filterBar() {
    const c = counts();
    const card = ([key, label]) => {
      const [icon, tone] = FILTER_LOOK[key] || ["tag", key.startsWith(OWN) ? "teal" : "grey"];
      const n = c[key] || 0;
      return `<button type="button" role="tab" aria-selected="${D.filter === key}" class="dk-fcard is-${tone}${D.filter === key ? " is-active" : ""}${n ? "" : " is-zero"}${["rappels_retard", TO_NOTE].includes(key) && n ? " is-alert" : ""}${key === "messages" && n ? " is-unread" : ""}" data-dk-filter="${esc(key)}"${FILTER_TITLE[key] ? ` title="${esc(FILTER_TITLE[key])}"` : ""}><span class="dk-fcard-ico">${ICON[icon]}</span><span class="dk-fcard-txt"><b>${n}</b><small>${esc(label)}</small></span></button>`;
    };
    const lists = D.data.vocab.filters.filter(([key]) => !(focusOn() && LOST_FILTERS.includes(key)));
    const side = [...lists.filter(([key]) => key === TO_NOTE), ...ownLists(c), ...lists.filter(([key]) => key !== TO_NOTE && isSideList(key))].filter(([key]) => c[key] || D.filter === key);
    const agents = sup() ? `<label class="dk-select"><span class="sr-only">Agent</span><select data-dk-agent><option value="">Tous les agents</option>${D.data.agents.map((agent) => `<option value="${esc(agent.id)}" ${D.agent === agent.id ? "selected" : ""}>${esc(agent.name)}</option>`).join("")}<option value="__none" ${D.agent === "__none" ? "selected" : ""}>Non attribués</option></select></label>` : "";
    return `<div class="dk-toolbar">
      <label class="dk-search"><span class="sr-only">Rechercher</span><input type="search" data-dk-search placeholder="Rechercher : téléphone, nom, formation, ville, statut${sup() ? ", agent" : ""}…" value="${esc(D.search)}" autocomplete="off" /></label>
      ${agents}
      ${focusButton()}
      <button type="button" class="dk-btn is-ghost" data-dk="undo" ${D.undo.length ? "" : "disabled"} title="Annuler la dernière modification (Ctrl+Z)">↶ Annuler</button>
      <button type="button" class="dk-btn is-ghost" data-dk="import" title="Recopier une fiche papier">Importer une fiche</button>
      ${sup() ? `<details class="dk-cols"><summary class="dk-btn is-ghost">Colonnes</summary><div>${[["agent", "Agent"], ["channel", "Canal"], ["created", "Reçu le"], ["next", "Prochaine action"]].map(([key, label]) => `<label><input type="checkbox" data-dk-col="${key}" ${colOn(key) ? "checked" : ""}/> ${label}</label>`).join("")}</div></details>` : ""}
    </div>
    <div class="dk-fbar" role="tablist" aria-label="Listes de prospects"><div class="dk-filters" role="presentation">${lists.filter(([key]) => !isSideList(key)).map(card).join("")}</div>${side.length ? `<div class="dk-fside" role="presentation">${side.map(card).join("")}</div>` : ""}</div>`;
  }
  function focusButton() {
    const on = focusOn();
    const hidden = hiddenCount();
    return `<button type="button" class="dk-focus${on ? " is-on" : ""}" data-dk="focus" role="switch" aria-checked="${on}" title="${on ? "Mode focus : seuls les prospects à travailler sont affichés. Cliquez pour tout afficher." : "Tout est affiché, y compris les prospects non qualifiés. Cliquez pour revenir au mode focus."}"><span class="dk-focus-ico">${ICON.target}</span><span class="dk-focus-txt"><b>Mode focus</b><small>${on ? (hidden ? `${hidden} non qualifié${hidden > 1 ? "s" : ""} masqué${hidden > 1 ? "s" : ""}` : "Rien à masquer") : "Désactivé : tout est affiché"}</small></span><span class="dk-focus-switch" aria-hidden="true"><i></i></span></button>`;
  }
  function colOn(key) {
    if (D.columns[key] !== undefined) return D.columns[key];
    return key === "agent" && sup();
  }
  function extraCols() { return ["agent", "channel", "created", "next"].filter(colOn); }
  const PENCIL = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>`;
  function tableView() {
    const rows = filtered();
    const shown = rows.slice(0, D.limit);
    const extra = extraCols();
    const head = { agent: "Agent", channel: "Canal", created: "Reçu le", next: "Prochaine action" };
    const bulk = sup() && D.data.me.canReassign && D.selected.size
      ? `<div class="dk-bulk"><b>${D.selected.size}</b> sélectionné(s) · Réattribuer à <select data-dk-bulk-agent>${D.data.agents.filter((agent) => agent.active).map((agent) => `<option value="${esc(agent.id)}">${esc(agent.name)}</option>`).join("")}</select><button type="button" class="dk-btn" data-dk="bulk-assign">Réattribuer</button><button type="button" class="dk-link" data-dk="bulk-clear">Effacer</button></div>` : "";
    const hiddenHits = hiddenMatches();
    const unopened = D.filter === "messages" && window.DESK_LOCAL ? rows.filter((lead) => lead.inbox && !lead.fromLaptop).length : 0;
    const empty = D.search || D.filter !== "tous" ? "Aucun prospect pour ce filtre." : hiddenCount() ? "Aucun prospect à travailler pour l'instant. Les prospects non qualifiés sont masqués par le mode focus." : "Aucun prospect pour l'instant : saisissez le premier sur la ligne du haut.";
    return `${filterBar()}${bulk}${hiddenHits ? `<div class="dk-focus-note">${ICON.target}<span><b>${hiddenHits}</b> prospect${hiddenHits > 1 ? "s" : ""} non qualifié${hiddenHits > 1 ? "s" : ""} correspond${hiddenHits > 1 ? "ent" : ""} à cette recherche, masqué${hiddenHits > 1 ? "s" : ""} par le mode focus.</span><button type="button" class="dk-link" data-dk="focus">Tout afficher</button></div>` : ""}
    ${unopened > 1 ? `<div class="dk-focus-note is-wa">${ICON.wa}<span>Ouvrez la discussion ou répondez : le message n'est plus compté. Déjà fait sur le téléphone ?</span><button type="button" class="dk-link" data-dk="said-read-all">Tout marquer comme lu</button></div>` : ""}
    ${D.data.leads.length < 3 ? `<p class="dk-hint">Saisissez comme sur la fiche papier. <b>Entrée</b> enregistre la ligne et passe à la suivante. Cliquez le statut pour RDV, BV, À rappeler…</p>` : ""}
    <div class="dk-sheet" role="region" aria-label="Tableau des prospects" tabindex="-1">
      <table class="dk-table">
        <thead><tr>${sup() && D.data.me.canReassign ? `<th class="c-sel"><span class="sr-only">Sélection</span></th>` : ""}<th class="c-no">N°</th><th class="c-phone">Téléphone</th><th class="c-name">Nom</th><th class="c-level">Niveau / Étude${window.deskLevels ? `<button type="button" class="dk-th-edit" data-dk-levels aria-label="Modifier la liste des niveaux" title="Modifier la liste des niveaux">${PENCIL}</button>` : ""}</th><th class="c-form">Formation${window.deskCourses ? `<button type="button" class="dk-th-edit" data-dk-courses aria-label="Modifier la liste des formations" title="Modifier la liste des formations">${PENCIL}</button>` : ""}</th><th class="c-city">Ville</th><th class="c-status">Statut</th>${extra.map((key) => `<th class="c-${key}">${head[key]}</th>`).join("")}<th class="c-act"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody>${quickRow(extra.length)}${shown.map((lead, i) => rowHtml(lead, i + 1)).join("") || `<tr class="dk-none"><td colspan="${10 + extra.length}">${empty}</td></tr>`}</tbody>
      </table>
    </div>
    ${rows.length > shown.length ? `<button type="button" class="dk-more" data-dk="more">Afficher ${Math.min(100, rows.length - shown.length)} de plus (${rows.length - shown.length} restants)</button>` : ""}`;
  }
  function quickRow(extraCount) {
    const q = D.quick || (D.quick = { phone: "", name: "", level: "", formation: "", city: "", action: "", channel: "" });
    const dupe = D.dupe && D.dupeFor === q.phone ? dupeHtml(D.dupe) : "";
    return `<tr class="dk-quick">${sup() && D.data.me.canReassign ? "<td></td>" : ""}<td class="c-no"><span class="dk-plus">+</span></td>
      <td class="c-phone"><input class="dk-in" data-q="phone" type="tel" inputmode="tel" autocomplete="off" placeholder="06 …" value="${esc(q.phone)}" aria-label="Téléphone du nouveau prospect" title="Son numéro. Pas de numéro (elle écrit sur WhatsApp sous un nom) ? Tapez son nom WhatsApp." /></td>
      <td class="c-name"><input class="dk-in" data-q="name" autocomplete="off" placeholder="Prénom" value="${esc(q.name)}" aria-label="Nom" /></td>
      <td class="c-level">${choiceSelect("dk-in", 'data-q="level"', q.level, D.data.config.levels, "Niveau…", "Niveau d'études")}</td>
      <td class="c-form">${choiceSelect("dk-in", 'data-q="formation"', q.formation, formationNames(), "Formation…", "Formation")}</td>
      <td class="c-city">${citySelect("dk-in", 'data-q="city"', q.city)}</td>
      <td class="c-status"><select class="dk-in" data-q="action" aria-label="Statut"><option value="">Statut…</option>${PICKS.map(([key, label]) => `<option value="${key}" ${q.action === key ? "selected" : ""}>${label}</option>`).join("")}<optgroup label="Ne se qualifie pas">${OUT_PICKS.map(([key, label]) => `<option value="${key}" ${q.action === key ? "selected" : ""}>${label}</option>`).join("")}</optgroup></select></td>
      ${"<td></td>".repeat(extraCount)}
      <td class="c-act"><button type="button" class="dk-btn is-primary" data-dk="quick-save" ${D.dupe?.blocking && D.dupeFor === q.phone ? "disabled" : ""}>Ajouter ↵</button></td></tr>${dupe ? `<tr class="dk-dupe-row"><td colspan="${10 + extraCount}">${dupe}</td></tr>` : ""}`;
  }
  // Ville: Tanger (the zone) or "Autre ville" (out of zone: not qualified).
  const citySelect = (cls, attrs, value) => choiceSelect(cls, attrs, value, D.data.config.cities, "Ville…", "Ville");
  function dupeHtml(info) {
    const leads = info.duplicates.filter((item) => item.kind === "lead");
    const students = info.duplicates.filter((item) => item.kind === "student");
    const lines = leads.map((item) => `<li><b>${esc(item.name || "Sans nom")}</b> · ${esc(item.source)} · suivi par <b>${esc(item.ownerName)}</b> · ${esc(item.stage)} · reçu ${esc(dayLabel(casaLocal(item.createdAt).slice(0, 10)))}
      ${item.canOpen ? `<button type="button" class="dk-link" data-dk-open="${esc(item.id)}">Ouvrir la fiche</button>` : ""}
      ${item.canOpen && D.quick?.formation ? `<button type="button" class="dk-link" data-dk-interest="${esc(item.id)}">Ajouter « ${esc(D.quick.formation)} » à cette fiche</button>` : ""}
      ${!item.mine ? `<span class="dk-muted">Prévenez le responsable si la personne souhaite changer d'agent.</span>` : !item.desk ? `<span class="dk-muted">Lead du formulaire : il est sur l'écran Leads.</span>` : ""}</li>`).join("");
    const studentLines = students.map((item) => `<li>Déjà étudiant : <b>${esc(item.name)}</b>${item.registeredAt ? ` (inscrit le ${esc(item.registeredAt)})` : ""}. Vous pouvez quand même l'ajouter pour une autre formation.</li>`).join("");
    return `<div class="dk-dupe ${leads.length ? "is-block" : "is-info"}"><strong>${leads.length ? "Ce numéro existe déjà : pas de doublon." : "Information"}</strong><ul>${lines}${studentLines}</ul>${info.warning ? `<p class="dk-muted">${esc(info.warning)}</p>` : ""}</div>`;
  }
  // The status, and what to know about it. An unread message takes the place of the rest (an RDV apart): the line keeps its height.
  const statusCell = (lead) => {
    const sub = lead.inbox && !activeAppt(lead.id) && !lead.doNotContact ? "" : statusSub(lead);
    return `<button type="button" class="dk-status" data-dk-status="${lead.id}" aria-label="Changer le statut">${chip(lead)}${saidHtml(lead)}<small>${esc(sub)}</small>${lead.notes && !lead.inbox ? `<em data-ar-keep>${esc(lead.notes)}</em>` : ""}</button>`;
  };
  function rowHtml(lead, number) {
    const state = D.saving[lead.id] || "";
    const extra = extraCols().map((key) => {
      if (key === "agent") return `<td class="c-agent"><span class="dk-agent" style="--c:${agentColor(lead.agentId)}">${esc(agentName(lead.agentId))}</span></td>`;
      if (key === "channel") return `<td class="c-channel">${choiceSelect("dk-cell", `data-field="channel" data-id="${lead.id}"${lead.fromLaptop ? " disabled" : ""}`, lead.channel, D.data.config.channels, "Canal…", "Canal")}</td>`;
      if (key === "created") return `<td class="c-created">${esc(whenLabel(lead.createdAt))}</td>`;
      return `<td class="c-next">${esc(D.data.vocab.nextActions[lead.nextAction?.type] || "")}${lead.nextAction?.dueAt ? ` · ${esc(whenLabel(lead.nextAction.dueAt))}` : ""}</td>`;
    }).join("");
    const cell = (field, value, attrs = "") => `<input class="dk-cell" data-field="${field}" data-id="${lead.id}" value="${esc(value)}" ${attrs}${lead.fromLaptop ? " readonly" : ""} />`;
    const pick = (field, value, list, placeholder, label) => choiceSelect("dk-cell", `data-field="${field}" data-id="${lead.id}"${lead.fromLaptop ? " disabled" : ""}`, value, list, placeholder, label);
    const fire = fireOf(lead);
    return `<tr data-row="${lead.id}" class="${D.drawerId === lead.id ? "is-open" : ""}${lead.doNotContact ? " is-dnc" : ""}${lead.lost ? " is-lost" : ""}${lead.intro?.waiting ? " is-intro" : ""}${lead.status === "booked" ? " is-rdv" : ""}${lead.inbox ? " is-msg" : ""}${fire ? ` is-fresh is-${fire.heat}` : ""}">
      ${sup() && D.data.me.canReassign ? `<td class="c-sel"><input type="checkbox" data-dk-sel="${lead.id}" ${D.selected.has(lead.id) ? "checked" : ""} aria-label="Sélectionner" /></td>` : ""}
      <td class="c-no"><button type="button" class="dk-no" data-dk-open="${lead.id}" title="Ouvrir la fiche">${number}</button><span class="dk-save is-${state}" title="${state === "saving" ? "Enregistrement…" : state === "saved" ? "Enregistré" : state === "error" ? "Non enregistré" : state === "conflict" ? "Modifié par quelqu'un d'autre" : ""}"></span></td>
      <td class="${phoneTdClass(lead)}">${cell("phone", lead.phoneDisplay, `type="tel" inputmode="tel" aria-label="Téléphone"${phoneHint(lead)}`)}${phonesButton(lead)}</td>
      <td class="c-name">${cell("name", lead.name, 'placeholder="Prénom" aria-label="Nom"')}</td>
      <td class="c-level">${pick("level", lead.level, D.data.config.levels, "Niveau…", "Niveau")}</td>
      <td class="c-form">${pick("formation", lead.formation, formationNames(), "Formation…", "Formation")}${lead.interests.length > 1 ? `<span class="dk-more-int" title="${esc(lead.interests.map((item) => item.formation).join(", "))}">+${lead.interests.length - 1}</span>` : ""}</td>
      <td class="c-city">${pick("city", lead.city, D.data.config.cities, "Ville…", "Ville")}</td>
      <td class="c-status">${statusCell(lead)}</td>
      ${extra}
      <td class="c-act">${contactLinks(lead)}${quickButton(lead)}<button type="button" class="dk-act is-more" data-dk-open="${lead.id}" aria-label="Options du prospect" title="Options : messages, RDV, rappel, note, historique…">${ICON.more}</button></td>
    </tr>`;
  }
  // The phone cell: her WhatsApp name stands where the number goes until she gives it, and a
  // small button opens her numbers (a second one, and which serves WhatsApp, which serves calls).
  const phoneTdClass = (lead) => `c-phone${lead.phone2 ? " has-two" : ""}${noNumber(lead) && lead.waName ? " is-waname" : ""}`;
  const phoneHint = (lead) => (noNumber(lead) && lead.waName ? ` placeholder="@ ${esc(lead.waName)}" title="Nom WhatsApp : pas encore de numéro. Demandez-le-lui, puis saisissez-le ici."` : "");
  const useLabel = (lead, channel) => { const number = channel === "wa" ? waNo(lead) : callNo(lead); return number && number === lead.phone2 ? "n° 2" : "n° 1"; };
  const usageTitle = (lead) => `2ᵉ numéro : ${lead.phone2Display} · WhatsApp : ${useLabel(lead, "wa")} · Appel normal : ${useLabel(lead, "call")}`;
  function phonesButton(lead) {
    if (noNumber(lead)) return "";
    if (lead.fromLaptop) return lead.phone2 ? `<span class="dk-two is-on" title="${esc(usageTitle(lead))}">2</span>` : "";
    return `<button type="button" class="dk-two${lead.phone2 ? " is-on" : ""}" data-dk-phones="${lead.id}" title="${esc(lead.phone2 ? `${usageTitle(lead)}. Cliquez pour changer.` : "Ajouter un 2ᵉ numéro (un pour WhatsApp, un pour les appels)")}" aria-label="Numéros du prospect">${lead.phone2 ? "2" : "+"}</button>`;
  }
  // Updates only what changed: the saved cell and the status column. Never rebuilds
  // the row, so text being typed in the next cell is not lost.
  function refreshRow(id, field) {
    const lead = byId().get(id);
    const tr = root()?.querySelector(`tr[data-row="${CSS.escape(id)}"]`);
    if (!lead || !tr) return;
    const input = field ? tr.querySelector(`[data-field="${field}"]`) : null;
    if (input && input !== document.activeElement) input.value = field === "phone" ? lead.phoneDisplay : lead[field] || "";
    markEmpty(input);
    if (field === "phone") { // a number where there was a WhatsApp name: the cell and the buttons of the row follow
      const td = tr.querySelector("td.c-phone");
      if (td) { td.className = phoneTdClass(lead); td.querySelector(".dk-two")?.remove(); td.insertAdjacentHTML("beforeend", phonesButton(lead)); }
      if (input && !noNumber(lead)) { input.removeAttribute("placeholder"); input.removeAttribute("title"); }
      const act = tr.querySelector("td.c-act");
      if (act && act.querySelector("[data-dk-need-no]") && !noNumber(lead)) act.querySelector("[data-dk-need-no]").outerHTML = contactLinks(lead);
    }
    const status = tr.querySelector(".c-status");
    if (status) status.innerHTML = statusCell(lead);
  }
  function setSaving(id, value) {
    D.saving[id] = value;
    const dot = root()?.querySelector(`tr[data-row="${CSS.escape(id)}"] .dk-save`);
    if (dot) dot.className = `dk-save is-${value}`;
    if (value === "saved") setTimeout(() => { if (D.saving[id] === "saved") { D.saving[id] = ""; const el = root()?.querySelector(`tr[data-row="${CSS.escape(id)}"] .dk-save`); if (el) el.className = "dk-save"; } }, 2500);
  }
  // One save at a time per prospect: a second cell changed while the first is still
  // being saved waits for it (and for the new version number) instead of being
  // refused as « modifiée par quelqu'un d'autre ».
  const saveQueue = new Map();
  const savesWaiting = new Map(); // "prospect|field" -> saves asked and not finished yet
  function saveField(input, options) {
    const id = input.dataset.id;
    const key = `${id}|${input.dataset.field}`;
    // What she chose now: by the time this save runs, an earlier one may have put
    // the cell back to its saved value.
    const typed = input.value;
    savesWaiting.set(key, (savesWaiting.get(key) || 0) + 1);
    const run = (saveQueue.get(id) || Promise.resolve()).then(() => saveFieldNow(input, typed, options))
      .finally(() => { const left = (savesWaiting.get(key) || 1) - 1; if (left > 0) savesWaiting.set(key, left); else savesWaiting.delete(key); });
    const tail = run.catch(() => {});
    saveQueue.set(id, tail);
    tail.then(() => { if (saveQueue.get(id) === tail) saveQueue.delete(id); });
    return run;
  }
  // A list driven with the keyboard: Chrome changes its value at every arrow key or
  // typed letter while it is closed. Nothing is saved on the way (passing on « Sans
  // niveau » or « Autre ville » would classify the prospect): the choice is saved when
  // she leaves the cell or presses Entrée. A choice made with the mouse is saved at once.
  let keyedCell = null;               // the list she is driving with the keyboard
  const waitingCells = new WeakSet(); // lists whose keyboard choice is not saved yet
  function commitCell(cell) {
    if (!waitingCells.has(cell)) return;
    waitingCells.delete(cell);
    saveField(cell).catch(() => {});
  }
  async function saveFieldNow(input, typed, { undoing = false } = {}) {
    const id = input.dataset.id;
    const field = input.dataset.field;
    const lead = byId().get(id);
    if (!lead) return;
    const last = () => (savesWaiting.get(`${id}|${field}`) || 0) <= 1; // no newer choice is waiting for this cell
    const before = field === "phone" ? lead.phoneDisplay : String(lead[field] ?? "");
    const value = String(typed ?? "").trim();
    if (value === before || (field === "phone" && value.replace(/\D/g, "") === before.replace(/\D/g, ""))) return;
    if (field === "phone" && !value) { if (last()) input.value = before; toast("Le téléphone est obligatoire.", "error"); return; }
    setSaving(id, "saving");
    try {
      const res = await deskApi(`/leads/${encodeURIComponent(id)}`, { method: "PATCH", body: { [field]: value, rev: lead.rev } });
      if (res.removedId) { // her number was the one of a prospect already in the list: one file now
        dropLead(res.removedId); applyLead(res.lead);
        toast(res.info || "Même personne : les deux fiches sont réunies.");
        await load({ quiet: true });
        return;
      }
      // (a first number on a WhatsApp name is not undone: there is no number to go back to)
      if (!undoing && !(field === "phone" && !before)) { D.undo.push({ id, field, from: field === "phone" ? lead.phoneRaw || before : before, to: value }); if (D.undo.length > 30) D.undo.shift(); }
      applyLead(res.lead);
      setSaving(id, "saved");
      refreshRow(id, last() ? field : "");
      if (res.info) { toast(`${res.info}${res.lead.lost ? " « ↶ Annuler » le remet dans la liste." : ""}`); await load(); }
      const undoBtn = root()?.querySelector('[data-dk="undo"]');
      if (undoBtn) undoBtn.disabled = !D.undo.length;
    } catch (error) {
      if (last()) { input.value = before; markEmpty(input); }
      if (error.status === 409 && error.data?.conflict) { setSaving(id, "conflict"); toast(error.message, "error"); load({ quiet: true }); return; }
      if (error.status === 409 && error.data?.duplicates) {
        const owner = error.data.duplicates[0];
        setSaving(id, "error");
        toast(/même personne/.test(error.message) ? error.message : `Ce numéro existe déjà (${owner?.source || ""}, suivi par ${owner?.ownerName || "un autre agent"}).`, "error");
        return;
      }
      setSaving(id, "error");
      toast(error.message, "error");
    }
  }
  async function undoLast() {
    const last = D.undo.pop();
    if (!last) return;
    const lead = byId().get(last.id);
    if (!lead) return;
    if (last.kind === "close") { // a prospect classified by mistake: back to work
      try {
        let res = await deskApi(`/leads/${encodeURIComponent(last.id)}/action`, { method: "POST", body: { action: "reopen", rev: lead.rev } });
        if (last.dnc) res = await deskApi(`/leads/${encodeURIComponent(last.id)}`, { method: "PATCH", body: { doNotContact: false, rev: res.lead.rev } });
        applyLead(res.lead);
        toast("Annulé : le prospect est de nouveau dans votre liste ✓");
        if (D.drawerId === last.id) await openDrawer(last.id, { quiet: true });
      } catch (error) { toast(error.message, "error"); }
      await load();
      return;
    }
    const fake = { dataset: { id: last.id, field: last.field }, value: last.from };
    await saveField(fake, { undoing: true });
    toast(`Modification annulée (${FIELD_LABEL[last.field] || last.field}).`);
    render();
  }

  // ---------------------------------------------------------------- quick add
  let dupeTimer = null;
  // What is typed where the number goes is a WhatsApp name: letters, and not enough digits for a number.
  const isWaName = (typed) => String(typed || "").replace(/\D/g, "").length < 6 && /\p{L}{2}/u.test(String(typed || ""));
  function checkDupe(phone) {
    clearTimeout(dupeTimer);
    if (isWaName(phone)) { D.dupe = null; D.dupeFor = ""; renderDupe(); return; }
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 9) { if (D.dupe) { D.dupe = null; D.dupeFor = ""; renderDupe(); } return; }
    dupeTimer = setTimeout(async () => {
      try {
        const res = await deskApi(`/duplicates?phone=${encodeURIComponent(phone)}`);
        const blocking = res.duplicates.some((item) => item.kind === "lead");
        const info = { duplicates: res.duplicates, blocking, warning: res.check?.warning || res.check?.error || "" };
        D.dupe = res.duplicates.length || info.warning ? info : null;
        D.dupeFor = phone;
        renderDupe();
      } catch {}
    }, 300);
  }
  // Shows / hides the duplicate warning under the quick-add row without a full
  // render (the agent keeps typing in whichever cell she is in).
  function renderDupe() {
    const quick = root()?.querySelector("tr.dk-quick");
    if (!quick) return;
    quick.nextElementSibling?.classList.contains("dk-dupe-row") && quick.nextElementSibling.remove();
    const btn = quick.querySelector('[data-dk="quick-save"]');
    if (btn) btn.disabled = Boolean(D.dupe?.blocking && D.dupeFor === D.quick.phone);
    if (!D.dupe || D.dupeFor !== D.quick.phone) return;
    quick.insertAdjacentHTML("afterend", `<tr class="dk-dupe-row"><td colspan="${quick.children.length}">${dupeHtml(D.dupe)}</td></tr>`);
  }
  function focusQuick(field = "phone") {
    const el = root()?.querySelector(`[data-q="${field}"]`);
    el?.focus();
    return el;
  }
  function newRef() { return (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`); }
  async function quickSave() {
    const q = D.quick;
    if (!q.phone.trim()) { toast("Saisissez le téléphone.", "error"); focusQuick("phone"); return; }
    if (D.dupe?.blocking && D.dupeFor === q.phone) { toast("Ce numéro existe déjà : ouvrez la fiche existante.", "error"); return; }
    const needsForm = ["rdv", "callback", "not_interested"].includes(q.action);
    // Letters and no number: her WhatsApp name, until she gives her number.
    const asName = isWaName(q.phone);
    const body = { ...(asName ? { waName: q.phone.trim().replace(/^@\s*/, ""), name: q.name || q.phone.trim().replace(/^@\s*/, "") } : { phone: q.phone }), level: q.level, formation: q.formation, city: q.city, channel: q.channel || (asName ? "WhatsApp" : ""), clientRef: q.ref || (q.ref = newRef()), confirmStudent: true };
    if (!asName) body.name = q.name;
    if (q.action && !needsForm) {
      body.action = q.action;
      if (q.action === "low_level") { body.action = "not_qualified"; body.actionPayload = { qualification: "niveau" }; }
    }
    const btn = root()?.querySelector('[data-dk="quick-save"]');
    if (btn) btn.disabled = true;
    try {
      const res = await deskApi("/leads", { method: "POST", body });
      applyLead(res.lead);
      D.quick = { phone: "", name: "", level: "", formation: "", city: "", action: "", channel: q.channel };
      D.dupe = null; D.dupeFor = "";
      toast(res.info || (res.replay ? "Déjà enregistré ✓" : "Prospect ajouté ✓"));
      await load({ quiet: false });
      if (needsForm) openPop(res.lead.id, q.action);
      else focusQuick("phone");
      if (res.suggestion) showSuggestion(res.lead.id, res.suggestion);
    } catch (error) {
      if (error.status === 409 && error.data?.duplicates) { D.dupe = { duplicates: error.data.duplicates, blocking: !error.data.student }; D.dupeFor = q.phone; renderDupe(); }
      else toast(error.message, "error");
      if (btn) btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------- status popover
  function openPop(leadId, step = "pick", anchor = null, extra = {}) {
    const rect = anchor?.getBoundingClientRect?.() || null;
    D.pop = { leadId, step, rect: rect ? { top: rect.top, left: rect.left, bottom: rect.bottom, right: rect.right } : null, day: "", time: "", error: "", conflict: null, busy: false, ...extra };
    render();
    root()?.querySelector(".dk-pop.dk-win")?.classList.add("is-enter"); // once: a refresh of the screen does not replay it
    setTimeout(() => root()?.querySelector(".dk-pop [autofocus]")?.focus(), 30);
  }
  function closePop() { D.pop = null; render(); }
  function positionPop() {
    const pop = root()?.querySelector(".dk-pop");
    if (!pop) return;
    if (pop.classList.contains("dk-win")) { if (window.innerWidth < 760) pop.classList.add("is-sheet"); return; } // centred by the stylesheet
    if (window.innerWidth < 760 || !D.pop.rect) { pop.classList.add("is-sheet"); return; }
    const r = D.pop.rect;
    const width = pop.offsetWidth;
    const height = pop.offsetHeight;
    let top = r.bottom + 6;
    if (top + height > window.innerHeight - 10) top = Math.max(10, r.top - height - 6);
    let left = Math.min(r.left, window.innerWidth - width - 12);
    pop.style.top = `${Math.max(10, top)}px`;
    pop.style.left = `${Math.max(10, left)}px`;
  }
  const pickButton = ([key, label, tone, keyHint, hint]) => `<button type="button" class="dk-pick is-${tone}" data-dk-pick="${key}" title="${esc(`${label} : ${hint} (touche ${keyHint.toUpperCase()})`)}"><span class="dk-pick-ico">${ICON[PICK_ICON[key]]}</span><b>${label}</b><small>${hint}</small><kbd title="Raccourci clavier">${keyHint.toUpperCase()}</kbd></button>`;
  // The agents' own statuses (CMCG Agent app): a label + an optional follow-up.
  function minePicks() {
    const mine = D.data.config.customStatuses || [];
    if (!mine.length && !window.deskStatuses) return "";
    const follow = (item) => (item.days ? `Relance dans ${item.days} j` : "Sans relance");
    const buttons = mine.map((item) => `<button type="button" class="dk-pick is-teal" data-dk-custom="${esc(item.id)}" title="${esc(`${item.label} : ${follow(item).toLowerCase()}`)}"><span class="dk-pick-ico">${ICON.tag}</span><b>${esc(item.label)}</b><small>${follow(item)}</small></button>`).join("");
    const add = window.deskStatuses ? `<button type="button" class="dk-pick is-add" data-dk-statuses><span class="dk-pick-ico">${ICON.note}</span><b>${mine.length ? "Modifier" : "Nouveau statut"}</b><small>${mine.length ? "Ajouter, renommer, retirer" : "Créer votre statut"}</small></button>` : "";
    return `<div class="dk-picks-out dk-picks-mine"><h5>Mes statuts <small>reste dans votre liste</small></h5><div class="dk-picks is-out is-mine${mine.length > 6 ? " is-dense" : ""}">${buttons}${add}</div></div>`;
  }
  // What the window « Ses numéros » will do, in one line.
  const phonesSay = (ph) => (ph.two.trim()
    ? `WhatsApp (appel, messages, discussion) : n° ${ph.wa}. Appel normal (carte SIM) : n° ${ph.call}.`
    : "Un seul numéro : il sert à WhatsApp et aux appels.");
  function keepPhonesTyped() {
    if (D.pop?.step !== "phones" || !D.pop.ph) return;
    root()?.querySelectorAll("[data-dk-ph]").forEach((input) => { D.pop.ph[input.dataset.dkPh === "2" ? "two" : "one"] = input.value; });
    if (!D.pop.ph.two.trim()) { D.pop.ph.wa = 1; D.pop.ph.call = 1; }
  }
  async function savePhones() {
    const lead = byId().get(D.pop?.leadId);
    if (!lead || D.pop.busy) return;
    keepPhonesTyped();
    const ph = D.pop.ph;
    const digits = (text) => String(text || "").replace(/\D/g, "");
    if (!ph.one.trim()) { D.pop.error = lead.phone ? "Le premier numéro est obligatoire." : "Saisissez son numéro."; render(); return; }
    const body = { rev: lead.rev, phone2: ph.two.trim(), phoneUse: ph.two.trim() ? { wa: ph.wa, call: ph.call } : {} };
    if (digits(ph.one) !== digits(lead.phoneDisplay)) body.phone = ph.one.trim();
    D.pop.busy = true;
    try {
      const res = await deskApi(`/leads/${encodeURIComponent(lead.id)}`, { method: "PATCH", body });
      if (res.removedId) dropLead(res.removedId);
      applyLead(res.lead);
      D.pop = null;
      toast(res.removedId ? res.info || "Même personne : les deux fiches sont réunies." : "Numéros enregistrés ✓");
      await load({ quiet: true });
    } catch (error) {
      if (!D.pop) { toast(error.message, "error"); return; }
      D.pop.busy = false;
      D.pop.error = error.status === 409 && error.data?.duplicates && !/même personne/.test(error.message) ? `Ce numéro existe déjà (suivi par ${error.data.duplicates[0]?.ownerName || "un autre agent"}).` : error.message;
      render();
    }
  }
  function popHtml() {
    const lead = byId().get(D.pop.leadId);
    if (!lead) return "";
    const step = D.pop.step;
    const title = `<div class="dk-pop-head">${avatar(lead, "is-big")}<div class="dk-pop-who"><strong${lead.name ? " data-ar-keep" : ""}>${esc(lead.name || phoneText(lead))}</strong><small>${esc([lead.name ? phoneText(lead) : "", lead.formation, lead.city].filter(Boolean).join(" · "))}</small></div><span class="dk-pop-now">Statut actuel ${chip(lead)}</span>${waOpen(lead)}<button type="button" class="dk-icon-btn" data-dk="pop-close" aria-label="Fermer">${ICON.close}</button></div>`;
    const head = STEP_HEAD[step] ? `<div class="dk-step-head is-${STEP_HEAD[step][1]}"><span class="dk-pick-ico">${ICON[STEP_HEAD[step][0]]}</span><b>${STEP_HEAD[step][2]}</b></div>` : "";
    const err = D.pop.error ? `<p class="dk-pop-err">${esc(D.pop.error)}</p>` : "";
    const back = `<button type="button" class="dk-link" data-dk-step="pick">← Autre statut</button>`;
    if (lead.inbox && ["pick", "quick"].includes(step)) D.pop.inboxAt = lead.inbox.at; // her message is on the screen: noting the status closes it too
    let body = "";
    if (step === "pick") {
      const fromWa = D.pop.from === "whatsapp";
      const suggestIntro = fromWa && (lead.status === "new" || (lead.status === "no_answer" && !lead.intro));
      // The intro is a first step: offered only while nobody has reached the prospect.
      const picks = PICKS.filter((pick) => pick[0] !== "wa_intro" || ["new", "no_answer"].includes(lead.status));
      body = `${callBar(lead)}${lead.inbox ? saidBar(lead) : `<p class="dk-pop-q">${fromWa ? `<span class="dk-pop-back">${ICON.wa} De retour de WhatsApp</span>` : ""}Que s'est-il passé avec ${esc(lead.name ? lead.name.split(/\s+/)[0] : "ce prospect")} ?</p>`}
        <div class="dk-picks${picks.length === 5 ? " is-five" : picks.length > 6 ? " is-many" : ""}">${picks.map((pick) => (pick[0] === "wa_intro" && suggestIntro ? pickButton(pick).replace('class="dk-pick ', 'class="dk-pick is-suggested ') : pickButton(pick))).join("")}</div>
        <div class="dk-picks-out"><h5>Ne se qualifie pas <small>sort de votre liste de travail</small></h5><div class="dk-picks is-out">${OUT_PICKS.map(pickButton).join("")}</div></div>
        ${minePicks()}
        <div class="dk-picks-more"><span>Autres :</span>${MORE.map(([key, label]) => `<button type="button" class="dk-pick-mini" data-dk-pick="${key}">${ICON[PICK_ICON[key]]}${label}</button>`).join("")}<button type="button" class="dk-pop-same dk-pop-skip" data-dk="pop-close" title="Ferme cette fenêtre : le statut reste comme il est, rien n'est noté">${ICON.check}<span>Rien n'a changé</span><kbd>Échap</kbd></button></div>`;
    } else if (step === "rdv") {
      const cfg = D.data.config;
      const day = D.pop.day || (activeAppt(lead.id)?.local.slice(0, 10)) || today();
      const taken = slotLoad(day);
      const nowLocal = casaLocal(Date.now());
      // The formation first: the RDV is for it, and so is the message that leaves.
      const formation = rdvFormation(lead);
      const forms = formationNames();
      if (formation && !forms.some((name) => foldText(name) === foldText(formation))) forms.push(formation);
      body = `<div class="dk-rdv-grid"><div class="dk-rdv-when">${activeAppt(lead.id) ? `<p class="dk-pop-sub">RDV actuel : <b>${esc(whenLabel(activeAppt(lead.id).local, { local: true }))}</b>. Choisissez la nouvelle date.</p>` : ""}
        <h5><i>1</i>La formation${formation ? "" : `<small class="dk-rdv-need">à choisir</small>`}</h5>
        <div class="dk-days dk-rdv-forms${formation ? "" : " is-needed"}" role="group" aria-label="Formation qui l'intéresse">${forms.map((name) => `<button type="button" class="${foldText(name) === foldText(formation) ? "is-active" : ""}" data-dk-rdv-form="${esc(name)}" aria-pressed="${foldText(name) === foldText(formation)}">${esc(name)}</button>`).join("") || `<span class="dk-muted">Aucune formation dans la liste : ajoutez-en une avec le crayon à côté de « Formation ».</span>`}</div>
        <h5><i>2</i>Le jour</h5>
        <div class="dk-days">${[0, 1, 2, 3, 4, 5, 6].map((n) => addDays(today(), n)).filter((d) => !cfg.hours.closedDays.includes(["sun", "mon", "tue", "wed", "thu", "fri", "sat"][new Date(`${d}T12:00:00Z`).getUTCDay()])).map((d) => `<button type="button" class="${d === day ? "is-active" : ""}" data-dk-day="${d}">${esc(dayLabel(d))}</button>`).join("")}<label class="dk-day-pick"><span class="sr-only">Autre date</span><input type="date" data-dk-daypick min="${today()}" value="${day}" /></label></div>
        <h5><i>3</i>L'heure</h5>
        <div class="dk-slots">${slotsOf(cfg.hours).map((time) => {
          const local = `${day}T${time}`;
          const count = taken[time] || 0;
          const full = count >= cfg.slotCapacity;
          const past = local < nowLocal;
          return `<button type="button" class="${D.pop.time === time ? "is-active" : ""}${full ? " is-full" : ""}" data-dk-time="${time}" ${past ? "disabled" : ""} title="${count}/${cfg.slotCapacity} RDV">${time}${count ? `<i>${count}/${cfg.slotCapacity}</i>` : ""}</button>`;
        }).join("")}</div></div><div class="dk-rdv-side">
        <div class="dk-rdv-ticket${D.pop.time ? " is-ready" : ""}"><span class="dk-pick-ico">${ICON.cal}</span><div><small>RDV au centre${formation ? ` · ${esc(formation)}` : ""}</small><b>${esc(dayLabel(day, true))}</b><em>${D.pop.time ? esc(D.pop.time.replace(":", "h")) : "Choisissez l'heure"}</em></div></div>
        ${sup() ? `<label class="dk-field"><span>Agent</span><select data-dk-pop-agent>${D.data.agents.map((agent) => `<option value="${esc(agent.id)}" ${agent.id === (D.pop.agentId || lead.agentId) ? "selected" : ""}>${esc(agent.name)}</option>`).join("")}</select></label>` : ""}
        <label class="dk-field"><span>Note (facultatif)</span><input data-dk-pop-note maxlength="300" value="${esc(D.pop.note || "")}" placeholder="ex. vient avec sa sœur" /></label>
        ${rdvSendHtml(lead, day)}
        ${D.pop.conflict ? `<div class="dk-pop-warn">${esc(D.pop.conflict)}<button type="button" class="dk-btn is-warn" data-dk="rdv-force">Confirmer quand même</button></div>` : ""}</div></div>
        <div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-primary is-big" data-dk="rdv-save" ${D.pop.time && formation ? "" : "disabled"} title="${formation ? "" : "Choisissez d'abord la formation"}">${formation || !forms.length ? `Fixer le RDV${D.pop.time ? ` · ${esc(dayLabel(day))} ${D.pop.time}` : ""}` : "Choisissez la formation"}</button></div>`;
    } else if (step === "callback") {
      body = `<p class="dk-pop-sub">Quand faut-il rappeler ?</p>
        <div class="dk-presets">
          <button type="button" data-dk-cb="30m"><b>Dans 30 minutes</b></button>
          <button type="button" data-dk-cb="afternoon"><b>Cet après-midi</b><small>${esc(D.data.config.presets.afternoon)}</small></button>
          <button type="button" data-dk-cb="tomorrow"><b>Demain</b><small>${esc(D.data.config.presets.tomorrow)}</small></button>
          <button type="button" data-dk-cb="unscheduled"><b>Date à préciser</b><small>file « sans date »</small></button>
        </div>
        <div class="dk-custom"><span>Choisir :</span><input type="date" data-dk-cb-day min="${today()}" value="${today()}" /><input type="time" data-dk-cb-time step="300" /><button type="button" class="dk-btn" data-dk-cb="custom">OK</button></div>
        <label class="dk-field"><span>Note (facultatif)</span><input data-dk-pop-note maxlength="300" placeholder="ex. après 18 h, demande les horaires" /></label>
        <label class="dk-check"><input type="checkbox" data-dk-cb-talked checked /> J'ai parlé à la personne (elle demande un rappel)</label>
        <div class="dk-pop-foot">${back}</div>`;
    } else if (step === "not_interested") {
      body = `<p class="dk-pop-sub">Raison (facultatif)</p><div class="dk-reasons">${D.data.config.lostReasons.map((reason) => `<button type="button" class="${D.pop.reason === reason ? "is-active" : ""}" data-dk-reason="${esc(reason)}">${esc(reason)}</button>`).join("")}</div>
        <label class="dk-check"><input type="checkbox" data-dk-dnc /> Il demande de ne plus être contacté</label>
        <label class="dk-field"><span>Note</span><input data-dk-pop-note maxlength="300" /></label>
        <div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-primary" data-dk="ni-save">Enregistrer</button></div>`;
    } else if (step === "other_city") {
      const zone = D.data.config.cities.slice(0, -1).join(", ") || "Tanger";
      body = `<p class="dk-pop-sub">${esc(lead.name ? lead.name.split(/\s+/)[0] : "Le prospect")} n'habite pas à ${esc(zone)} ? Le prospect sera classé <b>hors zone</b> (non qualifié) et sortira de votre liste de travail.</p>
        <p class="dk-muted">Une formation ouverte à toutes les villes (réglages) garde le prospect actif.</p>
        <div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-primary is-big" data-dk="city-save" autofocus>Autre ville : hors zone</button></div>`;
    } else if (step === "low_level") {
      body = `<p class="dk-pop-sub">Le niveau d'études ne suffit pas pour la formation ? Le prospect sera classé non qualifié (niveau insuffisant) et sortira de votre liste de travail.</p>
        <label class="dk-field"><span>Précision (selon ses réponses, jamais une supposition)</span><input data-dk-pop-note maxlength="200" placeholder="ex. niveau collège" /></label>
        <div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-primary is-big" data-dk="level-save">Pas le niveau</button></div>`;
    } else if (step === "visited") {
      body = `<p class="dk-pop-sub">${esc(lead.name ? lead.name.split(/\s+/)[0] : "Le prospect")} est venu au centre ? La visite sera notée : <b>venu, pas encore inscrit</b>.${activeAppt(lead.id) ? ` Son RDV du ${esc(whenLabel(activeAppt(lead.id).local, { local: true }))} passe à « visite effectuée ».` : ""}</p>
        <label class="dk-field"><span>Note (facultatif)</span><input data-dk-pop-note maxlength="300" placeholder="ex. veut réfléchir, revient samedi" /></label>
        <div class="dk-pop-foot"><button type="button" class="dk-link" data-dk="pop-close">Annuler</button><button type="button" class="dk-btn is-primary is-big" data-dk="visit-save">Oui, venu au centre</button></div>`;
    } else if (step === "ad_mistake") {
      body = `<p class="dk-pop-sub">La personne dit avoir touché la publicité <b>sans le vouloir</b> ? Le prospect sera classé non qualifié (clic par erreur) et sortira de votre liste de travail.</p>
        <label class="dk-field"><span>Note (facultatif)</span><input data-dk-pop-note maxlength="300" placeholder="ex. voulait fermer la publicité" /></label>
        <div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-primary is-big" data-dk="mistake-save">Clic par erreur</button></div>`;
    } else if (step === "not_qualified") {
      body = `<div class="dk-reasons">${[["mauvais_profil", "Mauvais profil"], ["mauvaise_formation", "Mauvaise formation"], ["autre", "Autre raison"]].map(([key, label]) => `<button type="button" class="${D.pop.qual === key ? "is-active" : ""}" data-dk-qual="${key}">${label}</button>`).join("")}</div>
        <label class="dk-field"><span>Précision (selon ses réponses, jamais une supposition)</span><input data-dk-pop-note maxlength="200" /></label>
        <div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-primary" data-dk="nq-save" ${D.pop.qual ? "" : "disabled"}>Enregistrer</button></div>`;
    } else if (step === "registered") {
      body = `<p class="dk-pop-sub">La personne est venue au centre et s'est inscrite ? L'inscription sera <b>à vérifier</b> : le responsable la relie à la fiche étudiant et au paiement (Groupes &amp; paiements). Elle ne compte pas comme encaissée avant.</p>
        <label class="dk-field"><span>Note (groupe, montant annoncé…)</span><input data-dk-pop-note maxlength="300" autofocus /></label>
        <div class="dk-pop-foot"><button type="button" class="dk-link" data-dk="pop-close">Annuler</button><button type="button" class="dk-btn is-good is-big" data-dk="reg-save">Signaler l'inscription</button></div>`;
    } else if (step === "note") {
      body = `<label class="dk-field"><span>Note</span><textarea data-dk-pop-note rows="3" maxlength="1000" autofocus></textarea></label><div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-primary" data-dk="note-save">Enregistrer la note</button></div>`;
    } else if (step === "phones") {
      // Two numbers at most. Each use (WhatsApp, normal call) goes to one number: a click moves it.
      const ph = D.pop.ph || (D.pop.ph = { one: lead.phoneDisplay, two: lead.phone2Display, wa: lead.phone2 && waNo(lead) === lead.phone2 ? 2 : 1, call: lead.phone2 && callNo(lead) === lead.phone2 ? 2 : 1 });
      const row = (n, value, hint) => `<div class="dk-phone-row"><span class="dk-phone-n">N° ${n}</span>
          <input class="dk-in" data-dk-ph="${n}" type="tel" inputmode="tel" autocomplete="off" maxlength="24" placeholder="${esc(hint)}" value="${esc(value)}" aria-label="Numéro ${n}" ${n === (lead.phone ? 2 : 1) ? "autofocus" : ""}/>
          <div class="dk-phone-use" role="group" aria-label="Le numéro ${n} sert à">
            <button type="button" class="dk-use is-wa${ph.wa === n ? " is-active" : ""}" data-dk-use="wa:${n}" aria-pressed="${ph.wa === n}" ${n === 2 && !ph.two.trim() ? "disabled" : ""}>${ICON.wa}<span>WhatsApp</span></button>
            <button type="button" class="dk-use is-call${ph.call === n ? " is-active" : ""}" data-dk-use="call:${n}" aria-pressed="${ph.call === n}" ${n === 2 && !ph.two.trim() ? "disabled" : ""}>${ICON.call}<span>Appel normal</span></button>
          </div></div>`;
      body = `<p class="dk-pop-sub">Un numéro pour WhatsApp et un autre pour les appels ? Cliquez sur ce à quoi sert chaque numéro : l'application appelle et écrit au bon.</p>
        <div class="dk-phones">${row(1, ph.one, noNumber(lead) && lead.waName ? `@ ${lead.waName} : son numéro ?` : "06 …")}${row(2, ph.two, "2ᵉ numéro (facultatif)")}</div>
        <p class="dk-muted dk-phones-say" data-dk-phones-say>${esc(phonesSay(ph))}</p>
        <div class="dk-pop-foot"><button type="button" class="dk-link" data-dk="pop-close">Annuler</button><button type="button" class="dk-btn is-primary is-big" data-dk="phones-save">Enregistrer</button></div>`;
    } else if (step === "wrong_number") {
      body = `<p class="dk-pop-sub">Le numéro ne correspond pas à cette personne ? Le prospect sera clôturé.</p><div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-bad" data-dk="wrong-save">Numéro incorrect</button></div>`;
    } else if (step === "quick") {
      body = quickHtml(lead);
    } else if (step === "rdv_send") {
      const message = D.pop.pick?.message || rdvMessage();
      const appt = activeAppt(lead.id);
      const auto = typeof window.deskWaSend === "function";
      body = `<p class="dk-pop-sub">RDV fixé${appt ? ` : <b>${esc(whenLabel(appt.local, { local: true }))}</b>` : ""} ✓</p>
        ${D.pop.info ? `<p class="dk-pop-warn">${esc(D.pop.info)}</p>` : `<p class="dk-pop-sub">Envoyez le message au prospect : date, heure, adresse et itinéraire.</p>`}
        <div class="dk-pop-foot"><button type="button" class="dk-link" data-dk="pop-close">Plus tard</button><span class="dk-foot-acts">${message ? msgLink(lead, message, { cls: auto ? "dk-btn" : "dk-btn is-msg", link: true, label: auto ? "Ouvrir WhatsApp sur ce PC" : null }) : ""}${auto && message ? `<button type="button" class="dk-btn is-msg" data-dk="rdv-resend">${ICON.send} Réessayer${byPhone() ? " par le téléphone" : ""}</button>` : ""}</span></div>`;
    } else if (step === "rdv_reason") {
      const why = D.pop.why || {};
      const was = why.appointment?.local ? whenLabel(why.appointment.local, { local: true }) : "";
      const effect = why.effect === "move"
        ? `Le RDV du <b>${esc(was)}</b> sera reporté${why.to ? ` au <b>${esc(whenLabel(why.to, { local: true }))}</b>` : ""}.`
        : why.effect === "early" ? `Le RDV est prévu le <b>${esc(was)}</b>. Vous notez que la personne est déjà venue au centre.`
        : why.effect === "close" ? `Le prospect sera classé${why.label ? ` « ${esc(why.label)} »` : ""} et son RDV du <b>${esc(was)}</b> sera annulé.`
          : `Le RDV du <b>${esc(was)}</b> sera annulé.`;
      const admin = D.data.config.adminName;
      body = `<div class="dk-why-alert"><span class="dk-pick-ico">${ICON.alarm}</span><div><b>Ce RDV est déjà enregistré.</b><p>${admin ? `${esc(admin)} (administrateur)` : "L'administrateur"} voit chaque RDV annulé ou modifié, avec votre explication.</p></div></div>
        <p class="dk-pop-sub">${effect}</p>
        <div class="dk-reasons">${(why.effect === "move" ? WHY_MOVE : why.effect === "early" ? WHY_EARLY : why.effect === "close" ? WHY_CLOSE : WHY_CANCEL).map((text) => `<button type="button" data-dk-why="${esc(text)}">${esc(text)}</button>`).join("")}</div>
        <label class="dk-field"><span>Pourquoi ? (obligatoire)</span><textarea data-dk-why-text rows="2" maxlength="300" placeholder="Écrivez ce qui s'est passé">${esc(D.pop.whyText || "")}</textarea></label>
        <div class="dk-pop-foot"><button type="button" class="dk-link" data-dk="pop-close">← Ne rien changer</button><button type="button" class="dk-btn is-bad is-big" data-dk="why-save" ${whyOk(D.pop.whyText) ? "" : "disabled"}>${why.effect === "early" ? "Oui, elle est déjà venue" : `Oui, ${why.effect === "move" ? "reporter" : "annuler"} le RDV`}</button></div>`;
    } else if (step === "suggest") {
      body = `<p class="dk-pop-sub">${esc(D.pop.info || "Appel noté.")}</p><p>${esc(D.pop.suggestion?.label || "")} <small class="dk-muted">(${esc(whenLabel(D.pop.suggestion?.at || "", { local: true }))})</small></p>
        <div class="dk-pop-foot"><button type="button" class="dk-link" data-dk="pop-close">Non merci</button><button type="button" class="dk-btn is-primary" data-dk="suggest-yes">Programmer ce rappel</button></div>`;
    }
    return `<div class="dk-pop-scrim" data-dk="pop-close"></div><div class="dk-pop dk-win is-step-${esc(step)}" role="dialog" aria-modal="true" aria-label="Statut">${title}<div class="dk-win-body">${head}${err}${body}</div></div>`;
  }
  // A little party when an RDV is fixed: confetti, the date, and where the agent stands
  // (RDV fixed today, goal of the week). It lives outside the Desk, so a refresh of the
  // screen does not cut it, and goes away by itself. Returns how long to let it be seen.
  function celebrate(leadId) {
    const lead = byId().get(leadId);
    const appt = activeAppt(leadId);
    if (!lead || !appt) return 0;
    const calm = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
    document.querySelector(".dk-party")?.remove();
    const day = today();
    const todayCount = D.data.appointments.filter((item) => item.createdAt && casaLocal(item.createdAt).slice(0, 10) === day && item.agentId === appt.agentId && !["annule", "reporte"].includes(item.status)).length;
    const week = D.data.stats?.progress?.weeklyRdv;
    const rank = todayCount <= 1 ? "Premier RDV de la journée" : `${todayCount}ᵉ RDV aujourd'hui`;
    const colours = window.CMCGTheme?.get() === "cmcg"
      ? ["#0f8a44", "#34b36a", "#6cc48f", "#e6883d", "#0d7d3e", "#27387f", "#fbbf24"]
      : ["#f472b6", "#db2777", "#7dd3fc", "#38bdf8", "#fbbf24", "#a78bfa", "#34d399"];
    const rnd = (min, max) => min + Math.random() * (max - min);
    const bits = calm ? "" : Array.from({ length: 110 }, (_, i) => `<i style="--x:${rnd(0, 100).toFixed(1)}vw;--s:${rnd(-14, 14).toFixed(1)}vw;--r:${Math.round(rnd(-900, 900))}deg;--t:${Math.round(rnd(1500, 2600))}ms;--d:${Math.round(rnd(0, 500))}ms;width:${Math.round(rnd(7, 13))}px;height:${Math.round(rnd(9, 18))}px;background:${colours[i % colours.length]};border-radius:${i % 4 === 0 ? "50%" : "2px"}"></i>`).join("");
    const party = document.createElement("div");
    party.className = "dk-party";
    party.setAttribute("role", "status");
    party.setAttribute("dir", "ltr"); // the CRM page itself may be right-to-left
    party.setAttribute("lang", "fr");
    party.innerHTML = `<div class="dk-party-bits" aria-hidden="true">${bits}</div><div class="dk-party-card"><div class="dk-party-emoji" aria-hidden="true">🎉</div><b>RDV fixé !</b><span>${lead.name ? asWritten(lead.name) : esc(phoneText(lead))} · ${esc(whenLabel(appt.local, { local: true }))}</span><small>${esc(rank)}${todayCount >= 3 ? " 🔥" : ""}</small>${week && week.target ? `<div class="dk-party-goal"><div><i style="width:${Math.min(100, Math.round((week.value / week.target) * 100))}%"></i></div><em>${week.value} / ${week.target} RDV cette semaine${week.value >= week.target ? " · objectif atteint ⭐" : ""}</em></div>` : ""}</div>`;
    document.body.appendChild(party);
    const close = () => party.remove();
    party.addEventListener("click", close);
    setTimeout(() => party.classList.add("is-out"), calm ? 1500 : 2500);
    setTimeout(close, calm ? 1900 : 2900);
    return calm ? 900 : 1900;
  }
  function slotLoad(day) {
    const out = {};
    const add = (local) => { if (local?.slice(0, 10) === day) { const time = local.slice(11, 16); out[time] = (out[time] || 0) + 1; } };
    D.data.appointments.filter((appt) => ["fixe", "a_confirmer", "confirme"].includes(appt.status) && appt.leadId !== D.pop?.leadId).forEach((appt) => add(appt.local));
    D.data.busy.forEach((item) => add(item.local));
    return out;
  }
  async function runAction(leadId, payload, { keepOpen = false } = {}) {
    const lead = byId().get(leadId);
    if (!lead || D.pop?.busy) return null;
    if (D.pop) D.pop.busy = true;
    try {
      const res = await deskApi(`/leads/${encodeURIComponent(leadId)}/action`, { method: "POST", body: { ...payload, inboxAt: D.pop?.leadId === leadId ? D.pop.inboxAt || "" : "", rev: lead.rev } });
      const closed = !lead.lost && res.lead.lost;
      if (closed) { D.undo.push({ id: leadId, kind: "close", dnc: !lead.doNotContact && res.lead.doNotContact }); if (D.undo.length > 30) D.undo.shift(); }
      applyLead(res.lead);
      if (res.suggestion) {
        D.pop = { leadId, step: "suggest", suggestion: res.suggestion, info: payload.action === "bv" ? "BV noté : le prospect garde son statut." : "Appel noté.", rect: D.pop?.rect || null };
      } else if (!keepOpen) {
        D.pop = null;
      }
      toast(res.info || (closed ? `${statusLabel(res.lead)} : prospect classé${focusOn() ? ", il sort de votre liste" : ""}. « ↶ Annuler » le remet.` : "Enregistré ✓"));
      if (D.drawerId === leadId) await openDrawer(leadId, { quiet: true });
      await load();
      return res;
    } catch (error) {
      if (error.data?.needReason) {
        askRdvReason(leadId, error, (rdvReason) => runAction(leadId, { ...payload, rdvReason }, { keepOpen }), { label: CLOSE_LABEL[payload.action] || "" });
        return null;
      }
      if (D.pop) {
        D.pop.busy = false;
        if (error.status === 409 && error.data?.canForce) { D.pop.conflict = error.message; render(); return null; }
        D.pop.error = error.message;
        render();
      } else {
        toast(error.message, "error");
      }
      if (error.status === 409 && error.data?.conflict) load({ quiet: true });
      return null;
    }
  }
  // ---------------------------------------------------------------- RDV already fixed: why?
  // The server never cancels or moves an RDV already fixed without a reason (desk.js
  // rdvChangeGuard), whatever button was used. The window then says so, warns that
  // the admin sees it, asks why, and sends the same request again with the reason.
  const WHY_MOVE = ["La personne a demandé une autre date", "La personne a un empêchement", "Erreur de saisie"];
  const WHY_CANCEL = ["La personne a annulé", "La personne ne répond plus", "Erreur de saisie"];
  const WHY_EARLY = ["La personne est venue plus tôt que prévu", "Erreur sur la date du RDV"];
  const WHY_CLOSE = ["La personne ne veut plus venir", "La personne ne répond plus", "Erreur de saisie"];
  const CLOSE_LABEL = { not_interested: "Pas intéressé", wrong_number: "Numéro incorrect", not_qualified: "Non qualifié", ad_mistake: "Clic par erreur", other_city: "Autre ville" };
  const whyOk = (text) => { const letters = String(text || "").toLocaleLowerCase("fr").replace(/[^\p{L}\p{N}]/gu, ""); return letters.length >= 6 && new Set(letters).size >= 3; };
  function askRdvReason(leadId, error, retry, extra = {}) {
    const again = D.pop?.step === "rdv_reason";
    D.pop = {
      leadId, step: "rdv_reason", rect: null, conflict: null, busy: false, retry,
      whyText: again ? D.pop.whyText : "", error: again ? "Écrivez une vraie explication, en quelques mots." : "",
      why: { effect: error.data.effect, appointment: error.data.appointment, ...extra },
    };
    render();
    root()?.querySelector(".dk-pop.dk-win")?.classList.add("is-enter");
    setTimeout(() => root()?.querySelector("[data-dk-why-text]")?.focus(), 30);
  }
  // A request sent outside the status window (RDV buttons, « Ne plus contacter »).
  async function withRdvReason(leadId, send, done, extra) {
    const attempt = async (reason) => {
      const asking = D.pop?.step === "rdv_reason";
      if (asking) { if (D.pop.busy) return; D.pop.busy = true; }
      try {
        const res = await send(reason);
        if (asking) D.pop = null;
        await done(res, reason);
      } catch (error) {
        if (error.data?.needReason) { askRdvReason(leadId, error, attempt, extra); return; }
        if (error.status === 409 && error.data?.conflict) load({ quiet: true });
        if (!asking) throw error;
        if (D.pop) { D.pop.busy = false; D.pop.error = error.message; render(); } else toast(error.message, "error");
      }
    };
    await attempt("");
  }
  function showSuggestion(leadId, suggestion) {
    D.pop = { leadId, step: "suggest", suggestion, info: "Appel noté.", rect: null };
    render();
  }
  const popNote = () => root()?.querySelector("[data-dk-pop-note]")?.value || "";

  // ---------------------------------------------------------------- drawer (fiche + historique)
  async function openDrawer(leadId, { quiet = false } = {}) {
    D.drawerId = leadId;
    if (!quiet) { D.drawer = { loading: true }; render(); }
    try {
      D.drawer = await deskApi(`/leads/${encodeURIComponent(leadId)}`);
      applyLead(D.drawer.lead);
    } catch (error) {
      D.drawer = null;
      D.drawerId = "";
      toast(error.message, "error");
    }
    render();
  }
  function closeDrawer() { D.drawer = null; D.drawerId = ""; render(); }
  function eventText(item) {
    const v = D.data.vocab;
    switch (item.type) {
      case "attempt": return item.outcome === "wa_intro" ? "Intro envoyée sur WhatsApp (déclaré par l'agent) : attend sa réponse" : `Appel : ${v.outcomes[item.outcome] || item.outcome}`;
      case "tap":
        if (item.template === "position") return "Localisation actuelle envoyée dans WhatsApp par le téléphone (application)";
        if (item.template === "vocal") return "Message vocal enregistré et envoyé dans WhatsApp par le téléphone (application)";
        if (item.template === "file") return `Fichier « ${item.label || "fichier"} » préparé pour WhatsApp (envoi par l'agent, non confirmé)`;
        if (item.template && item.auto) return `Message « ${item.label || item.template} » envoyé dans WhatsApp par ${item.via === "phone" ? "le téléphone" : "l'application"} (${[item.auto.text ? "texte" : "", item.auto.files ? `${item.auto.files} fichier(s)${item.auto.filesSeen ? "" : ", à vérifier"}` : ""].filter(Boolean).join(" + ")})`;
        if (item.template) return `Message « ${item.label || item.template} » ouvert dans WhatsApp (envoi par l'agent, non confirmé)`;
        if (item.via === "whatsapp") return "Appel WhatsApp lancé depuis le CRM (résultat non confirmé)";
        if (item.via === "dialled") return "Appel passé sur le téléphone (lu dans sa liste d'appels, résultat non confirmé)";
        if (item.via === "qr") return "Numéro affiché en QR code pour appeler depuis le téléphone (résultat non confirmé)";
        return item.channel === "whatsapp" ? "WhatsApp ouvert depuis le CRM (aucun message confirmé)" : "Appel lancé depuis le CRM (résultat non confirmé)";
      case "callback_scheduled": return item.unscheduled ? "Rappel à programmer (date à préciser)" : `Rappel programmé pour ${whenLabel(item.dueAt)}`;
      case "rdv_booked": return `RDV fixé : ${whenLabel(item.startAt)}${item.forced ? " (créneau chargé, confirmé)" : ""}`;
      case "rdv_rescheduled": return `RDV reporté : ${whenLabel(item.from)} → ${whenLabel(item.startAt)}`;
      case "rdv_cancelled": return `RDV du ${whenLabel(item.startAt)} annulé${item.via && item.via !== "cancel" ? ` (prospect classé : ${item.via})` : ""}`;
      case "rdv_no_show": return `Non présenté au RDV du ${whenLabel(item.startAt)} : relance créée`;
      case "rdv_attended": return `Visite effectuée (RDV du ${whenLabel(item.startAt)})${item.early ? " : notée avant le jour du RDV" : ""}`;
      case "qualification": return `Qualification : ${v.qualifications[item.to] || item.to}${item.reason ? ` (${item.reason})` : ""}`;
      case "edited": return `${FIELD_LABEL[item.field] || item.field} modifié${item.to ? ` : ${item.from ? `${item.from} → ` : ""}${item.to}` : ""}`;
      case "assigned": return `Attribué à ${item.toName || ""}`;
      case "reassigned": return `Réattribué : ${item.fromName || "—"} → ${item.toName || "non attribué"}`;
      case "do_not_contact": return item.on ? "Ne plus contacter (demande du prospect)" : "Peut de nouveau être contacté";
      case "registration_verified": return `Inscription vérifiée (fiche étudiant liée${item.paidAny ? ", paiement enregistré" : ", aucun paiement encore"})`;
      case "registration_rejected": return `Inscription refusée${item.reason ? ` : ${item.reason}` : ""}`;
      case "interest_added": return `Nouvelle formation d'intérêt : ${item.formation}`;
      case "task_rescheduled": return `${v.taskTypes[item.taskType] || "Tâche"} reprogrammé${item.dueAt ? ` : ${whenLabel(item.dueAt)}` : " (date à préciser)"}`;
      case "task_done": return `${v.taskTypes[item.taskType] || "Tâche"} terminé`;
      case "task_cancelled": return `${v.taskTypes[item.taskType] || "Tâche"} annulé`;
      case "updated": return item.status ? `Statut : ${STATUS_LABEL[item.status.from] || item.status.from || "—"} → ${STATUS_LABEL[item.status.to] || item.status.to}` : "Fiche mise à jour";
      case "created": return `${item.noNumber ? "Nom WhatsApp sans numéro : " : ""}${item.capture === "listener" ? "Capté automatiquement" : item.capture === "sweep" ? "Ajouté depuis une capture d'écran" : "Prospect ajouté"}${item.channel ? ` (${item.channel})` : ""}${item.adCode ? ` · code pub ${item.adCode}` : ""}`;
      case "visit": return "Venu au centre (sans RDV)";
      case "imported": return item.existing
        ? `Trouvé aussi dans la liste WhatsApp « ${item.label} » : ${item.kind === "old_client" ? "ancien client (payé, déclaré)" : "ancien RDV"}`
        : item.kind === "old_chat" ? "Discussion WhatsApp d'avant l'application : importée, sans statut « Nouveau »"
        : `Importé de la liste WhatsApp « ${item.label} » : ${item.kind === "old_client" ? "ancien client (payé, déclaré, aucun paiement enregistré)" : "ancien RDV (date et présence inconnues)"}`;
      case "joined": return `Même personne que « ${item.waName || ""} » (nom WhatsApp sans numéro) : les deux fiches réunies${item.message ? ` · son message : « ${item.message} »` : ""}`;
      case "incoming": return `Appel ${item.via === "whatsapp" ? "WhatsApp " : ""}entrant ${item.answered ? "décroché (vu sur le téléphone) : résultat à noter" : item.refused ? "refusé depuis l'application : à rappeler" : "manqué : à rappeler"}`;
      case "reactivated": return item.why === "incoming_call" ? "Ancien contact : il appelle, remis dans la liste de travail" : item.why === "new_message" ? "Ancienne discussion : elle écrit de nouveau, c'est un nouveau prospect" : item.why === "recontact" ? "Ancien contact : a réécrit, remis dans la liste de travail" : "Ancien contact remis dans la liste de travail";
      case "import_undone": return `Import de la liste « ${item.label || ""} » annulé : marque retirée`;
      case "reopened": return `Prospect rouvert : ${STATUS_LABEL[item.from] || item.from || "—"} → ${STATUS_LABEL[item.to] || item.to}${item.reason ? ` (${item.reason})` : ""}`;
      case "ad_code": return `Code pub ${item.adCode} ${item.capture === "chat" ? "lu dans la discussion WhatsApp" : item.capture === "sweep" ? "lu sur une capture d'écran" : "lu dans un message WhatsApp"} (Ref)`;
      case "recontact": return `${item.reply === "intro" ? "A répondu à l'intro WhatsApp" : "A réécrit sur WhatsApp"}${item.message ? ` : « ${item.message} »` : ""}`;
      default: return EVENT_LABEL[item.type] || item.type;
    }
  }
  // Laptop app: a prospect from WhatsApp without an ad code (message received while the
  // PC was off): the app opens the chat and reads the "Ref:" of the first message.
  const refButton = (lead) => (typeof window.deskWaRead === "function" && (lead.capture || /whatsapp/i.test(lead.channel || ""))
    ? ` <button type="button" class="dk-link" data-dk="wa-read" data-id="${lead.id}" title="Ouvre la discussion dans WhatsApp et lit la « Ref: » du premier message">Lire la Ref (code pub)</button>` : "");
  // The prospect's window: one big centred popup with every option (large action tiles
  // on top, then the messages and the file on the left, RDV, reminders and history on the right).
  const initials = (lead) => { const parts = String(lead.name || "").trim().split(/\s+/).filter(Boolean); return parts.length ? parts.slice(0, 2).map((part) => Array.from(part)[0]).join("").toUpperCase() : "?"; };
  // Two tints only (pink, light blue), taken from the prospect's id so it never changes.
  const avatar = (lead, cls = "") => `<span class="dk-avatar is-${[...String(lead.id)].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 2 ? "sky" : "pink"}${cls ? ` ${cls}` : ""}" aria-hidden="true">${esc(initials(lead))}</span>`;
  const LOST_STATUS = ["not_interested", "other_city", "not_qualified", "wrong_number"];
  function tilesHtml(lead) {
    const appt = activeAppt(lead.id);
    const tile = (tag, cls, icon, label, sub, attrs) => `<${tag} class="dk-tile ${cls}" ${attrs}><span class="dk-tile-ico">${icon}</span><b>${label}</b><small>${sub}</small></${tag}>`;
    const contact = lead.doNotContact
      ? `<div class="dk-tile is-off"><span class="dk-tile-ico">${ICON.block}</span><b>Ne plus contacter</b><small>Demande du prospect</small></div>`
      : tile("a", "is-call", ICON.call, "Appeler", "Téléphone (carte SIM)", `href="${telHref(lead)}" data-dk-tap="call" data-id="${lead.id}"`)
        + tile("a", "is-wacall", ICON.call, "Appel WhatsApp", waMode() === "app" ? "En un clic" : "Ouvre la discussion", `href="${esc(waHref(lead))}"${waTarget()} data-dk-tap="wacall" data-id="${lead.id}"`)
        + tile("a", "is-wa", ICON.wa, "Discussion", byPhone() ? "Sur le téléphone" : "WhatsApp", `href="${esc(waHref(lead))}"${waTarget()} data-dk-tap="whatsapp" data-id="${lead.id}"`);
    return `<div class="dk-tiles">${contact}
      ${tile("button", "is-rdv", ICON.cal, appt ? "Reporter le RDV" : "Fixer un RDV", appt ? esc(whenLabel(appt.local, { local: true })) : "Date et heure", `type="button" data-dk-quickstep="rdv" data-id="${lead.id}"`)}
      ${appt && !lead.doNotContact && rdvMessage() ? tile("button", "is-info", ICON.send, "Infos du RDV", typeof window.deskWaSend === "function" ? "Envoyer adresse et vidéo" : "Adresse, itinéraire, vidéo", `type="button" data-dk="rdv-info" data-id="${lead.id}"`) : ""}
      ${tile("button", "is-callback", ICON.clock, "Rappel", "Programmer", `type="button" data-dk-quickstep="callback" data-id="${lead.id}"`)}
      ${tile("button", "is-note", ICON.note, "Note", "Ajouter une remarque", `type="button" data-dk-quickstep="note" data-id="${lead.id}"`)}
      ${tile("button", "is-status", ICON.tag, "Statut", "Changer le statut", `type="button" data-dk-status="${lead.id}"`)}
      ${LOST_STATUS.includes(lead.status) ? tile("button", "is-reopen", ICON.undo, "Rouvrir", "Remettre dans ma liste", `type="button" data-dk="reopen" data-id="${lead.id}"`) : ""}
    </div>`;
  }
  // The last steps happen at the centre, never at the end of a call: they are set
  // here, not in the after-call window. Came (visit) then registered (to be verified).
  function centreHtml(lead) {
    const reg = lead.registration;
    const registered = lead.status === "registered";
    const pending = !registered && reg?.status === "pending";
    const came = registered || pending || lead.status === "visited";
    const step = (done, cls, icon, label, sub, attrs) => (done
      ? `<div class="dk-cstep ${cls} is-done"><span class="dk-cstep-ico">${ICON.check}</span><div><b>${label}</b><small>${sub}</small></div></div>`
      : `<button type="button" class="dk-cstep ${cls}" ${attrs}><span class="dk-cstep-ico">${icon}</span><div><b>${label}</b><small>${sub}</small></div></button>`);
    return `<section class="dk-centre"><div class="dk-centre-head"><b>Au centre</b><small>Les dernières étapes se notent ici, pas dans la fenêtre d'après appel.</small></div>
      <div class="dk-centre-steps">
        ${step(came, "is-visit", ICON.visit, came ? "Venu au centre" : "Est venu au centre", registered || pending ? "Visite faite" : came ? "Pas encore inscrit : à relancer" : "Noter la visite", `data-dk-quickstep="visited" data-id="${lead.id}"`)}
        <i class="dk-cstep-arrow" aria-hidden="true">${ICON.arrow}</i>
        ${step(registered || pending, `is-reg${pending ? " is-wait" : ""}`, ICON.school, registered ? "Inscrit" : pending ? "Inscription signalée" : "S'est inscrit", registered ? "Inscription vérifiée" : pending ? "À vérifier par le responsable" : "Signaler l'inscription", `data-dk-quickstep="registered" data-id="${lead.id}"`)}
      </div></section>`;
  }
  function drawerHtml() {
    const d = D.drawer;
    if (d.loading) return `<div class="dk-scrim" data-dk="drawer-close"></div><aside class="dk-modal is-loading" role="dialog" aria-modal="true" aria-label="Options du prospect"><div class="dk-skeleton"><div></div><div></div><div></div></div></aside>`;
    const lead = d.lead;
    const v = D.data.vocab;
    const me = D.data.me;
    const tasks = d.tasks.filter((task) => task.status === "open");
    const appts = [...d.appointments].reverse();
    const fit = d.fit;
    const fitLabel = { eligible: "Éligible", a_verifier: "À vérifier", non_eligible: "Non éligible" }[fit.result];
    const reg = lead.registration;
    const fiche = `<section class="dk-sec is-fiche"><h4>Fiche</h4><dl class="dk-dl">
        <div><dt>${lead.phone2 ? "Téléphone 1" : "Téléphone saisi"}</dt><dd>${esc(lead.phone2 ? lead.phoneDisplay : lead.phoneRaw || lead.phoneDisplay || "—")}${lead.phone2 ? ` <small class="dk-muted">${[waNo(lead) === lead.phone ? "WhatsApp" : "", callNo(lead) === lead.phone ? "appel" : ""].filter(Boolean).join(" + ") || "en réserve"}</small>` : ""}${lead.fromLaptop ? "" : ` <button type="button" class="dk-link" data-dk-phones="${lead.id}">${noNumber(lead) ? "Saisir son numéro" : lead.phone2 ? "Changer" : "+ 2ᵉ numéro"}</button>`}</dd></div>
        ${lead.phone2 ? `<div><dt>Téléphone 2</dt><dd>${esc(lead.phone2Display)} <small class="dk-muted">${[waNo(lead) === lead.phone2 ? "WhatsApp" : "", callNo(lead) === lead.phone2 ? "appel" : ""].filter(Boolean).join(" + ") || "en réserve"}</small></dd></div>` : ""}
        ${lead.waName ? `<div><dt>Nom WhatsApp</dt><dd>${esc(lead.waName)}${noNumber(lead) ? ` <small class="dk-muted">pas encore de numéro</small>` : ""}</dd></div>` : ""}
        <div><dt>Canal</dt><dd>${esc(lead.channel || "—")}${lead.adCode ? ` · code pub <b>${esc(lead.adCode)}</b>` : refButton(lead)}</dd></div>
        <div><dt>Reçu</dt><dd>${esc(whenLabel(lead.createdAt))} · ${esc(ago(lead.createdAt))}</dd></div>
        <div><dt>Agent</dt><dd>${me.canReassign ? `<select data-dk-assign="${lead.id}"><option value="">Non attribué</option>${D.data.agents.map((agent) => `<option value="${esc(agent.id)}" ${agent.id === lead.agentId ? "selected" : ""}>${esc(agent.name)}</option>`).join("")}</select>` : esc(agentName(lead.agentId))}</dd></div>
        <div><dt>Dernier résultat</dt><dd>${lead.outcome ? `${esc(v.outcomes[lead.outcome.code] || lead.outcome.code)} · ${esc(ago(lead.outcome.at))}` : "—"}</dd></div>
        <div><dt>Prochaine action</dt><dd>${esc(v.nextActions[lead.nextAction?.type] || "—")}${lead.nextAction?.dueAt ? ` · ${esc(whenLabel(lead.nextAction.dueAt))}` : ""}</dd></div>
      </dl>
      ${lead.firstMessage ? `<p class="dk-first-msg"><span>Premier message :</span> « ${asWritten(lead.firstMessage)} »</p>` : ""}
      <div class="dk-interests"><span>Formations d'intérêt :</span> ${lead.interests.map((item) => `<span class="dk-tag">${esc(item.formation)}</span>`).join("") || "<span class='dk-muted'>aucune</span>"}
        ${choiceSelect("dk-int", "data-dk-int-input", "", formationNames().filter((name) => !lead.interests.some((item) => item.formation === name)), "+ formation", "Ajouter une formation d'intérêt")}<button type="button" class="dk-link" data-dk="int-add" data-id="${lead.id}">Ajouter</button></div>
      <label class="dk-field"><span>Remarque</span><textarea class="dk-cell" data-field="notes" data-id="${lead.id}" rows="2" maxlength="1000">${esc(lead.notes)}</textarea></label>
      <label class="dk-check"><input type="checkbox" data-dk-dnc-toggle="${lead.id}" ${lead.doNotContact ? "checked" : ""}/> Ne plus contacter (à la demande du prospect)</label></section>`;
    const qualif = `<section class="dk-sec is-qualif"><h4>Qualification</h4><p><span class="dk-chip is-${fit.result === "eligible" ? "good" : fit.result === "a_verifier" ? "warn" : "bad"}">${fitLabel}</span> ${lead.qualification ? `· ${esc(v.qualifications[lead.qualification.code] || "")}${lead.qualification.reason ? ` (${esc(lead.qualification.reason)})` : ""}` : ""}</p><ul class="dk-reasons-list">${fit.reasons.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul><p class="dk-muted">Calculé uniquement à partir de la ville, du niveau et des règles de la formation : jamais d'après le nom.</p></section>`;
    const rappels = `<section class="dk-sec is-rappels"><h4>Rappels ${tasks.length ? `<b class="dk-badge">${tasks.length}</b>` : ""}</h4>${tasks.map((task) => `<div class="dk-task ${task.dueAt && Date.parse(task.dueAt) < Date.now() ? "is-late" : ""}"><div><b>${esc(v.taskTypes[task.type])}</b> · ${task.dueAt ? esc(whenLabel(task.dueAt)) : "date à préciser"}${task.note ? `<small>${esc(task.note)}</small>` : ""}</div><div class="dk-task-actions"><button type="button" class="dk-link" data-dk-task="${task.id}" data-act="done">Fait</button><button type="button" class="dk-link" data-dk-task="${task.id}" data-act="snooze" data-preset="30m">+30 min</button><button type="button" class="dk-link" data-dk-task="${task.id}" data-act="snooze" data-preset="tomorrow">Demain</button><button type="button" class="dk-link" data-dk-task="${task.id}" data-act="reschedule">Choisir…</button><button type="button" class="dk-link is-bad" data-dk-task="${task.id}" data-act="cancel">Annuler</button></div></div>`).join("") || `<p class="dk-muted">Aucun rappel ouvert.</p>`}</section>`;
    const rdv = `<section class="dk-sec is-rdv"><h4>RDV</h4>${appts.map((appt) => {
        const active = ["fixe", "a_confirmer", "confirme"].includes(appt.status);
        const past = Date.parse(appt.startAt) <= Date.now();
        return `<div class="dk-appt is-${appt.status}"><div><b>${esc(whenLabel(appt.local, { local: true }))}</b> · <span class="dk-chip is-${appt.status === "visite" ? "good" : appt.status === "non_presente" || appt.status === "annule" ? "bad" : appt.status === "reporte" ? "muted" : "blue"}">${esc(v.appointmentStatuses[appt.status])}</span> <span class="dk-muted">${esc(agentName(appt.agentId))}</span>${appt.note ? `<small>${esc(appt.note)}</small>` : ""}</div>
          ${active ? `<div class="dk-task-actions">${appt.status !== "confirme" ? `<button type="button" class="dk-link" data-dk-appt="${appt.id}" data-act="confirm">Confirmé</button>` : ""}<button type="button" class="dk-link" data-dk-quickstep="rdv" data-id="${lead.id}">Reporter</button><button type="button" class="dk-link" data-dk-appt="${appt.id}" data-act="cancel">Annuler</button>${past ? `<button type="button" class="dk-link is-bad" data-dk-appt="${appt.id}" data-act="no_show">Non présenté</button>` : ""}<button type="button" class="dk-link is-good" data-dk-appt="${appt.id}" data-act="visited">Visite effectuée</button></div>` : appt.status === "non_presente" ? `<div class="dk-task-actions"><button type="button" class="dk-link is-good" data-dk-appt="${appt.id}" data-act="visited">Finalement venu</button></div>` : ""}
        </div>`;
      }).join("") || `<p class="dk-muted">Aucun RDV.</p>`}</section>`;
    const inscription = `<section class="dk-sec is-inscription"><h4>Inscription</h4>${reg?.status === "pending" && lead.status !== "registered" ? `<p>Signalée par ${esc(reg.requestedBy)} ${esc(ago(reg.requestedAt))}${reg.note ? ` : « ${esc(reg.note)} »` : ""}. <b>À vérifier</b>.</p>${me.canVerify ? `${d.studentCandidates.length ? `<p class="dk-muted">Fiches étudiant correspondantes (même téléphone ou même nom) :</p>${d.studentCandidates.map((student) => `<div class="dk-task"><div><b>${esc(student.name)}</b> · inscrit le ${esc(student.registeredAt || "—")}</div><button type="button" class="dk-btn is-good" data-dk-verify="${esc(student.id)}" data-id="${lead.id}">Lier et vérifier</button></div>`).join("")}` : `<p class="dk-muted">Aucune fiche étudiant correspondante : créez-la d'abord dans Groupes &amp; paiements (même téléphone), puis revenez ici.</p>`}<button type="button" class="dk-link is-bad" data-dk="reg-reject" data-id="${lead.id}">Refuser (pas d'inscription réelle)</button>` : `<p class="dk-muted">Le responsable vérifie l'inscription et le paiement.</p>`}`
        : lead.status === "registered" ? (d.payment && d.payment.total !== undefined ? `<p>Inscrit ✓ · fiche étudiant liée.</p><dl class="dk-dl"><div><dt>Total formation</dt><dd>${mad(d.payment.total)}</dd></div><div><dt>Encaissé</dt><dd>${mad(d.payment.paid)}</dd></div><div><dt>Reste</dt><dd>${mad(d.payment.remaining)}</dd></div></dl>` : lead.studentId ? "<p>Inscrit ✓ · fiche étudiant liée.</p>" : `<p>Inscrit (statut CRM) · pas encore lié à une fiche étudiant.</p>`)
        : `${reg?.status === "rejected" ? `<p>Inscription refusée${reg.reason ? ` : ${esc(reg.reason)}` : ""}.</p>` : `<p class="dk-muted">Pas encore inscrit. L'inscription se fait au centre, pas au téléphone.</p>`}`}</section>`;
    const historique = `<section class="dk-sec is-history"><h4>Historique</h4><ol class="dk-timeline">${[...d.history].reverse().map((item) => `<li class="is-${esc(item.type)}"><time>${esc(whenLabel(item.at))}</time><div><b>${esc(eventText(item))}</b>${item.note ? `<p${item.type === "note" ? " data-ar-keep" : ""}>${esc(item.note)}</p>` : ""}${item.reason && (item.type === "rdv_cancelled" || item.type === "rdv_rescheduled" || item.type === "rdv_attended") ? `<p class="dk-why">Explication : ${esc(item.reason)}</p>` : ""}<small>${esc(item.by || "")}${item.source && item.source !== "human" ? ` · ${item.source === "system" ? "automatique" : "intégration"}` : ""}</small></div></li>`).join("")}</ol></section>`;
    return `<div class="dk-scrim" data-dk="drawer-close"></div><aside class="dk-modal" role="dialog" aria-modal="true" aria-label="Options du prospect">
      <header class="dk-modal-head">${avatar(lead, "is-big")}<div class="dk-modal-id"><h3${lead.name ? " data-ar-keep" : ""}>${esc(lead.name || "Sans nom")}</h3><p><b>${esc(phoneText(lead))}</b>${lead.phone2 ? `<b class="dk-ph2" title="${esc(usageTitle(lead))}">${esc(lead.phone2Display)}</b>` : ""}${chip(lead)}<span class="dk-muted">${esc(lead.archived ? statusSub(lead) : v.stages[lead.stage] || "")}</span></p>${lead.formation || lead.city || lead.level ? `<p class="dk-modal-meta">${[lead.formation, lead.city, lead.level].filter(Boolean).map(esc).join(" · ")}</p>` : ""}</div>${waOpen(lead)}<button type="button" class="dk-icon-btn" data-dk="drawer-close" aria-label="Fermer">${ICON.close}</button></header>
      <div class="dk-modal-body" data-lead="${lead.id}">
        ${saidBar(lead)}
        ${tilesHtml(lead)}
        ${centreHtml(lead)}
        <div class="dk-modal-cols"><div class="dk-modal-col">${messageBar(lead)}${fiche}${qualif}${inscription}</div><div class="dk-modal-col">${rdv}${rappels}${historique}</div></div>
      </div>
    </aside>`;
  }

  // ---------------------------------------------------------------- VIEW B: Aujourd'hui
  function nextItem() {
    return (D.data?.queue || []).find((item) => !D.skip.has(item.leadId) && byId().has(item.leadId)) || null;
  }
  function cardHtml(lead, reason, extra = "") {
    return `<article class="dk-card${lead.status === "booked" ? " is-rdv" : ""}" data-row="${lead.id}">${avatar(lead)}<div class="dk-card-main" data-dk-open="${lead.id}"><div class="dk-card-top"><b${lead.name ? " data-ar-keep" : ""}>${esc(lead.name || "Sans nom")}</b>${chip(lead)}</div><div class="dk-card-meta">${esc(phoneText(lead))}${lead.formation ? ` · ${esc(lead.formation)}` : ""}${lead.city ? ` · ${esc(lead.city)}` : ""}</div>${reason ? `<div class="dk-card-why">${esc(reason)}</div>` : ""}${extra}</div>
      <div class="dk-card-actions">${contactLinks(lead)}${suggestedLink(lead, "dk-mini is-msg")}${quickButton(lead, "dk-mini is-quick")}<button type="button" class="dk-mini" data-dk-status="${lead.id}">Statut</button><button type="button" class="dk-mini" data-dk-quickstep="note" data-id="${lead.id}">Note</button><button type="button" class="dk-mini" data-dk-quickstep="callback" data-id="${lead.id}">Rappel</button><button type="button" class="dk-mini" data-dk-quickstep="rdv" data-id="${lead.id}">RDV</button><button type="button" class="dk-mini is-more" data-dk-open="${lead.id}">${ICON.more} Options</button></div></article>`;
  }
  // Today first: what came in today and where those prospects stand, the RDV taken
  // today; then the prospects of the day, worked before the older ones. All the
  // prospects stay one click away. Counted from the actions saved today.
  const DAY_BUCKETS = [
    ["all", "Tous", "users", "pink"], ["todo", "À contacter", "call", "sky"], ["talking", "À rappeler", "clock", "amber"], ["interested", "Intéressés", "heart", "sky"], ["waiting", "En attente", "hourglass", "teal"],
    ["unreached", "Sans réponse / BV", "voicemail", "slate"], ["intro", "Intro WhatsApp", "waSent", "wa"], ["rdv", "RDV pris", "cal", "indigo"],
    ["came", "Venus / inscrits", "school", "green"], ["lost", "Perdus", "minus", "grey"],
  ];
  const BUCKET_RANK = Object.fromEntries(DAY_BUCKETS.map(([key], index) => [key, index]));
  function dayBucket(lead) {
    if (lead.lost) return "lost";
    if (["visited", "registered"].includes(lead.status) || ["pending", "verified"].includes(lead.registration?.status)) return "came";
    if (lead.status === "booked") return "rdv";
    if (lead.status === "no_answer") return lead.intro ? (lead.intro.repliedAt ? "todo" : "intro") : "unreached";
    if (lead.status === "contacted") return lead.waiting ? "waiting" : "interested"; // waiting: location sent, thinking, a status of the agent's own
    if (lead.status === "callback") return "talking";
    return "todo";
  }
  function dayHtml() {
    const t = today();
    const dayOf = (iso) => (iso ? casaLocal(iso).slice(0, 10) : "");
    const leads = scoped().filter((lead) => !lead.archived);
    const fresh = leads.filter((lead) => !lead.imported && dayOf(lead.createdAt) === t);
    const again = leads.filter((lead) => dayOf(lead.lastRecontactAt) === t && dayOf(lead.createdAt) !== t);
    const appts = (D.data.appointments || []).filter((appt) => !sup() || !D.agent || (D.agent === "__none" ? !appt.agentId : appt.agentId === D.agent));
    const kpis = [
      ["wa", "wa", fresh.length, "Nouveaux messages"],
      ["waSent", "sky", again.length, "Ont réécrit"],
      ["call", "pink", leads.filter((lead) => dayOf(lead.lastCallAt) === t).length, "Contactés"],
      ["cal", "indigo", appts.filter((appt) => !appt.rescheduledFrom && dayOf(appt.createdAt) === t).length, "RDV pris"],
      ["visit", "teal", appts.filter((appt) => appt.status === "visite" && String(appt.local || "").slice(0, 10) === t).length, "Visites"],
      ["school", "green", leads.filter((lead) => dayOf(lead.registration?.requestedAt) === t).length, "Inscriptions"],
    ];
    const list = [...fresh, ...again].map((lead) => { const isNew = dayOf(lead.createdAt) === t; return { lead, isNew, at: isNew ? lead.createdAt : lead.lastRecontactAt, bucket: dayBucket(lead) }; });
    const count = { all: list.length };
    list.forEach((item) => { count[item.bucket] = (count[item.bucket] || 0) + 1; });
    const pick = DAY_BUCKETS.some(([key]) => key === D.dayBucket) ? D.dayBucket : "all";
    const shown = list.filter((item) => pick === "all" || item.bucket === pick)
      .sort((a, b) => BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket] || String(a.at).localeCompare(String(b.at)));
    const limit = D.dayMore ? 300 : 20;
    const why = (item) => `${item.isNew ? "Nouveau message" : "A réécrit"} à ${casaLocal(item.at).slice(11, 16)}${item.lead.adCode ? ` · code pub ${item.lead.adCode}` : ""}`;
    const date = LONG_FMT.format(new Date(`${t}T12:00:00Z`));
    return `<section class="dk-day" aria-label="Résultats du jour">
      <div class="dk-day-head"><div><h2>Résultats du jour</h2><span class="dk-muted">${esc(date.charAt(0).toUpperCase() + date.slice(1))}</span></div>
        <button type="button" class="dk-btn is-ghost" data-dk-filter="tous">Tous les prospects →</button></div>
      <div class="dk-day-kpis">${kpis.map(([icon, tone, n, label]) => `<div class="dk-fcard is-static is-${tone}${n ? "" : " is-zero"}"><span class="dk-fcard-ico">${ICON[icon]}</span><span class="dk-fcard-txt"><b>${n}</b><small>${esc(label)}</small></span></div>`).join("")}</div>
      <div class="dk-day-list">
        <h3>Prospects du jour <b>${list.length}</b></h3>
        <div class="dk-day-tabs" role="tablist" aria-label="Statut des prospects du jour">${DAY_BUCKETS.map(([key, label, icon, tone]) => { const n = count[key] || 0; return `<button type="button" role="tab" aria-selected="${pick === key}" class="dk-day-tab is-${tone}${pick === key ? " is-active" : ""}${n ? "" : " is-zero"}" data-dk-daybucket="${key}">${ICON[icon]}<span>${esc(label)}</span><b>${n}</b></button>`; }).join("")}</div>
        ${shown.length ? shown.slice(0, limit).map((item) => cardHtml(item.lead, why(item))).join("") : `<p class="dk-muted">${list.length ? "Aucun prospect du jour dans cette liste." : "Aucun message reçu aujourd'hui pour l'instant : les nouveaux messages arrivent ici."}</p>`}
        ${shown.length > limit ? `<button type="button" class="dk-link dk-day-more" data-dk="day-more">Voir les ${shown.length - limit} autres</button>` : ""}
      </div>
    </section>`;
  }
  function todayView() {
    const q = D.data.queue.filter((item) => byId().has(item.leadId));
    const next = nextItem();
    const nextLead = next && byId().get(next.leadId);
    const groups = [[1, "En retard", "is-red"], [2, "À répondre ou à rappeler maintenant", "is-amber"], [3, "Confirmations de RDV", "is-blue"], [4, "Nouveaux à contacter", ""], [5, "Relances", ""], [6, "Rappels sans date (à préciser)", "is-muted"]];
    const t = today();
    const rdvToday = D.data.appointments.filter((appt) => appt.local.slice(0, 10) === t && !["annule", "reporte"].includes(appt.status)).sort((a, b) => a.local.localeCompare(b.local));
    const laterToday = D.data.tasks.filter((task) => task.status === "open" && task.dueAt && Date.parse(task.dueAt) > Date.now() + 15 * 60000 && casaLocal(task.dueAt).slice(0, 10) === t).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    const section = (title, tone, body, count) => `<section class="dk-group ${tone}"><h3>${title} <b>${count}</b></h3>${body || `<p class="dk-muted">Rien ici.</p>`}</section>`;
    return `<div class="dk-today">
      ${dayHtml()}
      <section class="dk-hero">${nextLead ? `<div class="dk-hero-label">PROSPECT SUIVANT</div><div class="dk-hero-main">${avatar(nextLead, "is-big")}<div class="dk-hero-who"><h2${nextLead.name ? " data-ar-keep" : ""}>${esc(nextLead.name || phoneText(nextLead))}</h2><p>${esc(phoneText(nextLead))}${nextLead.formation ? ` · ${esc(nextLead.formation)}` : ""}${nextLead.city ? ` · ${esc(nextLead.city)}` : ""}</p><p class="dk-why"><b>Pourquoi maintenant :</b> ${esc(next.reason)}</p></div>
        <div class="dk-hero-actions">${contactLinks(nextLead, { labels: true })}${suggestedLink(nextLead, "dk-btn is-msg")}<button type="button" class="dk-btn is-primary" data-dk-status="${nextLead.id}">Statut</button><button type="button" class="dk-btn is-more" data-dk-open="${nextLead.id}">${ICON.more} Options</button><button type="button" class="dk-link" data-dk-skip="${nextLead.id}">Passer</button></div></div>`
        : `<div class="dk-hero-label">PROSPECT SUIVANT</div><h2>Tout est à jour 🎉</h2><p class="dk-muted">Aucun rappel en retard, aucun nouveau prospect en attente.</p>`}
        <details class="dk-rules"><summary>Comment l'ordre est choisi</summary><ol><li>Engagements en retard (rappels, RDV passés à noter)</li><li>Messages WhatsApp non lus, puis rappels prévus maintenant</li><li>RDV à confirmer</li><li>Nouveaux prospects : <b>les messages d'aujourd'hui d'abord</b>, puis les plus anciens (aucun n'est oublié)</li><li>Relances : le plus long sans contact d'abord</li><li>Rappels « date à préciser »</li></ol></details>
      </section>
      ${section("RDV aujourd'hui", "is-blue", rdvToday.map((appt) => { const lead = byId().get(appt.leadId); return lead ? cardHtml(lead, `${appt.local.slice(11, 16)} · ${D.data.vocab.appointmentStatuses[appt.status]}${sup() ? ` · ${agentName(appt.agentId)}` : ""}`) : ""; }).join(""), rdvToday.length)}
      ${groups.map(([group, title, tone]) => { const items = q.filter((item) => item.group === group); return items.length || group <= 4 ? section(title, tone, items.slice(0, 40).map((item) => cardHtml(byId().get(item.leadId), item.reason)).join("") + (items.length > 40 ? `<p class="dk-muted">+ ${items.length - 40} autres : voir le tableau.</p>` : ""), items.length) : ""; }).join("")}
      ${section("Plus tard aujourd'hui", "", laterToday.map((task) => { const lead = byId().get(task.leadId); return lead ? cardHtml(lead, `${D.data.vocab.taskTypes[task.type]} à ${casaLocal(task.dueAt).slice(11, 16)}`) : ""; }).join(""), laterToday.length)}
    </div>`;
  }

  // ---------------------------------------------------------------- Calendrier
  function calendarView() {
    const cal = D.cal;
    const day = cal.day || today();
    const cfg = D.data.config;
    const nav = `<div class="dk-cal-nav"><div class="dk-seg">${[["day", "Jour"], ["week", "Semaine"], ["list", "Liste"]].map(([key, label]) => `<button type="button" class="${cal.mode === key ? "is-active" : ""}" data-dk-calmode="${key}">${label}</button>`).join("")}</div>
      ${cal.mode !== "list" ? `<div class="dk-seg"><button type="button" data-dk-calnav="-1" aria-label="Précédent">‹</button><button type="button" data-dk-calnav="0">Aujourd'hui</button><button type="button" data-dk-calnav="1" aria-label="Suivant">›</button></div><strong class="dk-cal-title">${esc(cal.mode === "week" ? `Semaine du ${dayLabel(weekStartOf(day), true)}` : dayLabel(day, true))}</strong>` : ""}
      <span class="dk-muted">Capacité : ${cfg.slotCapacity} RDV par créneau · ${esc(cfg.hours.open)}–${esc(cfg.hours.lastSlot)}</span></div>`;
    const appts = D.data.appointments.filter((appt) => !["reporte"].includes(appt.status));
    const pill = (appt) => { const lead = byId().get(appt.leadId); return `<button type="button" class="dk-pill is-${appt.status}" style="--c:${agentColor(appt.agentId)}" data-dk-open="${appt.leadId}"><b>${esc(appt.local.slice(11, 16))}</b> ${esc(lead?.name || (lead ? phoneText(lead) : ""))}<small>${esc(D.data.vocab.appointmentStatuses[appt.status])}${sup() ? ` · ${esc(agentName(appt.agentId))}` : ""}</small></button>`; };
    if (cal.mode === "list") {
      const nowMs = Date.now();
      const upcoming = appts.filter((appt) => ["fixe", "a_confirmer", "confirme"].includes(appt.status) && Date.parse(appt.startAt) >= nowMs - 30 * 60000).sort((a, b) => a.startAt.localeCompare(b.startAt));
      const unmarked = appts.filter((appt) => ["fixe", "a_confirmer", "confirme"].includes(appt.status) && Date.parse(appt.startAt) < nowMs - 30 * 60000).sort((a, b) => a.startAt.localeCompare(b.startAt));
      const recent = appts.filter((appt) => ["visite", "non_presente", "annule"].includes(appt.status)).sort((a, b) => b.startAt.localeCompare(a.startAt)).slice(0, 40);
      const list = (rows) => rows.map((appt) => `<div class="dk-list-row"><span>${esc(whenLabel(appt.local, { local: true }))}</span>${pill(appt)}</div>`).join("") || `<p class="dk-muted">Aucun.</p>`;
      return `${nav}<div class="dk-cal-list"><section><h3>À venir <b>${upcoming.length}</b></h3>${list(upcoming)}</section><section class="is-red"><h3>Passés : présence à noter <b>${unmarked.length}</b></h3>${list(unmarked)}</section><section><h3>Derniers résultats</h3>${list(recent)}</section></div>`;
    }
    if (cal.mode === "week") {
      const start = weekStartOf(day);
      const days = [0, 1, 2, 3, 4, 5, 6].map((n) => addDays(start, n));
      return `${nav}<div class="dk-week">${days.map((d) => { const items = appts.filter((appt) => appt.local.slice(0, 10) === d).sort((a, b) => a.local.localeCompare(b.local)); return `<div class="dk-week-day ${d === today() ? "is-today" : ""}"><h4 data-dk-calday="${d}">${esc(dayLabel(d))} <b>${items.filter((appt) => appt.status !== "annule").length}</b></h4>${items.map(pill).join("") || `<p class="dk-muted">—</p>`}</div>`; }).join("")}</div>`;
    }
    const busy = {};
    D.data.busy.filter((item) => item.local.slice(0, 10) === day).forEach((item) => { const time = item.local.slice(11, 16); busy[time] = (busy[time] || 0) + 1; });
    return `${nav}<div class="dk-dayview">${slotsOf(cfg.hours).map((time) => {
      const items = appts.filter((appt) => appt.local === `${day}T${time}`);
      const active = items.filter((appt) => ["fixe", "a_confirmer", "confirme"].includes(appt.status)).length + (busy[time] || 0);
      return `<div class="dk-slot-row ${active >= cfg.slotCapacity ? "is-full" : ""}"><span class="dk-slot-time">${time}</span><div class="dk-slot-items">${items.map(pill).join("")}${busy[time] ? `<span class="dk-busy">${busy[time]} RDV d'un autre agent</span>` : ""}</div><span class="dk-slot-cap">${active}/${cfg.slotCapacity}</span></div>`;
    }).join("")}</div>`;
  }
  function weekStartOf(day) { const index = (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7; return addDays(day, -index); }

  // ---------------------------------------------------------------- Mes résultats
  function bar(label, value, target, hint) {
    const ratio = target ? Math.min(1, value / target) : 0;
    return `<div class="dk-goal"><div class="dk-goal-top"><span>${esc(label)}</span><b>${value}${target ? ` / ${target}` : ""}</b></div><div class="dk-goal-bar"><i style="width:${Math.round(ratio * 100)}%"></i></div><small>${target ? (value >= target ? "Objectif atteint ✓" : `Encore ${target - value}`) : "Pas d'objectif fixé"}${hint ? ` · ${esc(hint)}` : ""}</small></div>`;
  }
  function numbersGrid(n) {
    const items = [["Prospects reçus", n.assigned], ["En attente 1er contact", n.awaitingFirstContact], ["Contactés (personnes)", n.contacted], ["Joints", n.reached], ["Rappels faits", n.callbacksCompleted], ["Rappels en retard", n.callbacksOverdue], ["RDV fixés", n.rdvBooked], ["Visites", n.rdvAttended], ["Inscriptions vérifiées", n.verifiedRegistrations]];
    return `<div class="dk-nums">${items.map(([label, value]) => `<div><b>${value ?? 0}</b><span>${label}</span></div>`).join("")}</div>`;
  }
  // ---------------------------------------------------------------- Score des pubs
  // The centre's standard: 1 RDV for 10 prospects, counted on the prospects whose fate
  // is known (desk.js adsReport). The CRM shows the same numbers (Agent reports).
  const ADS_LOOK = { early: ["neutral", "hourglass"], good: ["good", "check"], watch: ["warn", "clock"], bad: ["bad", "thumbDown"] };
  function adsLabel(n) {
    if (n.verdict === "early") return "Trop tôt";
    if (n.verdict === "good") return "Bonne pub";
    if (n.verdict === "watch") return "À surveiller";
    return n.cause === "ad" ? "Mauvaise pub" : "Suivi à revoir";
  }
  const adsChip = (n) => `<span class="dk-chip is-${ADS_LOOK[n.verdict][0]} dk-ads-chip">${ICON[ADS_LOOK[n.verdict][1]]}${adsLabel(n)}</span>`;
  const adsScore = (value) => (value === null || value === undefined ? "—" : String(value).replace(".", ","));
  function adsSentence(n, rule) {
    const junk = pct(n.junkShare);
    if (n.verdict === "early") return n.judged ? `Encore ${n.missing} prospect${n.missing > 1 ? "s" : ""} à traiter avant un verdict (${n.judged} sur ${rule.minJudged}).` : "Aucun prospect traité pour l'instant : pas encore de verdict.";
    if (n.verdict === "good") return n.cause === "ad" ? `Au-dessus de la norme, mais ${junk} des prospects sont hors cible : le ciblage peut encore être affiné.` : "Au-dessus de la norme : la pub amène les bonnes personnes.";
    const sure = n.verdict === "bad" ? "Sous la norme, et ce n'est plus de la malchance." : "Sous la norme pour l'instant : à confirmer avec plus de prospects.";
    return n.cause === "ad"
      ? `${sure} ${junk} des prospects sont hors cible (ville, niveau, clic par erreur) : la pub attire les mauvaises personnes.`
      : `${sure} La plupart des prospects sont dans la cible (${junk} hors cible) : c'est le suivi qu'il faut regarder, pas la pub.`;
  }
  function adsSplit(n, rule) {
    if (!n.judged) return "";
    const parts = [["rdv", "RDV", n.rdv], ["lost", "Pas intéressés", n.lost], ["stale", `Sans RDV après ${rule.matureDays} jours`, n.stale], ["junk", "Hors cible", n.junk]].filter((part) => part[2]);
    return `<div class="dk-ads-split" role="img" aria-label="${esc(parts.map(([, label, value]) => `${value} ${label}`).join(", "))}">${parts.map(([key, , value]) => `<i class="is-${key}" style="flex:${value} 1 0"></i>`).join("")}</div>
      <ul class="dk-ads-legend">${parts.map(([key, label, value]) => `<li><i class="is-${key}"></i><b>${value}</b> ${esc(label)}</li>`).join("")}</ul>`;
  }
  function adsPanel(ads) {
    if (!ads) return "";
    const t = ads.total;
    const rule = ads.rule;
    const rows = ads.byCode.filter((row) => row.leads);
    const table = rows.length > 1 || rows.some((row) => row.code) ? `<div class="dk-ads-wrap"><table class="dk-ads-table"><thead><tr><th>Pub</th><th>Reçus</th><th>Comptés</th><th>RDV</th><th>Score</th><th>Hors cible</th><th>Verdict</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${row.code ? `<b>${esc(row.code)}</b>` : "Sans code pub"}</td><td>${row.leads}</td><td>${row.judged}</td><td>${row.rdv}</td><td>${adsScore(row.score)}</td><td>${row.judged ? pct(row.junkShare) : "—"}</td><td>${adsChip(row)}</td></tr>`).join("")}</tbody></table></div>` : "";
    return `<section class="dk-panel dk-ads"><h3>Score des pubs <small>prospects reçus depuis ${rule.windowDays} jours · norme : 1 RDV pour ${rule.per} prospects</small></h3>
      <div class="dk-ads-top"><div class="dk-ads-score is-${ADS_LOOK[t.verdict][0]}"><b>${adsScore(t.score)}</b><span>RDV pour ${rule.per} prospects</span></div>
        <div class="dk-ads-say">${adsChip(t)}<p>${esc(adsSentence(t, rule))}</p>${adsSplit(t, rule)}</div></div>
      <p class="dk-muted">${t.leads} prospect${t.leads > 1 ? "s" : ""} reçu${t.leads > 1 ? "s" : ""} · ${t.judged} compté${t.judged > 1 ? "s" : ""} dans le score${t.fresh ? ` · ${t.fresh} pas encore contacté${t.fresh > 1 ? "s" : ""}` : ""}${t.pending ? ` · ${t.pending} en cours (contacté${t.pending > 1 ? "s" : ""} depuis moins de ${rule.matureDays} jours)` : ""}.</p>
      ${t.freshLate ? `<p class="dk-ads-late">${ICON.alarm}<span><b>${t.freshLate} prospect${t.freshLate > 1 ? "s attendent" : " attend"} un premier contact depuis plus de ${rule.matureDays} jours.</b> Ils ne sont pas dans le score : contactez-les d'abord.</span></p>` : ""}
      ${table}
      <p class="dk-muted">Un prospect compte quand son sort est connu : RDV, hors cible, pas intéressé, ou contacté depuis ${rule.matureDays} jours sans RDV. Les prospects pas encore contactés ne comptent pas : ils ne disent rien sur la pub. Un RDV annulé ne compte plus.</p></section>`;
  }
  function resultsView() {
    const s = D.data.stats;
    if (!s) return `<p class="dk-muted">Indisponible.</p>`;
    return `<div class="dk-results"><section class="dk-panel"><h3>Mes objectifs</h3>${bar("Personnes contactées aujourd'hui", s.progress.dailyContacts.value, s.progress.dailyContacts.target, "chaque personne compte une fois")}${bar("RDV fixés cette semaine", s.progress.weeklyRdv.value, s.progress.weeklyRdv.target)}${bar("Inscriptions vérifiées ce mois", s.progress.monthlyRegistrations.value, s.progress.monthlyRegistrations.target, "après vérification du responsable")}</section>
      ${adsPanel(s.ads)}<section class="dk-panel"><h3>Aujourd'hui</h3>${numbersGrid(s.today)}</section><section class="dk-panel"><h3>Cette semaine</h3>${numbersGrid(s.week)}</section><section class="dk-panel"><h3>Ce mois</h3>${numbersGrid(s.month)}${s.month.attendanceRate !== null ? `<p class="dk-muted">Taux de présence aux RDV : ${pct(s.month.attendanceRate)}</p>` : ""}${s.month.rdvCancelled ? `<p class="dk-muted">RDV annulés ce mois : ${s.month.rdvCancelled} (un RDV annulé ne compte pas dans « RDV fixés »).</p>` : ""}</section>
      <p class="dk-muted">Tous les chiffres viennent de vos actions enregistrées. Un appel ouvert sans résultat ne compte pas.</p></div>`;
  }

  // ---------------------------------------------------------------- Équipe (manager)
  function rangeFor(key) {
    const t = today();
    if (key === "today") return { from: t, to: t };
    if (key === "7d") return { from: addDays(t, -6), to: t };
    return { from: `${t.slice(0, 7)}-01`, to: t };
  }
  async function loadTeam() {
    try {
      const r = rangeFor(D.teamRange);
      D.team = await deskApi(`/team?from=${r.from}&to=${r.to}`);
    } catch (error) { D.team = { error: error.message }; }
    if (D.view === "team") render();
  }
  function teamView() {
    const t = D.team;
    if (!t) return `<div class="dk-skeleton"><div></div><div></div></div>`;
    if (t.error) return `<p class="dk-pop-err">${esc(t.error)}</p>`;
    const cols = [["open", "Ouverts"], ["awaitingFirstContact", "1er contact en attente"], ["contacted", "Contactés"], ["reached", "Joints"], ["callbacksCompleted", "Rappels faits"], ["callbacksOverdue", "En retard"], ["callbacksUnscheduled", "Sans date"], ["rdvBooked", "RDV fixés"], ["rdvAttended", "Visites"], ["rdvNoShow", "Absents"], ["attendanceRate", "Présence"], ["rdvRate", "RDV / joints"], ["verifiedRegistrations", "Inscr. vérifiées"], ["pendingRegistrations", "À vérifier"], ["firstResponseMedianMinutes", "1re réponse (méd.)"]];
    const fmt = (key, value) => (key === "attendanceRate" || key === "rdvRate" ? pct(value) : key === "firstResponseMedianMinutes" ? (value === null ? "—" : `${value} min`) : value ?? 0);
    const maxAging = Math.max(1, ...Object.values(t.aging));
    const lost = Object.entries(t.lost).sort((a, b) => b[1] - a[1]);
    return `<div class="dk-team">
      <div class="dk-cal-nav"><div class="dk-seg">${[["today", "Aujourd'hui"], ["7d", "7 jours"], ["month", "Ce mois"]].map(([key, label]) => `<button type="button" class="${D.teamRange === key ? "is-active" : ""}" data-dk-teamrange="${key}">${label}</button>`).join("")}</div><span class="dk-muted">${esc(t.from)} → ${esc(t.to)} · ${t.unassigned} prospect(s) non attribué(s)</span></div>
      <section class="dk-panel"><h3>Par agent</h3><div class="dk-scroll"><table class="dk-grid"><thead><tr><th>Agent</th>${cols.map(([, label]) => `<th>${label}</th>`).join("")}</tr></thead><tbody>${t.rows.map((row) => `<tr><td><span class="dk-agent" style="--c:${agentColor(row.agentId)}">${esc(row.name)}</span></td>${cols.map(([key]) => `<td class="${key === "callbacksOverdue" && row[key] ? "is-bad" : ""}">${fmt(key, row[key])}</td>`).join("")}</tr>`).join("")}<tr class="is-total"><td>Équipe</td>${cols.map(([key]) => `<td>${key === "open" ? "" : fmt(key, t.totals[key])}</td>`).join("")}</tr></tbody></table></div>
        <p class="dk-muted">Comparez les taux, pas seulement les totaux : les agents ne reçoivent pas les mêmes volumes. « Contactés » compte des personnes, pas des appels.</p></section>
      <div class="dk-two">
        <section class="dk-panel"><h3>Ancienneté des prospects ouverts (depuis le dernier contact)</h3>${Object.entries(t.aging).map(([label, value]) => `<div class="dk-hbar"><span>${label}</span><div><i style="width:${Math.round((value / maxAging) * 100)}%"></i></div><b>${value}</b></div>`).join("")}</section>
        <section class="dk-panel"><h3>Raisons de perte</h3>${lost.map(([label, value]) => `<div class="dk-hbar"><span>${esc(label)}</span><div><i style="width:${Math.round((value / Math.max(1, lost[0][1])) * 100)}%"></i></div><b>${value}</b></div>`).join("") || `<p class="dk-muted">Aucune perte sur la période.</p>`}</section>
      </div>
      <section class="dk-panel"><h3>Inscriptions à vérifier <b class="dk-badge">${t.pendingRegistrations.length}</b></h3>${t.pendingRegistrations.map((item) => `<div class="dk-task"><div><b>${esc(item.name || item.phone)}</b> · ${esc(item.formation || "")} · ${esc(item.agentName)} · signalée ${esc(ago(item.requestedAt))}<small>${item.candidates.length ? `Fiche étudiant trouvée : ${item.candidates.map((student) => esc(student.name)).join(", ")}` : "Aucune fiche étudiant avec ce téléphone pour l'instant."}</small></div><button type="button" class="dk-btn" data-dk-open="${item.leadId}">Vérifier</button></div>`).join("") || `<p class="dk-muted">Rien à vérifier.</p>`}</section>
      <section class="dk-panel"><h3>Tâches en retard <b class="dk-badge is-red">${t.overdueTasks.length}</b></h3>${t.overdueTasks.map((task) => `<div class="dk-task is-late"><div><b>${esc(task.leadName || "Prospect")}</b> · ${esc(D.data.vocab.taskTypes[task.type])} · prévu ${esc(whenLabel(task.dueAt))} · ${esc(task.agentName)}</div><button type="button" class="dk-btn" data-dk-open="${task.leadId}">Ouvrir</button></div>`).join("") || `<p class="dk-muted">Aucune tâche en retard.</p>`}</section>
    </div>`;
  }

  // ---------------------------------------------------------------- Marketing (admin)
  async function loadMarketing() {
    try {
      const r = D.mktRange.from ? D.mktRange : rangeFor("month");
      D.mktRange = r;
      D.mkt = await deskApi(`/marketing?from=${r.from}&to=${r.to}`);
    } catch (error) { D.mkt = { error: error.message }; }
    if (D.view === "marketing") render();
  }
  function marketingView() {
    const m = D.mkt;
    const range = `<div class="dk-cal-nav"><label class="dk-field is-inline"><span>Du</span><input type="date" data-dk-mkt="from" value="${esc(D.mktRange.from)}" /></label><label class="dk-field is-inline"><span>au</span><input type="date" data-dk-mkt="to" value="${esc(D.mktRange.to)}" /></label><button type="button" class="dk-btn" data-dk="mkt-load">Actualiser</button></div>`;
    if (!m) return `${range}<div class="dk-skeleton"><div></div></div>`;
    if (m.error) return `${range}<p class="dk-pop-err">${esc(m.error)}</p>`;
    const meta = m.groups.find((group) => group.key === "meta");
    const steps = [["Leads", meta.leads], ["Qualifiés", meta.qualified], ["RDV", meta.rdv], ["Visites", meta.visits], ["Inscriptions vérifiées", meta.verifiedRegistrations], ["Payées", meta.paidRegistrations]];
    const max = Math.max(1, meta.leads);
    const groupRow = (g) => `<tr><td>${esc(g.label || g.name || g.channel)}</td><td>${g.leads}</td><td>${pct(g.rates.contact)}</td><td>${g.qualified} (${pct(g.rates.qualified)})</td><td>${g.rdv}</td><td>${g.visits}</td><td>${g.verifiedRegistrations}</td><td>${g.declaredNotVerified || 0}</td><td>${mad(g.collected)}</td><td>${g.spend === null || g.spend === undefined ? "—" : mad(g.spend)}</td><td>${g.spend === null || g.spend === undefined ? "—" : mad(g.costs.lead)}</td><td>${g.spend === null || g.spend === undefined ? "—" : mad(g.costs.paidRegistration)}</td></tr>`;
    const head = `<thead><tr><th>Source</th><th>Leads</th><th>Joints</th><th>Qualifiés</th><th>RDV</th><th>Visites</th><th>Inscr. vérifiées</th><th>Déclarées non vérifiées</th><th>Encaissé</th><th>Dépense</th><th>Coût / lead</th><th>Coût / inscription payée</th></tr></thead>`;
    return `${range}<div class="dk-mkt">
      ${m.spend.available ? "" : `<div class="dk-flag">Aucune dépense publicitaire enregistrée sur cette période : les coûts sont <b>indisponibles</b> (et non 0). Importez le rapport Meta ou activez la synchronisation des dépenses (page Integrations).</div>`}
      <section class="dk-panel"><h3>Entonnoir publicité Meta · ${esc(m.from)} → ${esc(m.to)}</h3><div class="dk-funnel">${steps.map(([label, value]) => `<div class="dk-funnel-row"><span>${label}</span><div><i style="width:${Math.max(2, Math.round((value / max) * 100))}%"></i></div><b>${value}</b></div>`).join("")}<div class="dk-funnel-row is-money"><span>Encaissé</span><div></div><b>${mad(meta.collected)}</b></div></div>
        <div class="dk-nums is-wide"><div><b>${mad(m.spend.total)}</b><span>Dépense</span></div><div><b>${mad(meta.costs.lead)}</b><span>Coût / lead</span></div><div><b>${mad(meta.costs.qualified)}</b><span>Coût / qualifié</span></div><div><b>${mad(meta.costs.rdv)}</b><span>Coût / RDV</span></div><div><b>${mad(meta.costs.visit)}</b><span>Coût / visite</span></div><div><b>${mad(meta.costs.paidRegistration)}</b><span>Coût / inscription payée</span></div><div><b>${meta.roas === null ? "indisponible" : `${meta.roas.toFixed(2)}×`}</b><span>Encaissé / dépense</span></div><div><b>${mad(meta.outstanding)}</b><span>Reste à encaisser</span></div></div>
        <p class="dk-muted">« Qualifié » = a eu un RDV, a visité ou est inscrit (même règle que le retour vers Meta). Une inscription est « vérifiée » seulement si elle est liée à une fiche étudiant ; « payée » s'il y a au moins un paiement.</p></section>
      <div class="dk-three">
        <section class="dk-panel"><h3>Adéquation (fit)</h3><p>Hors zone : <b>${meta.fit.wrongCity}</b> (${pct(meta.rates.wrongCity)})</p><p>Non qualifiés (profil, formation, clic par erreur) : <b>${meta.fit.unfit}</b> (${pct(meta.rates.unfit)})</p><p>dont clic par erreur sur la publicité : <b>${meta.fit.misclick || 0}</b> (${pct(meta.rates.misclick)})</p><p>Qualifiés : <b>${meta.fit.qualified}</b></p><p class="dk-muted">Mesure la publicité : le prospect correspondait-il à la formation ?</p></section>
        <section class="dk-panel"><h3>Joignabilité</h3><p>Appelés : <b>${meta.contactability.attempted}</b></p><p>Joints : <b>${meta.contactability.reached}</b> (${pct(meta.rates.contact)})</p><p>Injoignables : <b>${meta.contactability.unreachable}</b> (${pct(meta.rates.unreachable)})</p><p class="dk-muted">Faux numéros ou 3 appels sans réponse.</p></section>
        <section class="dk-panel"><h3>Progression</h3><p>RDV / joints : <b>${pct(meta.rates.booking)}</b></p><p>Visites / RDV : <b>${pct(meta.rates.attendance)}</b></p><p>Inscriptions vérifiées / leads : <b>${pct(meta.rates.registration)}</b></p><p class="dk-muted">Mesure le suivi commercial, séparément de la qualité des leads.</p></section>
      </div>
      <section class="dk-panel"><h3>Par source</h3><div class="dk-scroll"><table class="dk-grid">${head}<tbody>${m.groups.map(groupRow).join("")}${groupRow({ ...m.total, label: "Total" })}</tbody></table></div></section>
      <section class="dk-panel"><h3>Par campagne Meta</h3><div class="dk-scroll"><table class="dk-grid">${head}<tbody>${m.campaigns.map(groupRow).join("") || `<tr><td colspan="12">Aucun lead publicitaire sur la période.</td></tr>`}</tbody></table></div></section>
      <section class="dk-panel"><h3>Sales Desk par canal déclaré</h3><div class="dk-scroll"><table class="dk-grid">${head}<tbody>${m.deskChannels.map(groupRow).join("") || `<tr><td colspan="12">Aucun prospect Sales Desk sur la période.</td></tr>`}</tbody></table></div></section>
      <div class="dk-two"><section class="dk-panel"><h3>Provenance de l'attribution</h3><p>Confirmée par l'API Meta : <b>${m.provenance.api}</b></p><p>Formulaire (identifiants Meta) : <b>${m.provenance.form}</b></p><p>Choisie à la main : <b>${m.provenance.manual}</b></p><p>Déclarée par l'agent (Sales Desk) : <b>${m.provenance.declared}</b></p><p>Inconnue : <b>${m.provenance.none}</b></p><p class="dk-muted">${esc(m.placementNote)}</p></section>
      <section class="dk-panel"><h3>Objections les plus fréquentes</h3>${Object.entries(m.objections).sort((a, b) => b[1] - a[1]).map(([label, value]) => `<p>${esc(label)} : <b>${value}</b></p>`).join("") || `<p class="dk-muted">Aucune.</p>`}</section></div>
    </div>`;
  }

  // ---------------------------------------------------------------- Réglages (admin)
  function settingsView() {
    const cfg = D.data.config;
    const me = D.data.me;
    const lines = (list) => esc(list.join("\n"));
    const days = [["mon", "Lun"], ["tue", "Mar"], ["wed", "Mer"], ["thu", "Jeu"], ["fri", "Ven"], ["sat", "Sam"], ["sun", "Dim"]];
    const goalInputs = (scope, goals) => ["dailyContacts", "weeklyRdv", "monthlyRegistrations"].map((field) => `<input type="number" min="0" max="10000" data-dk-goal="${esc(scope)}" data-field="${field}" value="${goals?.[field] || 0}" aria-label="${field}" />`).join("");
    return `<form class="dk-settings" data-dk-settings>
      <section class="dk-panel"><h3>Activation (déploiement progressif)</h3>
        <label class="dk-check"><input type="checkbox" name="enabled" ${cfg.enabled ? "checked" : ""} ${me.role === "admin" ? "" : "disabled"}/> Activer le Sales Desk pour les agents</label>
        <p class="dk-muted">Agents concernés (aucun coché = tous). L'écran Leads actuel reste disponible pour tout le monde.</p>
        <div class="dk-checks">${D.data.agents.filter((agent) => agent.active).map((agent) => `<label class="dk-check"><input type="checkbox" name="agents" value="${esc(agent.id)}" ${cfg.agents.includes(agent.id) ? "checked" : ""}/> ${esc(agent.name)}</label>`).join("")}</div>
        <p class="dk-muted">Arrêt d'urgence sans déploiement : variable d'environnement <code>SALES_DESK_DISABLED=1</code> sur Hostinger.</p></section>
      <section class="dk-panel"><h3>Listes</h3><div class="dk-lists">
        <label class="dk-field"><span>Villes de la zone (une par ligne). « Autre ville » = hors zone, non qualifié</span><textarea name="cities" rows="6">${lines(cfg.cities)}</textarea></label>
        <label class="dk-field"><span>Niveaux d'études</span><textarea name="levels" rows="6">${lines(cfg.levels)}</textarea></label>
        <label class="dk-field"><span>Canaux (comment le prospect est arrivé)</span><textarea name="channels" rows="6">${lines(cfg.channels)}</textarea></label>
        <label class="dk-field"><span>Raisons « Pas intéressé »</span><textarea name="lostReasons" rows="6">${lines(cfg.lostReasons)}</textarea></label>
        <label class="dk-field"><span>Formations en plus des programmes (Groupes &amp; paiements)</span><textarea name="extraFormations" rows="6">${lines(cfg.extraFormations)}</textarea></label>
      </div><p class="dk-muted">Une ligne par valeur. Retirer une valeur ne modifie aucun prospect existant.</p></section>
      <section class="dk-panel"><h3>Horaires et RDV</h3><div class="dk-row">
        <label class="dk-field is-inline"><span>Premier RDV</span><input type="time" name="open" value="${esc(cfg.hours.open)}" /></label>
        <label class="dk-field is-inline"><span>Dernier RDV</span><input type="time" name="lastSlot" value="${esc(cfg.hours.lastSlot)}" /></label>
        <label class="dk-field is-inline"><span>Créneau</span><select name="slotMinutes">${[15, 20, 30, 45, 60].map((n) => `<option value="${n}" ${cfg.hours.slotMinutes === n ? "selected" : ""}>${n} min</option>`).join("")}</select></label>
        <label class="dk-field is-inline"><span>RDV max par créneau</span><input type="number" min="1" max="50" name="slotCapacity" value="${cfg.slotCapacity}" /></label></div>
        <div class="dk-checks"><span>Fermé le :</span>${days.map(([key, label]) => `<label class="dk-check"><input type="checkbox" name="closedDays" value="${key}" ${cfg.hours.closedDays.includes(key) ? "checked" : ""}/> ${label}</label>`).join("")}</div></section>
      <section class="dk-panel"><h3>Rappels</h3><div class="dk-row">
        <label class="dk-field is-inline"><span>« Cet après-midi »</span><input type="time" name="afternoon" value="${esc(cfg.presets.afternoon)}" /></label>
        <label class="dk-field is-inline"><span>« Demain » à</span><input type="time" name="tomorrow" value="${esc(cfg.presets.tomorrow)}" /></label>
        <label class="dk-field is-inline"><span>Confirmer les RDV la veille à</span><input type="time" name="dayBeforeAt" value="${esc(cfg.confirm.dayBeforeAt)}" /></label>
        <label class="dk-field is-inline"><span>Après BV, proposer un rappel dans (min)</span><input type="number" min="15" name="suggestAfterMinutes" value="${cfg.followUp.suggestAfterMinutes}" /></label>
        <label class="dk-field is-inline"><span>Relance : délai minimum (min)</span><input type="number" min="0" name="minGapMinutes" value="${cfg.followUp.minGapMinutes}" /></label>
        <label class="dk-field is-inline"><span>Alerte « en retard » après (min)</span><input type="number" min="5" name="overdueAfterMinutes" value="${cfg.reminders.overdueAfterMinutes}" /></label></div>
        <label class="dk-check"><input type="checkbox" name="confirmEnabled" ${cfg.confirm.enabled ? "checked" : ""}/> Créer une tâche « Confirmer le RDV » la veille</label>
        <label class="dk-check"><input type="checkbox" name="push" ${cfg.reminders.push ? "checked" : ""}/> Notifications push des rappels (téléphones qui les ont activées)</label>
        <p class="dk-muted">Aucun message n'est jamais envoyé automatiquement aux prospects (ni WhatsApp, ni SMS, ni e-mail).</p></section>
      ${MSG ? messagesSettings(cfg) : ""}
      <section class="dk-panel"><h3>Règles de qualification par formation</h3><p class="dk-muted">Villes acceptées vides = toutes les villes. Ces règles ne servent qu'à indiquer « éligible / à vérifier / non éligible » à partir des réponses du prospect.</p>
        <div class="dk-scroll"><table class="dk-grid is-form"><thead><tr><th>Formation</th><th>Active</th><th>Toutes villes / en ligne</th><th>Villes acceptées (virgules)</th><th>Niveaux acceptés (virgules)</th><th>Public visé / note</th></tr></thead><tbody>${D.data.formations.map((item) => { const rule = item.rule || {}; return `<tr data-dk-rule="${esc(item.id)}"><td>${esc(item.name)}${item.id.startsWith("x-") ? ' <small class="dk-muted">(liste)</small>' : ""}</td><td><input type="checkbox" data-r="active" ${rule.active === false ? "" : "checked"}/></td><td><input type="checkbox" data-r="online" ${rule.online ? "checked" : ""}/></td><td><input data-r="cities" value="${esc((rule.cities || []).join(", "))}" placeholder="Toutes" /></td><td><input data-r="levels" value="${esc((rule.levels || []).join(", "))}" placeholder="Tous" /></td><td><input data-r="note" value="${esc(rule.note || "")}" /></td></tr>`; }).join("") || `<tr><td colspan="6">Ajoutez des programmes dans Groupes &amp; paiements, ou des formations dans les listes ci-dessus.</td></tr>`}</tbody></table></div></section>
      <section class="dk-panel"><h3>Objectifs</h3><div class="dk-scroll"><table class="dk-grid is-form"><thead><tr><th></th><th>Contacts / jour</th><th>RDV / semaine</th><th>Inscriptions / mois</th></tr></thead><tbody>
        <tr><td><b>Équipe (par défaut)</b></td>${goalInputs("team", cfg.goals.team).replace(/<input/g, "<td><input").replace(/\/>/g, "/></td>")}</tr>
        ${D.data.agents.filter((agent) => agent.active).map((agent) => `<tr><td>${esc(agent.name)}</td>${goalInputs(agent.id, cfg.goals.agents?.[agent.id]).replace(/<input/g, "<td><input").replace(/\/>/g, "/></td>")}</tr>`).join("")}</tbody></table></div>
        <p class="dk-muted">0 partout pour un agent = il suit l'objectif d'équipe. Chaque changement est enregistré.</p>
        ${cfg.goalLog.length ? `<details><summary>Historique des objectifs (${cfg.goalLog.length})</summary><ul class="dk-log">${[...cfg.goalLog].reverse().map((item) => `<li>${esc(whenLabel(item.at))} · ${esc(item.by)} · ${esc(item.scope === "team" ? "Équipe" : agentName(item.scope))} · ${esc(item.field)} : ${item.from} → ${item.to}</li>`).join("")}</ul></details>` : ""}</section>
      ${me.role === "admin" ? `<section class="dk-panel"><h3>Permissions du responsable commercial</h3>
        <label class="dk-check"><input type="checkbox" name="managerVerifiesRegistrations" ${cfg.permissions.managerVerifiesRegistrations ? "checked" : ""}/> Peut vérifier les inscriptions (lier à la fiche étudiant)</label>
        <label class="dk-check"><input type="checkbox" name="managerReassigns" ${cfg.permissions.managerReassigns ? "checked" : ""}/> Peut réattribuer les prospects</label>
        <label class="dk-check"><input type="checkbox" name="managerEditsConfig" ${cfg.permissions.managerEditsConfig ? "checked" : ""}/> Peut modifier ces réglages (sauf permissions)</label>
        <p class="dk-muted">Compte responsable : variables <code>CRM_MANAGER_USER</code> / <code>CRM_MANAGER_PASSWORD</code>. Il n'accède qu'au Sales Desk (pas aux dépenses, intégrations ni paiements). Les agents ne voient que leurs prospects. Attribution : chaque prospect appartient à l'agent qui l'a saisi ; le responsable peut réattribuer.</p></section>` : ""}
      <div class="dk-settings-foot"><button type="submit" class="dk-btn is-primary">Enregistrer les réglages</button></div>
    </form>`;
  }
  function msgSlots(messages) {
    const whenOptions = (value) => Object.entries(MSG.SITUATIONS).map(([key, label]) => `<option value="${esc(key)}" ${key === value ? "selected" : ""}>${esc(label)}</option>`).join("");
    return [...messages, { id: "", label: "", when: "", text: "" }].map((item) => `<div class="dk-msg-slot ${item.id ? "" : "is-new"}" data-dk-msg-row data-id="${esc(item.id)}">
      <div class="dk-msg-slot-head"><input data-m="label" maxlength="60" value="${esc(item.label)}" placeholder="${item.id ? "Nom du message" : "Nouveau message : son nom"}" aria-label="Nom du message" />
        <label>Suggéré : <select data-m="when">${whenOptions(item.when)}</select></label></div>
      <label class="dk-msg-files-field" title="Début du nom des fichiers du dossier « CMCG Médias » à joindre (PC des agentes)"><span>📎 Fichiers</span><input data-m="files" maxlength="200" value="${esc((item.files || []).join(", "))}" placeholder="aucun (ex. localisation)" aria-label="Fichiers joints" /></label>
      <textarea data-m="text" rows="${item.id ? 4 : 2}" maxlength="1000" placeholder="${item.id ? "Videz le texte pour supprimer ce message" : "Texte du nouveau message"}" aria-label="Texte du message">${esc(item.text)}</textarea>
    </div>`).join("");
  }
  function messagesSettings(cfg) {
    const place = cfg.center || {};
    return `<section class="dk-panel"><h3>Messages WhatsApp et centre</h3>
      <p class="dk-muted">Ces textes pré-remplissent WhatsApp quand l'agent clique sur un message : il relit et appuie lui-même sur Envoyer. Une seule exception, dans l'application installée sur le PC de l'agent : le message de la situation « RDV fixé » part tout seul, avec ses fichiers, quand l'agent fixe un RDV en laissant la case cochée.</p>
      <div class="dk-row">
        <label class="dk-field is-inline"><span>Nom du centre</span><input name="centerName" maxlength="60" value="${esc(place.name)}" /></label>
        <label class="dk-field is-inline"><span>Administrateur (nommé quand un agent modifie un RDV)</span><input name="adminName" maxlength="40" value="${esc(cfg.adminName || "")}" /></label>
        <label class="dk-field is-inline is-wide"><span>Adresse</span><input name="centerAddress" maxlength="200" value="${esc(place.address)}" placeholder="Rue, quartier, Tanger" /></label>
        <label class="dk-field is-inline is-wide"><span>Lien Google Maps</span><input type="url" name="centerMaps" maxlength="500" value="${esc(place.mapsUrl)}" placeholder="https://maps.app.goo.gl/…" /></label>
        <label class="dk-field is-inline is-wide"><span>Lien de la vidéo d'accès (YouTube, Drive…)</span><input type="url" name="centerVideo" maxlength="500" value="${esc(place.videoUrl)}" placeholder="https://…" /></label>
      </div>
      <p class="dk-muted">Le bouton 📍 Localisation apparaît dès qu'une adresse ou un lien est rempli.</p>
      <div class="dk-msg-edit" data-dk-msg-edit>${msgSlots(cfg.messages || [])}</div>
      <p class="dk-muted">Variables : <code>{prenom}</code> <code>{nom}</code> (nom complet) <code>{agent}</code> <code>{formation}</code> <code>{rdv}</code> (ex. « demain, samedi 12 décembre à 15h00 ») <code>{date}</code> (« samedi 12 décembre ») <code>{heure}</code> (« 15h00 ») <code>{centre}</code> <code>{adresse}</code> <code>{maps}</code> <code>{video}</code> (le lien). <code>{video_localisation}</code> n'écrit rien : sur le PC de l'agente (application CMCG Agent), il joint le fichier vidéo relié dans ⚙ → Location video. La date et l'heure viennent du prochain RDV du prospect. Une ligne dont la date ou le lien est vide est retirée du message. Si deux messages ont la même situation, le premier est suggéré. 15 messages au maximum.</p>
      <p class="dk-muted"><b>Fichiers joints</b> : le début du nom des fichiers à joindre, séparés par des virgules (ex. <code>localisation</code> prend « localisation-plan.jpg » et « localisation-video.mp4 »). Les fichiers sont lus dans le dossier « CMCG Médias » du PC de chaque agente (application CMCG Agent), 5 au maximum par message. Dans WhatsApp : Entrée pour le texte, puis Ctrl + V et Entrée pour les fichiers.</p>
      <button type="button" class="dk-link" data-dk="msg-defaults">Rétablir les messages d'origine</button>
    </section>`;
  }
  function collectMessages(form) {
    return [...form.querySelectorAll("[data-dk-msg-row]")].map((row, index) => {
      const get = (key) => row.querySelector(`[data-m="${key}"]`).value;
      return { id: row.dataset.id || "", label: get("label").trim() || `Message ${index + 1}`, when: get("when"), text: get("text"), files: get("files") };
    }).filter((item) => item.text.trim());
  }
  function collectSettings(form) {
    const fd = new FormData(form);
    const list = (name) => String(fd.get(name) || "").split("\n").map((item) => item.trim()).filter(Boolean);
    const rules = {};
    form.querySelectorAll("[data-dk-rule]").forEach((row) => {
      const get = (key) => row.querySelector(`[data-r="${key}"]`);
      rules[row.dataset.dkRule] = { active: get("active").checked, online: get("online").checked, cities: get("cities").value.split(",").map((item) => item.trim()).filter(Boolean), levels: get("levels").value.split(",").map((item) => item.trim()).filter(Boolean), note: get("note").value };
    });
    const goals = { team: {}, agents: {} };
    form.querySelectorAll("[data-dk-goal]").forEach((input) => {
      const scope = input.dataset.dkGoal;
      const target = scope === "team" ? goals.team : (goals.agents[scope] = goals.agents[scope] || {});
      target[input.dataset.field] = Number(input.value) || 0;
    });
    const body = {
      agents: fd.getAll("agents"), cities: list("cities"), levels: list("levels"), channels: list("channels"), lostReasons: list("lostReasons"), extraFormations: list("extraFormations"),
      hours: { open: fd.get("open"), lastSlot: fd.get("lastSlot"), slotMinutes: Number(fd.get("slotMinutes")), closedDays: fd.getAll("closedDays") },
      slotCapacity: Number(fd.get("slotCapacity")),
      presets: { afternoon: fd.get("afternoon"), tomorrow: fd.get("tomorrow") },
      confirm: { enabled: fd.get("confirmEnabled") === "on", dayBeforeAt: fd.get("dayBeforeAt") },
      followUp: { suggestAfterMinutes: Number(fd.get("suggestAfterMinutes")), minGapMinutes: Number(fd.get("minGapMinutes")) },
      reminders: { push: fd.get("push") === "on", overdueAfterMinutes: Number(fd.get("overdueAfterMinutes")) },
      rules, goals,
    };
    if (form.querySelector("[data-dk-msg-edit]")) {
      body.center = { name: fd.get("centerName"), address: fd.get("centerAddress"), mapsUrl: fd.get("centerMaps"), videoUrl: fd.get("centerVideo") };
      body.adminName = fd.get("adminName");
      body.messages = collectMessages(form);
    }
    if (D.data.me.role === "admin") {
      body.enabled = fd.get("enabled") === "on";
      body.permissions = { managerVerifiesRegistrations: fd.get("managerVerifiesRegistrations") === "on", managerReassigns: fd.get("managerReassigns") === "on", managerEditsConfig: fd.get("managerEditsConfig") === "on" };
    }
    return body;
  }

  // ---------------------------------------------------------------- notifications
  function notifications() {
    const data = D.data;
    if (!data) return { count: 0, items: [] };
    const nowMs = Date.now();
    const open = data.tasks.filter((task) => task.status === "open");
    const overdue = open.filter((task) => task.dueAt && Date.parse(task.dueAt) < nowMs);
    const soon = open.filter((task) => task.dueAt && Date.parse(task.dueAt) >= nowMs && Date.parse(task.dueAt) < nowMs + 60 * 60000);
    const rdvSoon = data.appointments.filter((appt) => ["fixe", "a_confirmer", "confirme"].includes(appt.status) && Date.parse(appt.startAt) >= nowMs && Date.parse(appt.startAt) < nowMs + 24 * 3600000);
    const unscheduled = open.filter((task) => !task.dueAt);
    const unread = data.notices.filter((notice) => !notice.readAt);
    const unassigned = sup() ? data.leads.filter((lead) => !lead.agentId && !["registered", "not_interested", "other_city", "not_qualified", "wrong_number"].includes(lead.status)).length : 0;
    const missed = data.leads.filter((lead) => lead.status === "no_answer" && !(D.tasksBy.get(lead.id) || []).length && Date.parse(lead.lastCallAt || lead.createdAt) < nowMs - 24 * 3600000).length;
    const items = [];
    const said = data.leads.filter((lead) => lead.inbox).length;
    if (said) items.push({ tone: "wa", text: said > 1 ? `${said} prospects ont écrit : messages non lus` : "1 prospect a écrit : message non lu", filter: "messages" });
    if (overdue.length) items.push({ tone: "red", text: `${overdue.length} rappel(s) en retard`, filter: "rappels_retard" });
    if (soon.length) items.push({ tone: "amber", text: `${soon.length} rappel(s) dans l'heure`, view: "today" });
    if (rdvSoon.length) items.push({ tone: "blue", text: `${rdvSoon.length} RDV dans les 24 h`, view: "calendar" });
    if (unscheduled.length) items.push({ tone: "muted", text: `${unscheduled.length} rappel(s) sans date à préciser`, view: "today" });
    if (missed) items.push({ tone: "amber", text: `${missed} relance(s) oubliée(s) (sans réponse depuis 24 h, aucun rappel)`, filter: "sans_reponse" });
    if (unassigned) items.push({ tone: "red", text: `${unassigned} prospect(s) non attribué(s)`, agent: "__none" });
    unread.slice(-15).reverse().forEach((notice) => items.push({ tone: "info", text: notice.text, leadId: notice.leadId, at: notice.at, notice: notice.id }));
    return { count: overdue.length + unread.length + (unassigned ? 1 : 0), items };
  }
  function notifHtml() {
    const n = notifications();
    const pushOn = window.pushInfo?.devices > 0;
    return `<div class="dk-pop-scrim" data-dk="notif"></div><div class="dk-notif" role="dialog" aria-label="Notifications"><div class="dk-pop-head"><strong>Notifications</strong><button type="button" class="dk-icon-btn" data-dk="notif" aria-label="Fermer">${ICON.close}</button></div>
      ${n.items.map((item, i) => `<button type="button" class="dk-notif-item is-${item.tone}" data-dk-notif="${i}"><span>${esc(item.text)}</span>${item.at ? `<small>${esc(ago(item.at))}</small>` : ""}</button>`).join("") || `<p class="dk-muted">Rien de nouveau.</p>`}
      <div class="dk-pop-foot">${D.data.notices.some((notice) => !notice.readAt) ? `<button type="button" class="dk-link" data-dk="notif-read">Tout marquer comme lu</button>` : "<span></span>"}${typeof enablePush === "function" && "Notification" in window ? `<button type="button" class="dk-btn" data-dk="push">${pushOn ? "Notifications du téléphone : activées ✓" : "Activer les notifications du téléphone"}</button>` : ""}</div></div>`;
  }

  // ---------------------------------------------------------------- import (paper backfill)
  function importHtml() {
    const r = D.importReport;
    return `<div class="dk-pop-scrim" data-dk="import-close"></div><div class="dk-pop is-sheet is-wide" role="dialog" aria-label="Importer une fiche papier"><div class="dk-pop-head"><strong>Recopier une fiche papier</strong><button type="button" class="dk-icon-btn" data-dk="import-close" aria-label="Fermer">${ICON.close}</button></div>
      <p class="dk-pop-sub">Collez les lignes depuis Excel ou Google Sheets, dans l'ordre de la fiche : <b>N° (facultatif) · Téléphone · Nom · Niveau · Formation · Ville · Statut</b>. Les numéros déjà connus sont ignorés (pas de doublon). 300 lignes maximum.</p>
      <textarea class="dk-import" data-dk-import rows="8" placeholder="0612345678	Sara	Bac	Comptabilité	Tanger	BV">${esc(D.importText)}</textarea>
      ${r ? `<div class="dk-report"><b>${r.dryRun ? "Vérification" : "Import"} :</b> ${r.created} ${r.dryRun ? "à créer" : "créé(s)"} · ${r.duplicates.length} doublon(s) ignoré(s) · ${r.errors.length} erreur(s)${r.duplicates.length || r.errors.length ? `<ul>${r.duplicates.slice(0, 20).map((item) => `<li>Ligne ${item.line} : ${esc(item.phone)} déjà suivi par ${esc(item.owner)}</li>`).join("")}${r.errors.slice(0, 20).map((item) => `<li>Ligne ${item.line} : ${esc(item.error)}</li>`).join("")}</ul>` : ""}</div>` : ""}
      <div class="dk-pop-foot"><button type="button" class="dk-btn" data-dk="import-check">Vérifier</button><button type="button" class="dk-btn is-primary" data-dk="import-run">Importer</button></div></div>`;
  }

  // ---------------------------------------------------------------- switch between old Leads and the Desk (sales)
  function switchBanner() {
    const panel = document.getElementById("leads");
    if (!panel) return;
    let banner = document.getElementById("deskSwitch");
    const show = currentUser?.role === "sales" && window.deskAccess;
    if (!show) { banner?.remove(); return; }
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "deskSwitch";
      banner.className = "dk-switch";
      banner.setAttribute("dir", "ltr");
      banner.setAttribute("data-i18n-skip", "");
      banner.innerHTML = `<span><b>Nouveau :</b> Sales Desk, vos prospects saisis à la main (fiche papier).</span><button type="button" data-dk-goto-desk>Ouvrir le Sales Desk →</button>`;
      panel.prepend(banner);
    }
  }
  function goDesk() {
    try { localStorage.setItem("cmcg-desk-pref", "desk"); } catch {}
    showPanel("desk");
    load();
  }

  // ---------------------------------------------------------------- events
  document.addEventListener("click", async (event) => {
    if (event.target.closest(".tab[data-tab='desk'], [data-tab-link='desk']")) { load(); return; }
    if (event.target.closest("[data-dk-goto-desk]")) { goDesk(); return; }
    const el = root();
    if (!el || !el.contains(event.target)) return;
    const t = event.target;
    const act = t.closest("[data-dk]")?.dataset.dk;
    const leadIdOf = (node) => node.dataset.id || node.closest("[data-row]")?.dataset.row || "";
    try {
      const tap = t.closest("[data-dk-tap]");
      if (tap) { // log only; the link itself opens the dialer / WhatsApp
        const leadId = tap.dataset.id;
        const template = tap.dataset.template || "";
        const channel = tap.dataset.dkTap;
        const tapped = byId().get(leadId);
        if (tapped && !(channel === "call" ? callNo(tapped) : waNo(tapped))) { event.preventDefault(); toast(NO_NUMBER, "error"); return; }
        deskApi(`/leads/${encodeURIComponent(leadId)}/tap`, { method: "POST", body: { channel, template, ...(waMode() === "app" && !byPhone() ? { pc: true } : {}) } })
          .then((res) => { if (template) afterTap(leadId, res); else touched(leadId, res); }).catch(() => {});
        if (D.pop?.step === "rdv_send") setTimeout(() => { if (D.pop?.step === "rdv_send") closePop(); }, 400);
        if (template) {
          const message = messageById(template);
          const files = filesOf(message);
          if (files.length && typeof window.deskLocalFiles === "function") {
            // The chat opens while the files go on the clipboard: text first (Entrée), then Ctrl+V.
            window.deskLocalFiles(files.map((file) => file.id))
              .then(() => toast(`Dans WhatsApp : Entrée pour le texte, puis Ctrl + V et Entrée pour ${files.length} fichier(s) (${files.map((file) => file.label).join(", ")}).`))
              .catch((error) => toast(`Le texte s'ouvre, mais les fichiers n'ont pas pu être copiés : ${error.message || "erreur"}.`, "error"));
          } else if (message?.files?.length && window.DESK_LOCAL) {
            toast("WhatsApp s'ouvre avec le message. Aucun fichier joint trouvé dans le dossier des médias : seul le texte part.", "error");
          } else {
            toast("WhatsApp s'ouvre avec le message : relisez, puis appuyez sur Entrée.");
          }
        }
        if ((channel === "call" || channel === "wacall") && typeof window.deskUsbCall === "function" && window.deskUsbOn?.()) {
          // Laptop app, phone on the USB cable: the phone dials (SIM call) or opens the
          // WhatsApp chat; voice and microphone stay on the phone and its headset.
          event.preventDefault();
          const viaWa = channel === "wacall";
          toast(viaWa ? "WhatsApp s'ouvre sur le téléphone…" : "Le téléphone compose le numéro…");
          window.deskUsbCall(leadId, viaWa)
            .then((res) => toast(res.ok ? (viaWa ? (res.called ? "Appel WhatsApp lancé sur le téléphone. Notez le résultat ici après l'appel." : "Sur le téléphone, touchez l'icône d'appel de WhatsApp. Notez le résultat ici après l'appel.") : "Appel lancé sur le téléphone. Notez le résultat ici après l'appel.") : res.message || "Le téléphone n'a pas répondu.", res.ok ? "" : "error"))
            .catch((error) => toast(error.message || "Le téléphone n'a pas répondu.", "error"));
          if (!D.pop) openPop(leadId, "pick", null);
          return;
        }
        if (channel === "wacall" && typeof window.deskWaCall === "function") {
          // Laptop app: one click. The app opens the chat, checks on screen that it is
          // this prospect and clicks WhatsApp's call icon; any doubt, it lets the agent click.
          event.preventDefault();
          toast("Appel WhatsApp : ouverture de la discussion…");
          window.deskWaCall(leadId)
            .then((res) => toast(res.called
              ? `Appel WhatsApp lancé${res.callWindow ? "" : " (vérifiez dans WhatsApp qu'il sonne)"}. Notez le résultat ici après l'appel.`
              : res.message || "Cliquez vous-même sur l'icône d'appel dans WhatsApp.", res.called ? "" : "error"))
            .catch((error) => toast(error.message || "L'appel automatique n'a pas fonctionné : cliquez sur l'icône d'appel dans WhatsApp.", "error"))
            .finally(() => { if (!D.pop) openPop(leadId, "pick", null); });
          return;
        }
        if (channel === "wacall") toast("Dans WhatsApp, cliquez sur l'icône d'appel. Notez ensuite le résultat ici.");
        if (channel === "call" || channel === "wacall") setTimeout(() => { if (!D.pop) openPop(leadId, "pick", null); }, 1200);
        if (channel === "whatsapp" && !template && byPhone() && typeof window.deskUsbChat === "function") {
          // Phone on the USB cable: the discussion opens on the phone, not in WhatsApp on this PC.
          event.preventDefault();
          toast("La discussion s'ouvre sur le téléphone…");
          window.deskUsbChat(leadId)
            .then((res) => toast(res.ok ? "Discussion ouverte sur le téléphone." : res.message || "Le téléphone n'a pas répondu.", res.ok ? "" : "error"))
            .catch((error) => toast(error.message || "Le téléphone n'a pas répondu.", "error"));
        }
        // WhatsApp discussion (or the first message): the agent may have written, sent a voice
        // message or talked. The status window is there when she comes back to the app.
        if (channel === "whatsapp" && (!template || messageById(template)?.when === "new")) setTimeout(() => { if (!D.pop && byId().has(leadId)) openPop(leadId, "pick", null, { from: "whatsapp" }); }, 1200);
        return;
      }
      // « Conversation WhatsApp »: the link itself opens it on this PC; here it is only noted.
      const here = t.closest("[data-dk-wa-open]");
      if (here) {
        const leadId = here.dataset.dkWaOpen;
        D.waOpenAt = Date.now(); // what she types next is for WhatsApp, not for the keys of this window
        here.blur();
        deskApi(`/leads/${encodeURIComponent(leadId)}/tap`, { method: "POST", body: { channel: "whatsapp", pc: true } }).then((res) => touched(leadId, res)).catch(() => {});
        if (D.pop && waMode() === "app") toast("La conversation s'ouvre dans WhatsApp. Cette fenêtre vous attend ici.");
        return;
      }
      // Phone on the USB cable: a message or a file of the lists leaves in one click.
      const msgSend = t.closest("[data-dk-msg-send]");
      if (msgSend) { await sendQuick(msgSend.dataset.id, msgSend.dataset.dkMsgSend, false); return; }
      const fileSend = t.closest("[data-dk-file-send]");
      if (fileSend) { await sendFile(fileSend.dataset.id, fileSend.dataset.dkFileSend, fileSend.dataset.label || "Fichier"); return; }
      const fileLink = t.closest("[data-dk-file]");
      if (fileLink) { // laptop app: the link opens the chat; the file goes on the clipboard meanwhile
        if (typeof window.deskLocalFiles !== "function") { event.preventDefault(); return; }
        const leadId = fileLink.dataset.id;
        const label = fileLink.dataset.label || "Fichier";
        window.deskLocalFiles([fileLink.dataset.dkFile])
          .then(() => {
            toast(`« ${label} » est copié : dans WhatsApp, collez avec Ctrl + V puis appuyez sur Entrée.`);
            deskApi(`/leads/${encodeURIComponent(leadId)}/tap`, { method: "POST", body: { channel: "whatsapp", template: "file", label } })
              .then((res) => afterTap(leadId, res)).catch(() => {});
          })
          .catch((error) => toast(error.message || "Le fichier n'a pas pu être copié.", "error"));
        return;
      }
      const copy = t.closest("[data-dk-copy]");
      if (copy) {
        if (await copyText(copy.dataset.dkCopy)) toast(`Numéro copié : ${copy.dataset.dkCopy}`);
        else toast("Copie impossible : sélectionnez le numéro à la main.", "error");
        return;
      }
      if (t.closest("[data-dk-view]")) { setView(t.closest("[data-dk-view]").dataset.dkView); return; }
      if (t.closest("[data-dk-courses]")) { window.deskCourses?.open(); return; }
      if (t.closest("[data-dk-levels]")) { window.deskLevels?.open(); return; }
      if (t.closest("[data-dk-theme]")) { window.CMCGTheme?.set(t.closest("[data-dk-theme]").dataset.dkTheme); syncThemeSwitch(); return; }
      if (t.closest("[data-dk-daybucket]")) { D.dayBucket = t.closest("[data-dk-daybucket]").dataset.dkDaybucket; D.dayMore = false; render(); return; }
      if (t.closest("[data-dk-filter]")) { D.filter = t.closest("[data-dk-filter]").dataset.dkFilter; D.limit = 100; if (D.view !== "table") D.view = "table"; render(); return; }
      if (t.closest("[data-dk-quick]")) { const node = t.closest("[data-dk-quick]"); await openQuick(node.dataset.dkQuick, node, node.dataset.back || "", node.dataset.answer === "1"); return; }
      if (await quickClick(t)) return;
      if (t.closest("[data-dk-status]")) { openPop(t.closest("[data-dk-status]").dataset.dkStatus, "pick", t.closest("[data-dk-status]")); return; }
      if (t.closest("[data-dk-phones]")) { openPop(t.closest("[data-dk-phones]").dataset.dkPhones, "phones", null); return; }
      if (t.closest("[data-dk-use]") && D.pop?.step === "phones") { // WhatsApp or normal call goes to this number
        const [channel, n] = t.closest("[data-dk-use]").dataset.dkUse.split(":");
        keepPhonesTyped();
        if (n === "2" && !D.pop.ph.two.trim()) { root()?.querySelector('[data-dk-ph="2"]')?.focus(); return; }
        D.pop.ph[channel === "wa" ? "wa" : "call"] = Number(n); D.pop.error = ""; render(); return;
      }
      if (t.closest("[data-dk-need-no]")) { // a WhatsApp name: the number is typed in her row
        const id = t.closest("[data-dk-need-no]").dataset.dkNeedNo;
        const input = root()?.querySelector(`tr[data-row="${CSS.escape(id)}"] [data-field="phone"]`);
        toast(NO_NUMBER);
        if (input) input.focus(); else openPop(id, "phones", null);
        return;
      }
      if (t.closest("[data-dk-quickstep]")) { const node = t.closest("[data-dk-quickstep]"); openPop(node.dataset.id, node.dataset.dkQuickstep, node); return; }
      if (t.closest("[data-dk-open]")) { const id = t.closest("[data-dk-open]").dataset.dkOpen; if (D.notifOpen) D.notifOpen = false; await openDrawer(id); return; }
      if (t.closest("[data-dk-interest]")) { // same person, another course: one contact, several interests
        const id = t.closest("[data-dk-interest]").dataset.dkInterest;
        const lead = byId().get(id);
        if (!lead) return;
        const res = await deskApi(`/leads/${encodeURIComponent(id)}/interest`, { method: "POST", body: { formation: D.quick.formation, rev: lead.rev } });
        applyLead(res.lead);
        D.quick = { phone: "", name: "", level: "", formation: "", city: "", action: "", channel: D.quick.channel };
        D.dupe = null; D.dupeFor = "";
        toast("Formation ajoutée à la fiche existante ✓");
        await openDrawer(id);
        return;
      }
      if (t.closest("[data-dk-skip]")) { D.skip.add(t.closest("[data-dk-skip]").dataset.dkSkip); render(); return; }
      if (t.closest("[data-dk-custom]")) { await runAction(D.pop.leadId, { action: "custom", statusId: t.closest("[data-dk-custom]").dataset.dkCustom }); return; }
      if (t.closest("[data-dk-statuses]")) { closePop(); window.deskStatuses?.open(); return; }
      if (t.closest("[data-dk-pick]")) {
        const pick = t.closest("[data-dk-pick]").dataset.dkPick;
        if (DIRECT.has(pick)) { await runAction(D.pop.leadId, { action: pick }); return; }
        D.pop.step = pick; D.pop.error = ""; D.pop.conflict = null; render(); setTimeout(() => root()?.querySelector(".dk-pop [autofocus]")?.focus(), 30); return;
      }
      if (t.closest("[data-dk-step]")) { D.pop.step = t.closest("[data-dk-step]").dataset.dkStep; D.pop.error = ""; render(); return; }
      if (t.closest("[data-dk-rdv-form]")) { // another formation: the message that goes with it is proposed again
        keepRdvTyped(); D.pop.note = popNote(); D.pop.formation = t.closest("[data-dk-rdv-form]").dataset.dkRdvForm; D.pop.rdvMsg = undefined; D.pop.rdvText = undefined; D.pop.rdvEdit = false; D.pop.error = ""; render(); return;
      }
      if (t.closest("[data-dk-day]")) { keepRdvTyped(); D.pop.note = popNote(); D.pop.day = t.closest("[data-dk-day]").dataset.dkDay; D.pop.time = ""; D.pop.conflict = null; render(); return; }
      if (t.closest("[data-dk-time]")) { D.pop.note = popNote(); D.pop.time = t.closest("[data-dk-time]").dataset.dkTime; D.pop.conflict = null; render(); return; }
      // The message of the RDV: its text opened to be changed, or shown as the prospect will read it.
      if (t.closest("[data-dk-rdv-edit]") && D.pop) {
        const typed = root().querySelector("[data-dk-rdv-text]");
        if (typed) D.pop.rdvText = typed.value;
        D.pop.note = popNote(); D.pop.rdvEdit = !D.pop.rdvEdit; render();
        if (D.pop.rdvEdit) root().querySelector("[data-dk-rdv-text]")?.focus();
        return;
      }
      if (t.closest("[data-dk-cb]")) {
        const preset = t.closest("[data-dk-cb]").dataset.dkCb;
        const talked = root().querySelector("[data-dk-cb-talked]")?.checked !== false;
        const payload = { action: "callback", preset, note: popNote(), talked };
        if (preset === "custom") {
          const day = root().querySelector("[data-dk-cb-day]")?.value;
          const time = root().querySelector("[data-dk-cb-time]")?.value;
          if (!day || !time) { D.pop.error = "Choisissez la date et l'heure."; render(); return; }
          payload.at = `${day}T${time}`;
        }
        await runAction(D.pop.leadId, payload);
        return;
      }
      if (t.closest("[data-dk-why]")) { // a ready-made reason: written in the box, she can complete it
        const box = root().querySelector("[data-dk-why-text]");
        if (box) { box.value = t.closest("[data-dk-why]").dataset.dkWhy; D.pop.whyText = box.value; box.focus(); }
        const yes = root().querySelector('[data-dk="why-save"]');
        if (yes) yes.disabled = !whyOk(D.pop.whyText);
        return;
      }
      if (t.closest("[data-dk-reason]")) { D.pop.reason = t.closest("[data-dk-reason]").dataset.dkReason; D.pop.note = popNote(); render(); return; }
      if (t.closest("[data-dk-qual]")) { D.pop.qual = t.closest("[data-dk-qual]").dataset.dkQual; render(); return; }
      if (t.closest("[data-dk-calmode]")) { D.cal.mode = t.closest("[data-dk-calmode]").dataset.dkCalmode; render(); return; }
      if (t.closest("[data-dk-calnav]")) { const step = Number(t.closest("[data-dk-calnav]").dataset.dkCalnav); D.cal.day = step === 0 ? today() : addDays(D.cal.day || today(), step * (D.cal.mode === "week" ? 7 : 1)); render(); return; }
      if (t.closest("[data-dk-calday]")) { D.cal.day = t.closest("[data-dk-calday]").dataset.dkCalday; D.cal.mode = "day"; render(); return; }
      if (t.closest("[data-dk-teamrange]")) { D.teamRange = t.closest("[data-dk-teamrange]").dataset.dkTeamrange; D.team = null; render(); await loadTeam(); return; }
      if (t.closest("[data-dk-task]")) {
        const node = t.closest("[data-dk-task]");
        const body = { action: node.dataset.act, preset: node.dataset.preset };
        if (node.dataset.act === "reschedule") {
          const value = window.prompt("Nouvelle date et heure (AAAA-MM-JJ HH:MM), ou laissez vide pour « date à préciser »", casaLocal(Date.now() + 3600000).replace("T", " "));
          if (value === null) return;
          if (value.trim()) body.at = value.trim().replace(" ", "T"); else body.preset = "unscheduled";
        }
        const res = await deskApi(`/tasks/${encodeURIComponent(node.dataset.dkTask)}`, { method: "POST", body });
        applyLead(res.lead);
        toast("Enregistré ✓");
        await openDrawer(res.lead.id, { quiet: true });
        await load();
        return;
      }
      if (t.closest("[data-dk-appt]")) {
        const node = t.closest("[data-dk-appt]");
        const kind = node.dataset.act;
        const apptId = node.dataset.dkAppt;
        const leadId = (D.drawer?.lead || byId().get(leadIdOf(node)))?.id || "";
        const revOf = () => (byId().get(leadId) || D.drawer?.lead)?.rev; // the list is refreshed after every save; the open window is not
        await withRdvReason(leadId, (rdvReason) => deskApi(`/appointments/${encodeURIComponent(apptId)}`, { method: "POST", body: { action: kind, rev: revOf(), rdvReason } }), async (res, why) => {
          applyLead(res.lead);
          toast(kind === "no_show" ? "Non présenté noté. Une relance est créée : programmez la suite." : kind === "cancel" ? `RDV annulé.${why ? " L'explication est enregistrée." : ""}` : "Enregistré ✓");
          await openDrawer(res.lead.id, { quiet: true });
          await load();
          if (kind === "no_show") openPop(res.lead.id, "callback");
        });
        return;
      }
      if (t.closest("[data-dk-verify]")) {
        const node = t.closest("[data-dk-verify]");
        const lead = byId().get(node.dataset.id);
        const res = await deskApi(`/leads/${encodeURIComponent(node.dataset.id)}/registration`, { method: "POST", body: { studentId: node.dataset.dkVerify, rev: lead?.rev } });
        applyLead(res.lead);
        toast("Inscription vérifiée ✓");
        await openDrawer(node.dataset.id, { quiet: true });
        await load();
        return;
      }
      if (t.closest("[data-dk-notif]")) {
        const item = notifications().items[Number(t.closest("[data-dk-notif]").dataset.dkNotif)];
        D.notifOpen = false;
        if (item?.notice) deskApi("/notices/read", { method: "POST", body: { ids: [item.notice] } }).then(() => load({ quiet: true })).catch(() => {});
        if (item?.leadId && byId().has(item.leadId)) { await openDrawer(item.leadId); return; }
        if (item?.filter) { D.filter = item.filter; D.view = "table"; }
        if (item?.agent) { D.agent = item.agent; D.filter = "tous"; D.view = "table"; }
        if (item?.view) D.view = item.view;
        render();
        return;
      }
      if (!act) return;
      if (act === "reload") return load();
      if (act === "pop-close") return closePop();
      if (act === "drawer-close") return closeDrawer();
      if (act === "rdv-info") return sendRdvInfo(t.closest("[data-dk]").dataset.id);
      if (act === "rdv-resend") { const again = D.pop?.pick || null; const id = D.pop?.leadId; closePop(); if (id) await sendRdvInfo(id, again); return; }
      if (act === "msg-defaults") { // fills the editor only; nothing changes until "Enregistrer"
        const box = el.querySelector("[data-dk-msg-edit]");
        if (box && MSG) { box.innerHTML = msgSlots(MSG.DEFAULT_MESSAGES); toast("Messages d'origine remis : cliquez sur Enregistrer pour les garder."); }
        return;
      }
      if (act === "notif") { D.notifOpen = !D.notifOpen; render(); return; }
      if (act === "notif-read") { await deskApi("/notices/read", { method: "POST", body: {} }); await load(); return; }
      if (act === "push") { await enablePush(); render(); return; }
      if (act === "old-view") { try { localStorage.setItem("cmcg-desk-pref", "leads"); } catch {} showPanel("leads"); return; }
      if (act === "next") { const next = nextItem(); if (next) { if (D.view !== "today") setView("today"); await openDrawer(next.leadId); } return; }
      if (act === "more") { D.limit += 100; render(); return; }
      if (act === "undo") return undoLast();
      if (act === "focus") { setFocus(!focusOn()); render(); return; }
      if (act === "quick-save") return quickSave();
      if (act === "media-open") { await window.deskMediaOpen?.(); return; }
      if (act === "usb-hangup" && typeof window.deskUsbHangUp === "function") {
        if (D.pop) { D.pop.sending = "hangup"; render(); }
        try {
          const res = await window.deskUsbHangUp();
          toast(res.ok ? "Raccroché. Notez le résultat de l'appel." : res.message || "Aucun appel en cours sur le téléphone.", res.ok ? "good" : "error");
        } catch (error) { toast(error.message || "Le téléphone n'a pas répondu.", "error"); }
        if (D.pop) { D.pop.sending = ""; render(); }
        return;
      }
      if (act === "usb-location") {
        const leadId = D.pop?.leadId || t.closest("[data-dk]").dataset.id;
        if (D.pop) { D.pop.sending = "location"; render(); }
        await sendPosition(leadId);
        if (D.pop) { D.pop.sending = ""; render(); }
        return;
      }
      if (act && act.startsWith("voice-")) { await voiceAct(act.slice(6), D.pop?.leadId || t.closest("[data-dk]").dataset.id || ""); return; }
      if (act === "rdv-save" || act === "rdv-force") {
        const day = D.pop.day || activeAppt(D.pop.leadId)?.local.slice(0, 10) || today();
        const agentId = root().querySelector("[data-dk-pop-agent]")?.value || undefined;
        const lead = byId().get(D.pop.leadId);
        const appt = activeAppt(D.pop.leadId);
        const note = popNote();
        const rdvLead = D.pop.leadId;
        // The message she chose for this RDV (its text maybe changed), kept as her choice for the next one.
        const typed = root().querySelector("[data-dk-rdv-text]");
        if (typed) D.pop.rdvText = typed.value;
        const sendPick = rdvPick();
        const wantSend = Boolean(sendPick);
        const formation = rdvFormation(lead);
        if (root().querySelector("[data-dk-rdv-msg]")) { try { localStorage.setItem(RDV_MSG_KEY, rdvChosenKey()); if (formation) localStorage.setItem(rdvKeyFor(formation), rdvChosenKey()); localStorage.removeItem("cmcg-desk-rdv-send"); } catch { /* private mode: the confirmation next time */ } }
        if (formation && foldText(formation) !== foldText(lead.formation)) {
          try { applyLead((await deskApi(`/leads/${encodeURIComponent(rdvLead)}`, { method: "PATCH", body: { formation, rev: lead.rev } })).lead); }
          catch (error) { if (D.pop) { D.pop.error = error.message; render(); } else toast(error.message, "error"); return; }
        }
        if (appt) { // move the existing RDV (history kept): the server asks why
          const at = `${day}T${D.pop.time}`;
          const force = act === "rdv-force";
          try {
            await withRdvReason(rdvLead, (rdvReason) => deskApi(`/appointments/${encodeURIComponent(appt.id)}`, { method: "POST", body: { action: "reschedule", at, note, agentId, force, rev: byId().get(rdvLead)?.rev ?? lead.rev, rdvReason } }), async (res, why) => {
              applyLead(res.lead); D.pop = null; toast(`RDV reporté ✓${why ? " L'explication est enregistrée." : ""}`);
              if (D.drawerId) await openDrawer(D.drawerId, { quiet: true });
              await load();
              if (wantSend) sendRdvInfo(rdvLead, sendPick);
            }, { to: at });
          } catch (error) {
            if (!D.pop) { toast(error.message, "error"); return; }
            if (error.status === 409 && error.data?.canForce) { D.pop.conflict = error.message; render(); } else { D.pop.error = error.message; render(); }
          }
          return;
        }
        const booked = await runAction(D.pop.leadId, { action: "rdv", at: `${day}T${D.pop.time}`, note, agentId, force: act === "rdv-force" });
        if (booked) {
          const seen = celebrate(rdvLead); // WhatsApp comes in front for the send: the party first
          if (wantSend) setTimeout(() => sendRdvInfo(rdvLead, sendPick), seen);
        }
        return;
      }
      if (act === "why-save") {
        const text = (root().querySelector("[data-dk-why-text]")?.value || "").trim();
        D.pop.whyText = text;
        if (!whyOk(text)) { D.pop.error = "Écrivez une vraie explication, en quelques mots."; render(); return; }
        await D.pop.retry(text);
        return;
      }
      if (act === "ni-save") { await runAction(D.pop.leadId, { action: "not_interested", reason: D.pop.reason || "", doNotContact: Boolean(root().querySelector("[data-dk-dnc]")?.checked), note: popNote() }); return; }
      if (act === "city-save") { await runAction(D.pop.leadId, { action: "other_city" }); return; }
      if (act === "level-save") { await runAction(D.pop.leadId, { action: "not_qualified", qualification: "niveau", reason: popNote() }); return; }
      if (act === "visit-save") { await runAction(D.pop.leadId, { action: "visited", note: popNote() }); return; }
      if (act === "mistake-save") { await runAction(D.pop.leadId, { action: "ad_mistake", note: popNote() }); return; }
      if (act === "reopen") { await runAction(t.closest("[data-dk]").dataset.id, { action: "reopen" }); return; }
      if (act === "nq-save") { await runAction(D.pop.leadId, { action: "not_qualified", qualification: D.pop.qual, reason: popNote() }); return; }
      if (act === "reg-save") { await runAction(D.pop.leadId, { action: "registered", note: popNote() }); return; }
      if (act === "note-save") { await runAction(D.pop.leadId, { action: "note", note: popNote() }); return; }
      if (act === "phones-save") { await savePhones(); return; }
      if (act === "wrong-save") { await runAction(D.pop.leadId, { action: "wrong_number" }); return; }
      if (act === "suggest-yes") { const s = D.pop.suggestion; await runAction(D.pop.leadId, { action: "callback", preset: "custom", at: s.at, talked: false }); return; }
      if (act === "wa-read" && typeof window.deskWaRead === "function") {
        const button = t.closest("[data-dk]");
        const leadId = button.dataset.id;
        button.disabled = true;
        toast("Lecture de la discussion dans WhatsApp…");
        try {
          const res = await window.deskWaRead(leadId);
          toast(res.applied ? `Code pub ${res.code} enregistré${res.known ? "" : " (code pas encore connu du CRM)"}.` : res.message || "Aucune « Ref: » trouvée.", res.applied ? "good" : "error");
          if (res.applied) { if (D.drawerId === leadId) await openDrawer(leadId, { quiet: true }); await load(); }
        } finally { button.disabled = false; }
        return;
      }
      if (act === "reply-send") { await sendReply(); return; }
      if (act === "said-read") { await markRead([byId().get(t.closest("[data-dk]").dataset.id)]); return; }
      if (act === "said-read-all") { await markRead(filtered()); return; }
      if (act === "day-more") { D.dayMore = true; render(); return; }
      if (act === "int-add") {
        const input = root().querySelector("[data-dk-int-input]");
        const lead = byId().get(t.closest("[data-dk]").dataset.id);
        if (!input?.value.trim() || !lead) return;
        const res = await deskApi(`/leads/${encodeURIComponent(lead.id)}/interest`, { method: "POST", body: { formation: input.value.trim(), rev: lead.rev } });
        applyLead(res.lead); await openDrawer(lead.id, { quiet: true }); await load(); return;
      }
      if (act === "reg-reject") {
        const reason = window.prompt("Pourquoi refuser cette inscription ?");
        if (reason === null) return;
        const lead = byId().get(t.closest("[data-dk]").dataset.id);
        const res = await deskApi(`/leads/${encodeURIComponent(lead.id)}/registration`, { method: "POST", body: { decision: "reject", reason, rev: lead.rev } });
        applyLead(res.lead); await openDrawer(lead.id, { quiet: true }); await load(); return;
      }
      if (act === "bulk-assign") {
        const agentId = root().querySelector("[data-dk-bulk-agent]")?.value || "";
        const res = await deskApi("/assign", { method: "POST", body: { leadIds: [...D.selected], agentId } });
        D.selected.clear(); toast(`${res.moved} prospect(s) réattribué(s) ✓`); await load(); return;
      }
      if (act === "bulk-clear") { D.selected.clear(); render(); return; }
      if (act === "import") { D.importOpen = true; renderImport(); return; }
      if (act === "import-close") { D.importOpen = false; D.importReport = null; renderImport(); return; }
      if (act === "import-check" || act === "import-run") {
        D.importText = root().querySelector("[data-dk-import]")?.value || "";
        const dryRun = act === "import-check";
        const report = await deskApi("/import", { method: "POST", body: { text: D.importText, dryRun } });
        D.importReport = { ...report, dryRun };
        if (!dryRun && report.created) { D.importText = ""; toast(`${report.created} prospect(s) importé(s) ✓`); await load(); }
        renderImport();
        return;
      }
      if (act === "mkt-load") {
        D.mktRange = { from: root().querySelector('[data-dk-mkt="from"]').value, to: root().querySelector('[data-dk-mkt="to"]').value };
        D.mkt = null; render(); await loadMarketing(); return;
      }
    } catch (error) {
      toast(error.message, "error");
      if (error.status === 409 && error.data?.conflict) load({ quiet: true });
    }
  });
  function renderImport() { render(); }
  document.addEventListener("input", (event) => {
    const t = event.target;
    if (!root()?.contains(t)) return;
    if (t.matches("[data-dk-search]")) {
      D.search = t.value;
      clearTimeout(D.searchTimer);
      D.searchTimer = setTimeout(() => {
        const pos = t.selectionStart;
        D.limit = 100;
        render();
        const input = root().querySelector("[data-dk-search]");
        input?.focus();
        input?.setSelectionRange(pos, pos);
      }, 150);
      return;
    }
    if (t.matches("[data-dk-why-text]") && D.pop) {
      D.pop.whyText = t.value;
      const yes = root().querySelector('[data-dk="why-save"]');
      if (yes) yes.disabled = !whyOk(t.value);
      return;
    }
    if (t.matches("[data-q]")) {
      D.quick[t.dataset.q] = t.value;
      if (t.dataset.q === "phone") { D.quick.ref = ""; checkDupe(t.value); }
    }
  });
  document.addEventListener("change", async (event) => {
    const t = event.target;
    if (!root()?.contains(t)) return;
    try {
      markEmpty(t);
      // A list driven with the keyboard is saved when she leaves the cell or presses Entrée.
      if (t.matches("select.dk-cell") && keyedCell === t && document.activeElement === t) { waitingCells.add(t); return; }
      if (t.matches(".dk-cell")) { waitingCells.delete(t); await saveField(t); return; }
      if (t.matches("[data-q]")) { D.quick[t.dataset.q] = t.value; return; }
      if (t.matches("[data-dk-agent]")) { D.agent = t.value; render(); return; }
      if (t.matches("[data-dk-col]")) { D.columns[t.dataset.dkCol] = t.checked; try { localStorage.setItem("cmcg-desk-cols", JSON.stringify(D.columns)); } catch {} render(); return; }
      if (t.matches("[data-dk-sel]")) { if (t.checked) D.selected.add(t.dataset.dkSel); else D.selected.delete(t.dataset.dkSel); render(); return; }
      if (t.matches("[data-dk-daypick]")) { D.pop.note = popNote(); D.pop.day = t.value; D.pop.time = ""; render(); return; }
      // Another message for this RDV: its own text, not the one changed for the previous choice.
      if (t.matches("[data-dk-rdv-msg]") && D.pop) { D.pop.note = popNote(); D.pop.rdvMsg = t.value; D.pop.rdvText = undefined; D.pop.rdvEdit = false; render(); root().querySelector("[data-dk-rdv-msg]")?.focus(); return; }
      if (t.matches("[data-dk-assign]")) {
        const res = await deskApi(`/leads/${encodeURIComponent(t.dataset.dkAssign)}/assign`, { method: "POST", body: { agentId: t.value } });
        applyLead(res.lead); toast("Réattribué ✓"); await openDrawer(res.lead.id, { quiet: true }); await load(); return;
      }
      if (t.matches("[data-dk-dnc-toggle]")) {
        const id = t.dataset.dkDncToggle;
        const on = t.checked;
        await withRdvReason(id, (rdvReason) => deskApi(`/leads/${encodeURIComponent(id)}`, { method: "PATCH", body: { doNotContact: on, rev: byId().get(id)?.rev, rdvReason } }),
          async (res) => { applyLead(res.lead); await openDrawer(id, { quiet: true }); await load(); }, { label: "Ne plus contacter" });
        return;
      }
    } catch (error) {
      toast(error.message, "error");
      if (error.status === 409) load({ quiet: true });
    }
  });
  document.addEventListener("submit", async (event) => {
    if (!event.target.matches("[data-dk-settings]")) return;
    event.preventDefault();
    try {
      await deskApi("/config", { method: "POST", body: collectSettings(event.target) });
      toast("Réglages enregistrés ✓");
      await load();
      if (typeof window.load === "function") window.load().catch?.(() => {});
    } catch (error) { toast(error.message, "error"); }
  });
  document.addEventListener("keydown", (event) => {
    if (!panelActive() || !root()) return;
    const t = event.target;
    if (t.matches?.("select.dk-cell") && !["Tab", "Shift", "Control", "Alt", "Meta", "Escape", "Enter"].includes(event.key)) keyedCell = t;
    if (event.key === "Escape") {
      if (t.matches?.(".dk-cell")) { const lead = byId().get(t.dataset.id); if (lead) t.value = t.dataset.field === "phone" ? lead.phoneDisplay : lead[t.dataset.field] || ""; markEmpty(t); waitingCells.delete(t); t.blur(); return; }
      if (D.importOpen) { D.importOpen = false; renderImport(); return; }
      if (D.pop) { closePop(); return; }
      if (D.notifOpen) { D.notifOpen = false; render(); return; }
      if (D.drawer) { closeDrawer(); return; }
    }
    if (t.matches?.("[data-q]") && event.key === "Enter") { event.preventDefault(); D.quick[t.dataset.q] = t.value; quickSave(); return; }
    if ((t.matches?.("input.dk-cell") || t.matches?.("select.dk-cell")) && event.key === "Enter") {
      if (t.tagName === "INPUT") event.preventDefault();
      const field = t.dataset.field;
      const rows = [...root().querySelectorAll("tbody tr[data-row]")];
      const at = rows.findIndex((row) => row.dataset.row === t.dataset.id);
      t.blur(); // an input saves on change, a list when she leaves the cell
      const next = rows[at + (event.shiftKey ? -1 : 1)];
      setTimeout(() => root().querySelector(`tr[data-row="${CSS.escape(next?.dataset.row || "")}"] [data-field="${field}"]`)?.focus(), 0);
      return;
    }
    if (t.matches?.("[data-dk-reply]") && event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendReply(); return; }
    if (D.pop?.step === "pick" && Date.now() - (D.waOpenAt || 0) > 6000 && !["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const pick = ALL_PICKS.find((item) => item[3] === event.key.toLowerCase());
      if (pick) { event.preventDefault(); root().querySelector(`[data-dk-pick="${pick[0]}"]`)?.click(); return; }
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !["INPUT", "TEXTAREA"].includes(t.tagName) && D.undo.length) { event.preventDefault(); undoLast(); }
  });
  window.addEventListener("focus", () => { D.waOpenAt = 0; }); // back from WhatsApp: the keys are hers again
  document.addEventListener("focusout", (event) => {
    const cell = event.target;
    if (cell?.matches?.("select.dk-cell")) { if (keyedCell === cell) keyedCell = null; commitCell(cell); }
    setTimeout(() => { if (D.pendingRender && !editing()) render(); }, 200);
  });
  // The mouse opens the list and picks in it: that choice is saved at once.
  document.addEventListener("pointerdown", (event) => { if (event.target.closest?.("select.dk-cell")) keyedCell = null; }, true);

  // Deep links (#view=desk&lead=…) from reminder notifications.
  function deepLink() {
    const hash = window.location.hash.slice(1);
    if (!hash.startsWith("view=desk")) return;
    const lead = new URLSearchParams(hash.split("&").slice(1).join("&")).get("lead");
    if (!lead) return;
    history.replaceState(null, "", `${window.location.pathname}#view=desk`);
    const open = () => (D.data ? openDrawer(lead) : setTimeout(open, 400));
    open();
  }
  window.addEventListener("hashchange", () => { if (window.location.hash.includes("view=desk")) { if (!panelActive()) showPanel("desk", false); load(); deepLink(); } });
  // Local agent app: refresh after a WhatsApp capture (quiet, never while typing).
  window.deskReload = () => load({ quiet: true });
  // Local agent app: she is in one of the Desk's windows, or recording a voice message
  // (the « nouveau prospect » window waits for her to finish).
  window.deskBusy = () => Boolean(D.pop || D.voice || D.voiceBusy);
  // Local agent app: a WhatsApp call was started from the « nouveau prospect » window. The
  // status window of that prospect waits here, to note the result. False: not possible yet.
  window.deskShowStatus = async (leadId) => {
    if (!D.data || !byId().has(leadId)) await load({ quiet: true });
    if (!D.data || !byId().has(leadId)) return false;
    if (D.pop) return D.pop.leadId === leadId;
    if (!panelActive()) showPanel("desk", false);
    openPop(leadId, "pick", null);
    return true;
  };
  navigator.serviceWorker?.addEventListener?.("message", (event) => {
    const message = event.data || {};
    if (message.type === "cmcg-open" && String(message.url || "").includes("view=desk")) { window.location.hash = message.url.split("#")[1]; }
    if (message.type === "cmcg-push" && String(message.data?.tag || "").startsWith("desk-")) load({ quiet: true });
  });

  // Start: wait for app.js to load the CRM state, then open the Desk if it is the
  // agent's screen (enabled for her and not switched back to the old Leads screen).
  const waitForState = setInterval(() => {
    if (typeof state === "undefined" || !state) return;
    clearInterval(waitForState);
    switchBanner();
    let pref = "";
    try { pref = localStorage.getItem("cmcg-desk-pref") || ""; } catch {}
    const hash = window.location.hash;
    const wantsDesk = hash.includes("view=desk") || (currentUser?.role === "sales" && window.deskAccess && pref !== "leads" && !/[&?](lead|call)=/.test(hash)) || currentUser?.role === "manager";
    if (wantsDesk && (window.deskAccess || currentUser?.role === "admin")) { showPanel("desk", false); load(); deepLink(); }
    else if (panelActive()) load();
  }, 300);
  // Quiet refresh every 60 s while the Desk is open (never while typing).
  setInterval(() => { if (panelActive() && !document.hidden) load({ quiet: true }); }, 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && panelActive()) load({ quiet: true }); });
})();
