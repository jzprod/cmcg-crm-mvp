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
  const sup = () => Boolean(D.data?.me?.supervisor);
  const byId = () => D.byId || new Map();

  const STATUS_LABEL = { new: "Nouveau", no_answer: "Sans réponse", callback: "À rappeler", contacted: "En discussion", booked: "RDV", visited: "Visité", registered: "Inscrit", not_interested: "Pas intéressé", other_city: "Autre ville", not_qualified: "Non qualifié", wrong_number: "Numéro incorrect" };
  const TONE = { new: "neutral", no_answer: "warn", callback: "warn", contacted: "info", booked: "blue", visited: "teal", registered: "good", not_interested: "muted", other_city: "muted", not_qualified: "muted", wrong_number: "bad" };
  const PICKS = [
    ["rdv", "RDV", "blue", "r", "Fixer la date et l'heure"],
    ["bv", "BV", "warn", "b", "Boîte vocale"],
    ["no_answer", "Sans réponse", "warn", "s", "Ça sonne, personne"],
    ["callback", "À rappeler", "warn", "a", "Programmer un rappel"],
    ["interested", "Intéressé", "info", "i", "A répondu, en discussion"],
    ["not_interested", "Pas intéressé", "muted", "p", "Raison facultative"],
    ["other_city", "Autre ville", "muted", "v", "Selon la formation"],
    ["registered", "Inscrit", "good", "n", "À vérifier par le responsable"],
  ];
  const MORE = [["busy", "Occupé"], ["wrong_number", "Numéro incorrect"], ["not_qualified", "Non qualifié"], ["note", "Ajouter une note"]];
  const DIRECT = new Set(["bv", "no_answer", "busy", "interested"]);
  const EVENT_LABEL = {
    created: "Prospect ajouté", assigned: "Attribué", reassigned: "Réattribué", attempt: "Appel", tap: "Lien ouvert", note: "Note",
    callback_scheduled: "Rappel programmé", callback_completed: "Rappel effectué", rdv_booked: "RDV fixé", rdv_rescheduled: "RDV reporté",
    rdv_confirmed: "RDV confirmé", rdv_to_confirm: "RDV à confirmer", rdv_cancelled: "RDV annulé", rdv_no_show: "Non présenté", rdv_attended: "Visite effectuée",
    registration_requested: "Inscription signalée", registration_verified: "Inscription vérifiée", registration_rejected: "Inscription refusée",
    qualification: "Qualification", edited: "Modifié", interest_added: "Nouvelle formation d'intérêt", do_not_contact: "Ne plus contacter",
    task_done: "Tâche terminée", task_cancelled: "Tâche annulée", task_rescheduled: "Tâche reprogrammée", updated: "Statut", reminded: "Rappel",
  };
  const FIELD_LABEL = { phone: "Téléphone", name: "Nom", level: "Niveau", formation: "Formation", formationId: "Formation", city: "Ville", channel: "Canal", notes: "Remarque" };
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
    if (quiet && editing()) { D.pendingRender = true; return; }
    render();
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
  const telHref = (lead) => `tel:+${lead.phone}`;
  const waHref = (lead) => `https://wa.me/${lead.phone}`;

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
    if (lead.registration?.status === "pending" && lead.status !== "registered") return "Inscription à vérifier";
    if (lead.status === "registered") return lead.studentId ? "Inscrit ✓" : "Inscrit";
    if (lead.status === "no_answer" && lead.outcome?.code === "voicemail") return "BV";
    if (lead.status === "no_answer" && lead.outcome?.code === "busy") return "Occupé";
    return STATUS_LABEL[lead.status] || lead.status;
  }
  function statusTone(lead) {
    if (lead.registration?.status === "pending" && lead.status !== "registered") return "good-soft";
    return TONE[lead.status] || "neutral";
  }
  function statusSub(lead) {
    const bits = [];
    const appt = activeAppt(lead.id);
    if (appt) bits.push(`RDV ${whenLabel(appt.local, { local: true })}${appt.status === "confirme" ? " ✓" : ""}`);
    const task = openTasks(lead.id).find((item) => item.type !== "confirm_rdv");
    if (task) bits.push(task.dueAt ? `${Date.parse(task.dueAt) < Date.now() ? "⚠ " : ""}Rappel ${whenLabel(task.dueAt)}` : "Rappel : date à préciser");
    if (appt && UNREACHED_OUTCOME(lead) && lead.status === "booked") bits.push(lead.outcome.code === "voicemail" ? "dernier appel : BV" : "dernier appel : sans réponse");
    if (lead.callAttempts > 1 && ["no_answer", "callback"].includes(lead.status)) bits.push(`${lead.callAttempts} essais`);
    if (lead.status === "not_interested" && lead.lostReason) bits.push(lead.lostReason);
    if (lead.doNotContact) bits.push("Ne plus contacter");
    return bits.join(" · ");
  }
  function UNREACHED_OUTCOME(lead) { return ["no_answer", "voicemail", "busy"].includes(lead.outcome?.code); }
  const chip = (lead) => `<span class="dk-chip is-${statusTone(lead)}">${esc(statusLabel(lead))}</span>`;

  // ---------------------------------------------------------------- filters
  function counts() {
    const out = {};
    (D.data?.vocab.filters || []).forEach(([key]) => { out[key] = 0; });
    scoped().forEach((lead) => lead.flags.forEach((flag) => { out[flag] = (out[flag] || 0) + 1; }));
    return out;
  }
  function scoped() {
    const leads = D.data?.leads || [];
    if (!sup() || !D.agent) return leads;
    return leads.filter((lead) => (D.agent === "__none" ? !lead.agentId : lead.agentId === D.agent));
  }
  function filtered() {
    const query = D.search.trim().toLocaleLowerCase("fr");
    const digits = query.replace(/\D/g, "");
    return scoped().filter((lead) => {
      if (D.filter !== "tous" && !lead.flags.includes(D.filter)) return false;
      if (!query) return true;
      if (digits.length >= 3 && (lead.phone.includes(digits.replace(/^0/, "")) || lead.phoneRaw.replace(/\D/g, "").includes(digits))) return true;
      const text = [lead.name, lead.formation, lead.city, lead.level, statusLabel(lead), lead.channel, sup() ? agentName(lead.agentId) : "", lead.notes].join(" ").toLocaleLowerCase("fr");
      return text.includes(query);
    }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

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
    el.innerHTML = `${headerHtml()}<div class="dk-body">${(views[D.view] || tableView)()}</div>${D.drawer ? drawerHtml() : ""}${D.pop ? popHtml() : ""}${D.notifOpen ? notifHtml() : ""}${D.importOpen ? importHtml() : ""}${datalists()}`;
    const sheet = el.querySelector(".dk-sheet");
    if (sheet) sheet.scrollTop = scroll;
    if (D.pop) positionPop();
    switchBanner();
  }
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
        ${me.role === "sales" ? `<button type="button" class="dk-link" data-dk="old-view" title="Revenir à l'écran Leads (formulaire)">Écran Leads</button>` : ""}
        <button type="button" class="dk-icon-btn" data-dk="notif" aria-label="Notifications">${ICON.bell}${notif.count ? `<b class="dk-badge is-red">${notif.count}</b>` : ""}</button>
        <button type="button" class="dk-next" data-dk="next" ${next ? "" : "disabled"} title="${esc(next ? next.reason : "Rien en attente")}">PROSPECT SUIVANT ${ICON.arrow}</button>
      </div>
    </header>${D.data.config.enabled || me.role !== "admin" ? "" : `<div class="dk-flag">Le Sales Desk est <b>désactivé pour les agents</b> (vous le voyez en tant qu'admin). Activez-le dans Réglages, pour tous ou pour quelques agents.</div>`}`;
  }
  const ICON = {
    bell: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6V11a7 7 0 0 0-5.5-6.84V3a1.5 1.5 0 0 0-3 0v1.16A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2Z"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 11h11.2l-4.6-4.6L13 5l7 7-7 7-1.4-1.4 4.6-4.6H5v-2Z"/></svg>',
    call: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1L6.6 10.8Z"/></svg>',
    wa: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.15l-.3-.18-3 .78.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.25-.12-1.46-.72-1.69-.8-.23-.08-.39-.12-.56.12-.16.25-.64.8-.78.97-.14.16-.29.18-.54.06a6.7 6.7 0 0 1-3.3-2.9c-.25-.43.25-.4.71-1.33a.45.45 0 0 0-.02-.43c-.06-.12-.56-1.35-.77-1.85-.2-.48-.41-.42-.56-.42h-.48a.92.92 0 0 0-.66.31 2.8 2.8 0 0 0-.87 2.07 4.86 4.86 0 0 0 1.02 2.58 11.1 11.1 0 0 0 4.25 3.76c1.58.68 2.2.74 2.99.62.48-.07 1.46-.6 1.67-1.18.2-.58.2-1.07.14-1.18-.06-.1-.22-.16-.47-.28Z"/></svg>',
    open: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6 1.4-1.4 7.4 7.4-7.4 7.4L9 18Z"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4 6.4 5Z"/></svg>',
  };
  function datalists() {
    const cfg = D.data.config;
    const opts = (list) => list.map((item) => `<option value="${esc(item)}"></option>`).join("");
    return `<datalist id="dk-levels">${opts(cfg.levels)}</datalist><datalist id="dk-cities">${opts(cfg.cities)}</datalist><datalist id="dk-forms">${opts(D.data.formations.filter((item) => item.active).map((item) => item.name))}</datalist><datalist id="dk-channels">${opts(cfg.channels)}</datalist>`;
  }
  function contactLinks(lead, { labels = false } = {}) {
    if (lead.doNotContact) return `<span class="dk-dnc" title="Le prospect a demandé à ne plus être contacté">Ne plus contacter</span>`;
    return `<a class="dk-act is-call" href="${telHref(lead)}" data-dk-tap="call" data-id="${lead.id}" aria-label="Appeler ${esc(lead.name)}">${ICON.call}${labels ? "<span>Appeler</span>" : ""}</a>`
      + `<a class="dk-act is-wa" href="${waHref(lead)}" target="_blank" rel="noopener" data-dk-tap="whatsapp" data-id="${lead.id}" aria-label="WhatsApp ${esc(lead.name)}">${ICON.wa}${labels ? "<span>WhatsApp</span>" : ""}</a>`;
  }

  // ---------------------------------------------------------------- VIEW A: Tableau des prospects
  function filterBar() {
    const c = counts();
    const agents = sup() ? `<label class="dk-select"><span class="sr-only">Agent</span><select data-dk-agent><option value="">Tous les agents</option>${D.data.agents.map((agent) => `<option value="${esc(agent.id)}" ${D.agent === agent.id ? "selected" : ""}>${esc(agent.name)}</option>`).join("")}<option value="__none" ${D.agent === "__none" ? "selected" : ""}>Non attribués</option></select></label>` : "";
    return `<div class="dk-toolbar">
      <label class="dk-search"><span class="sr-only">Rechercher</span><input type="search" data-dk-search placeholder="Rechercher : téléphone, nom, formation, ville, statut${sup() ? ", agent" : ""}…" value="${esc(D.search)}" autocomplete="off" /></label>
      ${agents}
      <button type="button" class="dk-btn is-ghost" data-dk="undo" ${D.undo.length ? "" : "disabled"} title="Annuler la dernière modification (Ctrl+Z)">↶ Annuler</button>
      <button type="button" class="dk-btn is-ghost" data-dk="import" title="Recopier une fiche papier">Importer une fiche</button>
      ${sup() ? `<details class="dk-cols"><summary class="dk-btn is-ghost">Colonnes</summary><div>${[["agent", "Agent"], ["channel", "Canal"], ["created", "Reçu le"], ["next", "Prochaine action"]].map(([key, label]) => `<label><input type="checkbox" data-dk-col="${key}" ${colOn(key) ? "checked" : ""}/> ${label}</label>`).join("")}</div></details>` : ""}
    </div>
    <div class="dk-filters" role="tablist" aria-label="Filtres">${D.data.vocab.filters.map(([key, label]) => `<button type="button" role="tab" aria-selected="${D.filter === key}" class="${D.filter === key ? "is-active" : ""}${key === "rappels_retard" && c[key] ? " is-alert" : ""}" data-dk-filter="${key}">${esc(label)} <b>${c[key] || 0}</b></button>`).join("")}</div>`;
  }
  function colOn(key) {
    if (D.columns[key] !== undefined) return D.columns[key];
    return key === "agent" && sup();
  }
  function extraCols() { return ["agent", "channel", "created", "next"].filter(colOn); }
  function tableView() {
    const rows = filtered();
    const shown = rows.slice(0, D.limit);
    const extra = extraCols();
    const head = { agent: "Agent", channel: "Canal", created: "Reçu le", next: "Prochaine action" };
    const bulk = sup() && D.data.me.canReassign && D.selected.size
      ? `<div class="dk-bulk"><b>${D.selected.size}</b> sélectionné(s) · Réattribuer à <select data-dk-bulk-agent>${D.data.agents.filter((agent) => agent.active).map((agent) => `<option value="${esc(agent.id)}">${esc(agent.name)}</option>`).join("")}</select><button type="button" class="dk-btn" data-dk="bulk-assign">Réattribuer</button><button type="button" class="dk-link" data-dk="bulk-clear">Effacer</button></div>` : "";
    return `${filterBar()}${bulk}
    <p class="dk-hint">Saisissez comme sur la fiche papier. <b>Entrée</b> enregistre la ligne et passe à la suivante. Cliquez le statut pour RDV, BV, À rappeler…</p>
    <div class="dk-sheet" role="region" aria-label="Tableau des prospects" tabindex="-1">
      <table class="dk-table">
        <thead><tr>${sup() && D.data.me.canReassign ? `<th class="c-sel"><span class="sr-only">Sélection</span></th>` : ""}<th class="c-no">N°</th><th class="c-phone">Téléphone</th><th class="c-name">Nom</th><th class="c-level">Niveau / Étude</th><th class="c-form">Formation</th><th class="c-city">Ville</th><th class="c-status">Statut</th>${extra.map((key) => `<th class="c-${key}">${head[key]}</th>`).join("")}<th class="c-act"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody>${quickRow(extra.length)}${shown.map((lead, i) => rowHtml(lead, i + 1)).join("") || `<tr class="dk-none"><td colspan="${10 + extra.length}">${D.search || D.filter !== "tous" ? "Aucun prospect pour ce filtre." : "Aucun prospect pour l'instant : saisissez le premier sur la ligne du haut."}</td></tr>`}</tbody>
      </table>
    </div>
    ${rows.length > shown.length ? `<button type="button" class="dk-more" data-dk="more">Afficher ${Math.min(100, rows.length - shown.length)} de plus (${rows.length - shown.length} restants)</button>` : ""}`;
  }
  function quickRow(extraCount) {
    const q = D.quick || (D.quick = { phone: "", name: "", level: "", formation: "", city: "", action: "", channel: "" });
    const dupe = D.dupe && D.dupeFor === q.phone ? dupeHtml(D.dupe) : "";
    return `<tr class="dk-quick">${sup() && D.data.me.canReassign ? "<td></td>" : ""}<td class="c-no"><span class="dk-plus">+</span></td>
      <td class="c-phone"><input class="dk-in" data-q="phone" type="tel" inputmode="tel" autocomplete="off" placeholder="06 …" value="${esc(q.phone)}" aria-label="Téléphone du nouveau prospect" /></td>
      <td class="c-name"><input class="dk-in" data-q="name" autocomplete="off" placeholder="Prénom" value="${esc(q.name)}" aria-label="Nom" /></td>
      <td class="c-level"><input class="dk-in" data-q="level" list="dk-levels" autocomplete="off" placeholder="Niveau" value="${esc(q.level)}" aria-label="Niveau d'études" /></td>
      <td class="c-form"><input class="dk-in" data-q="formation" list="dk-forms" autocomplete="off" placeholder="Formation" value="${esc(q.formation)}" aria-label="Formation" /></td>
      <td class="c-city"><input class="dk-in" data-q="city" list="dk-cities" autocomplete="off" placeholder="Ville" value="${esc(q.city)}" aria-label="Ville" /></td>
      <td class="c-status"><select class="dk-in" data-q="action" aria-label="Statut"><option value="">Statut…</option>${PICKS.map(([key, label]) => `<option value="${key}" ${q.action === key ? "selected" : ""}>${label}</option>`).join("")}</select></td>
      ${"<td></td>".repeat(extraCount)}
      <td class="c-act"><button type="button" class="dk-btn is-primary" data-dk="quick-save" ${D.dupe?.blocking && D.dupeFor === q.phone ? "disabled" : ""}>Ajouter ↵</button></td></tr>${dupe ? `<tr class="dk-dupe-row"><td colspan="${10 + extraCount}">${dupe}</td></tr>` : ""}`;
  }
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
  function rowHtml(lead, number) {
    const state = D.saving[lead.id] || "";
    const extra = extraCols().map((key) => {
      if (key === "agent") return `<td class="c-agent"><span class="dk-agent" style="--c:${agentColor(lead.agentId)}">${esc(agentName(lead.agentId))}</span></td>`;
      if (key === "channel") return `<td class="c-channel"><input class="dk-cell" data-field="channel" data-id="${lead.id}" list="dk-channels" value="${esc(lead.channel)}" aria-label="Canal" /></td>`;
      if (key === "created") return `<td class="c-created">${esc(whenLabel(lead.createdAt))}</td>`;
      return `<td class="c-next">${esc(D.data.vocab.nextActions[lead.nextAction?.type] || "")}${lead.nextAction?.dueAt ? ` · ${esc(whenLabel(lead.nextAction.dueAt))}` : ""}</td>`;
    }).join("");
    const cell = (field, value, attrs = "") => `<input class="dk-cell" data-field="${field}" data-id="${lead.id}" value="${esc(value)}" ${attrs} />`;
    return `<tr data-row="${lead.id}" class="${D.drawerId === lead.id ? "is-open" : ""}${lead.doNotContact ? " is-dnc" : ""}">
      ${sup() && D.data.me.canReassign ? `<td class="c-sel"><input type="checkbox" data-dk-sel="${lead.id}" ${D.selected.has(lead.id) ? "checked" : ""} aria-label="Sélectionner" /></td>` : ""}
      <td class="c-no"><button type="button" class="dk-no" data-dk-open="${lead.id}" title="Ouvrir la fiche">${number}</button><span class="dk-save is-${state}" title="${state === "saving" ? "Enregistrement…" : state === "saved" ? "Enregistré" : state === "error" ? "Non enregistré" : state === "conflict" ? "Modifié par quelqu'un d'autre" : ""}"></span></td>
      <td class="c-phone">${cell("phone", lead.phoneDisplay, 'type="tel" inputmode="tel" aria-label="Téléphone"')}</td>
      <td class="c-name">${cell("name", lead.name, 'placeholder="Prénom" aria-label="Nom"')}</td>
      <td class="c-level">${cell("level", lead.level, 'list="dk-levels" placeholder="Niveau" aria-label="Niveau"')}</td>
      <td class="c-form">${cell("formation", lead.formation, 'list="dk-forms" placeholder="Formation" aria-label="Formation"')}${lead.interests.length > 1 ? `<span class="dk-more-int" title="${esc(lead.interests.map((item) => item.formation).join(", "))}">+${lead.interests.length - 1}</span>` : ""}</td>
      <td class="c-city">${cell("city", lead.city, 'list="dk-cities" placeholder="Ville" aria-label="Ville"')}</td>
      <td class="c-status"><button type="button" class="dk-status" data-dk-status="${lead.id}" aria-label="Changer le statut">${chip(lead)}<small>${esc(statusSub(lead))}</small>${lead.notes ? `<em>${esc(lead.notes)}</em>` : ""}</button></td>
      ${extra}
      <td class="c-act">${contactLinks(lead)}<button type="button" class="dk-act" data-dk-open="${lead.id}" aria-label="Voir la fiche et l'historique">${ICON.open}</button></td>
    </tr>`;
  }
  // Updates only what changed: the saved cell and the status column. Never rebuilds
  // the row, so text being typed in the next cell is not lost.
  function refreshRow(id, field) {
    const lead = byId().get(id);
    const tr = root()?.querySelector(`tr[data-row="${CSS.escape(id)}"]`);
    if (!lead || !tr) return;
    const input = field ? tr.querySelector(`[data-field="${field}"]`) : null;
    if (input && input !== document.activeElement) input.value = field === "phone" ? lead.phoneDisplay : lead[field] || "";
    const status = tr.querySelector(".c-status");
    if (status) status.innerHTML = `<button type="button" class="dk-status" data-dk-status="${lead.id}" aria-label="Changer le statut">${chip(lead)}<small>${esc(statusSub(lead))}</small>${lead.notes ? `<em>${esc(lead.notes)}</em>` : ""}</button>`;
  }
  function setSaving(id, value) {
    D.saving[id] = value;
    const dot = root()?.querySelector(`tr[data-row="${CSS.escape(id)}"] .dk-save`);
    if (dot) dot.className = `dk-save is-${value}`;
    if (value === "saved") setTimeout(() => { if (D.saving[id] === "saved") { D.saving[id] = ""; const el = root()?.querySelector(`tr[data-row="${CSS.escape(id)}"] .dk-save`); if (el) el.className = "dk-save"; } }, 2500);
  }
  async function saveField(input, { undoing = false } = {}) {
    const id = input.dataset.id;
    const field = input.dataset.field;
    const lead = byId().get(id);
    if (!lead) return;
    const before = field === "phone" ? lead.phoneDisplay : String(lead[field] ?? "");
    const value = input.value.trim();
    if (value === before || (field === "phone" && value.replace(/\D/g, "") === before.replace(/\D/g, ""))) return;
    if (field === "phone" && !value) { input.value = before; toast("Le téléphone est obligatoire.", "error"); return; }
    setSaving(id, "saving");
    try {
      const res = await deskApi(`/leads/${encodeURIComponent(id)}`, { method: "PATCH", body: { [field]: value, rev: lead.rev } });
      if (!undoing) { D.undo.push({ id, field, from: field === "phone" ? lead.phoneRaw || before : before, to: value }); if (D.undo.length > 30) D.undo.shift(); }
      applyLead(res.lead);
      setSaving(id, "saved");
      refreshRow(id, field);
      const undoBtn = root()?.querySelector('[data-dk="undo"]');
      if (undoBtn) undoBtn.disabled = !D.undo.length;
    } catch (error) {
      input.value = before;
      if (error.status === 409 && error.data?.conflict) { setSaving(id, "conflict"); toast(error.message, "error"); load({ quiet: true }); return; }
      if (error.status === 409 && error.data?.duplicates) {
        const owner = error.data.duplicates[0];
        setSaving(id, "error");
        toast(`Ce numéro existe déjà (${owner?.source || ""}, suivi par ${owner?.ownerName || "un autre agent"}).`, "error");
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
    const fake = { dataset: { id: last.id, field: last.field }, value: last.from };
    await saveField(fake, { undoing: true });
    toast(`Modification annulée (${FIELD_LABEL[last.field] || last.field}).`);
    render();
  }

  // ---------------------------------------------------------------- quick add
  let dupeTimer = null;
  function checkDupe(phone) {
    clearTimeout(dupeTimer);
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
    const needsForm = ["rdv", "callback", "not_interested", "registered"].includes(q.action);
    const body = { phone: q.phone, name: q.name, level: q.level, formation: q.formation, city: q.city, channel: q.channel, clientRef: q.ref || (q.ref = newRef()), confirmStudent: true };
    if (q.action && !needsForm) {
      body.action = q.action;
      if (q.action === "other_city") body.actionPayload = { city: q.city };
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
      if (needsForm) openPop(res.lead.id, q.action === "registered" ? "registered" : q.action);
      else focusQuick("phone");
      if (res.suggestion) showSuggestion(res.lead.id, res.suggestion);
    } catch (error) {
      if (error.status === 409 && error.data?.duplicates) { D.dupe = { duplicates: error.data.duplicates, blocking: !error.data.student }; D.dupeFor = q.phone; renderDupe(); }
      else toast(error.message, "error");
      if (btn) btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------- status popover
  function openPop(leadId, step = "pick", anchor = null) {
    const rect = anchor?.getBoundingClientRect?.() || null;
    D.pop = { leadId, step, rect: rect ? { top: rect.top, left: rect.left, bottom: rect.bottom, right: rect.right } : null, day: "", time: "", error: "", conflict: null, busy: false };
    render();
    setTimeout(() => root()?.querySelector(".dk-pop [autofocus]")?.focus(), 30);
  }
  function closePop() { D.pop = null; render(); }
  function positionPop() {
    const pop = root()?.querySelector(".dk-pop");
    if (!pop) return;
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
  function popHtml() {
    const lead = byId().get(D.pop.leadId);
    if (!lead) return "";
    const step = D.pop.step;
    const title = `<div class="dk-pop-head"><div><strong>${esc(lead.name || lead.phoneDisplay)}</strong><small>${esc([lead.name ? lead.phoneDisplay : "", lead.formation].filter(Boolean).join(" · "))}</small></div><button type="button" class="dk-icon-btn" data-dk="pop-close" aria-label="Fermer">${ICON.close}</button></div>`;
    const err = D.pop.error ? `<p class="dk-pop-err">${esc(D.pop.error)}</p>` : "";
    const back = `<button type="button" class="dk-link" data-dk-step="pick">← Autre statut</button>`;
    let body = "";
    if (step === "pick") {
      body = `<div class="dk-picks">${PICKS.map(([key, label, tone, keyHint, hint]) => `<button type="button" class="dk-pick is-${tone}" data-dk-pick="${key}"><b>${label}</b><small>${hint}</small><kbd>${keyHint.toUpperCase()}</kbd></button>`).join("")}</div>
        <div class="dk-picks-more">${MORE.map(([key, label]) => `<button type="button" class="dk-link" data-dk-pick="${key}">${label}</button>`).join("")}</div>`;
    } else if (step === "rdv") {
      const cfg = D.data.config;
      const day = D.pop.day || (activeAppt(lead.id)?.local.slice(0, 10)) || today();
      const taken = slotLoad(day);
      const nowLocal = casaLocal(Date.now());
      body = `<p class="dk-pop-sub">${activeAppt(lead.id) ? `RDV actuel : <b>${esc(whenLabel(activeAppt(lead.id).local, { local: true }))}</b>. Choisissez la nouvelle date.` : "Date et heure du RDV au centre."}</p>
        <div class="dk-days">${[0, 1, 2, 3, 4, 5, 6].map((n) => addDays(today(), n)).filter((d) => !cfg.hours.closedDays.includes(["sun", "mon", "tue", "wed", "thu", "fri", "sat"][new Date(`${d}T12:00:00Z`).getUTCDay()])).map((d) => `<button type="button" class="${d === day ? "is-active" : ""}" data-dk-day="${d}">${esc(dayLabel(d))}</button>`).join("")}<label class="dk-day-pick"><span class="sr-only">Autre date</span><input type="date" data-dk-daypick min="${today()}" value="${day}" /></label></div>
        <div class="dk-slots">${slotsOf(cfg.hours).map((time) => {
          const local = `${day}T${time}`;
          const count = taken[time] || 0;
          const full = count >= cfg.slotCapacity;
          const past = local < nowLocal;
          return `<button type="button" class="${D.pop.time === time ? "is-active" : ""}${full ? " is-full" : ""}" data-dk-time="${time}" ${past ? "disabled" : ""} title="${count}/${cfg.slotCapacity} RDV">${time}${count ? `<i>${count}/${cfg.slotCapacity}</i>` : ""}</button>`;
        }).join("")}</div>
        ${sup() ? `<label class="dk-field"><span>Agent</span><select data-dk-pop-agent>${D.data.agents.map((agent) => `<option value="${esc(agent.id)}" ${agent.id === (D.pop.agentId || lead.agentId) ? "selected" : ""}>${esc(agent.name)}</option>`).join("")}</select></label>` : ""}
        <label class="dk-field"><span>Note (facultatif)</span><input data-dk-pop-note maxlength="300" value="${esc(D.pop.note || "")}" placeholder="ex. vient avec sa sœur" /></label>
        ${D.pop.conflict ? `<div class="dk-pop-warn">${esc(D.pop.conflict)}<button type="button" class="dk-btn is-warn" data-dk="rdv-force">Confirmer quand même</button></div>` : ""}
        <div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-primary" data-dk="rdv-save" ${D.pop.time ? "" : "disabled"}>Fixer le RDV${D.pop.time ? ` · ${esc(dayLabel(day))} ${D.pop.time}` : ""}</button></div>`;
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
      body = `<p class="dk-pop-sub">La ville compte selon la formation : certaines acceptent toutes les villes.</p>
        <label class="dk-field"><span>Ville du prospect</span><input data-dk-city list="dk-cities" value="${esc(lead.city)}" autofocus /></label>
        <div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-primary" data-dk="city-save">Vérifier et enregistrer</button></div>`;
    } else if (step === "not_qualified") {
      body = `<div class="dk-reasons">${[["mauvais_profil", "Mauvais profil"], ["mauvaise_formation", "Mauvaise formation"], ["autre", "Autre raison"]].map(([key, label]) => `<button type="button" class="${D.pop.qual === key ? "is-active" : ""}" data-dk-qual="${key}">${label}</button>`).join("")}</div>
        <label class="dk-field"><span>Précision (selon ses réponses, jamais une supposition)</span><input data-dk-pop-note maxlength="200" /></label>
        <div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-primary" data-dk="nq-save" ${D.pop.qual ? "" : "disabled"}>Enregistrer</button></div>`;
    } else if (step === "registered") {
      body = `<p class="dk-pop-sub">L'inscription sera <b>à vérifier</b> : le responsable la relie à la fiche étudiant et au paiement (Groupes &amp; paiements). Elle ne compte pas comme encaissée avant.</p>
        <label class="dk-field"><span>Note (groupe, montant annoncé…)</span><input data-dk-pop-note maxlength="300" autofocus /></label>
        <div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-good" data-dk="reg-save">Signaler l'inscription</button></div>`;
    } else if (step === "note") {
      body = `<label class="dk-field"><span>Note</span><textarea data-dk-pop-note rows="3" maxlength="1000" autofocus></textarea></label><div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-primary" data-dk="note-save">Enregistrer la note</button></div>`;
    } else if (step === "wrong_number") {
      body = `<p class="dk-pop-sub">Le numéro ne correspond pas à cette personne ? Le prospect sera clôturé.</p><div class="dk-pop-foot">${back}<button type="button" class="dk-btn is-bad" data-dk="wrong-save">Numéro incorrect</button></div>`;
    } else if (step === "suggest") {
      body = `<p class="dk-pop-sub">${esc(D.pop.info || "Appel noté.")}</p><p>${esc(D.pop.suggestion?.label || "")} <small class="dk-muted">(${esc(whenLabel(D.pop.suggestion?.at || "", { local: true }))})</small></p>
        <div class="dk-pop-foot"><button type="button" class="dk-link" data-dk="pop-close">Non merci</button><button type="button" class="dk-btn is-primary" data-dk="suggest-yes">Programmer ce rappel</button></div>`;
    }
    return `<div class="dk-pop-scrim" data-dk="pop-close"></div><div class="dk-pop" role="dialog" aria-label="Statut">${title}${err}${body}</div>`;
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
      const res = await deskApi(`/leads/${encodeURIComponent(leadId)}/action`, { method: "POST", body: { ...payload, rev: lead.rev } });
      applyLead(res.lead);
      if (res.suggestion) {
        D.pop = { leadId, step: "suggest", suggestion: res.suggestion, info: payload.action === "bv" ? "BV noté : le prospect garde son statut." : "Appel noté.", rect: D.pop?.rect || null };
      } else if (!keepOpen) {
        D.pop = null;
      }
      toast(res.info || (payload.action === "other_city" && res.lead.status === "other_city" ? "Hors zone pour cette formation : prospect clôturé." : "Enregistré ✓"));
      if (D.drawerId === leadId) await openDrawer(leadId, { quiet: true });
      await load();
      return res;
    } catch (error) {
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
      case "attempt": return `Appel : ${v.outcomes[item.outcome] || item.outcome}`;
      case "tap": return item.channel === "whatsapp" ? "WhatsApp ouvert depuis le CRM (aucun message confirmé)" : "Appel lancé depuis le CRM (résultat non confirmé)";
      case "callback_scheduled": return item.unscheduled ? "Rappel à programmer (date à préciser)" : `Rappel programmé pour ${whenLabel(item.dueAt)}`;
      case "rdv_booked": return `RDV fixé : ${whenLabel(item.startAt)}${item.forced ? " (créneau chargé, confirmé)" : ""}`;
      case "rdv_rescheduled": return `RDV reporté : ${whenLabel(item.from)} → ${whenLabel(item.startAt)}`;
      case "rdv_cancelled": return `RDV du ${whenLabel(item.startAt)} annulé`;
      case "rdv_no_show": return `Non présenté au RDV du ${whenLabel(item.startAt)} : relance créée`;
      case "rdv_attended": return `Visite effectuée (RDV du ${whenLabel(item.startAt)})`;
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
      case "created": return `Prospect ajouté${item.channel ? ` (${item.channel})` : ""}`;
      default: return EVENT_LABEL[item.type] || item.type;
    }
  }
  function drawerHtml() {
    const d = D.drawer;
    if (d.loading) return `<aside class="dk-drawer"><div class="dk-skeleton"><div></div><div></div></div></aside>`;
    const lead = d.lead;
    const v = D.data.vocab;
    const me = D.data.me;
    const tasks = d.tasks.filter((task) => task.status === "open");
    const appts = [...d.appointments].reverse();
    const fit = d.fit;
    const fitLabel = { eligible: "Éligible", a_verifier: "À vérifier", non_eligible: "Non éligible" }[fit.result];
    const reg = lead.registration;
    return `<div class="dk-scrim" data-dk="drawer-close"></div><aside class="dk-drawer" aria-label="Fiche prospect">
      <header class="dk-drawer-head"><div><h3>${esc(lead.name || "Sans nom")}</h3><p>${esc(lead.phoneDisplay)} · ${chip(lead)} <span class="dk-muted">${esc(v.stages[lead.stage] || "")}</span></p></div><button type="button" class="dk-icon-btn" data-dk="drawer-close" aria-label="Fermer">${ICON.close}</button></header>
      <div class="dk-drawer-actions">${contactLinks(lead, { labels: true })}<button type="button" class="dk-btn is-primary" data-dk-status="${lead.id}">Changer statut</button><button type="button" class="dk-btn" data-dk-quickstep="callback" data-id="${lead.id}">Rappel</button><button type="button" class="dk-btn" data-dk-quickstep="rdv" data-id="${lead.id}">RDV</button><button type="button" class="dk-btn" data-dk-quickstep="note" data-id="${lead.id}">Note</button></div>
      <section class="dk-sec"><h4>Fiche</h4><dl class="dk-dl">
        <div><dt>Téléphone saisi</dt><dd>${esc(lead.phoneRaw || lead.phoneDisplay)}</dd></div>
        <div><dt>Canal</dt><dd>${esc(lead.channel || "—")}</dd></div>
        <div><dt>Reçu</dt><dd>${esc(whenLabel(lead.createdAt))}</dd></div>
        <div><dt>Agent</dt><dd>${me.canReassign ? `<select data-dk-assign="${lead.id}"><option value="">Non attribué</option>${D.data.agents.map((agent) => `<option value="${esc(agent.id)}" ${agent.id === lead.agentId ? "selected" : ""}>${esc(agent.name)}</option>`).join("")}</select>` : esc(agentName(lead.agentId))}</dd></div>
        <div><dt>Dernier résultat</dt><dd>${lead.outcome ? `${esc(v.outcomes[lead.outcome.code] || lead.outcome.code)} · ${esc(ago(lead.outcome.at))}` : "—"}</dd></div>
        <div><dt>Prochaine action</dt><dd>${esc(v.nextActions[lead.nextAction?.type] || "—")}${lead.nextAction?.dueAt ? ` · ${esc(whenLabel(lead.nextAction.dueAt))}` : ""}</dd></div>
      </dl>
      <div class="dk-interests"><span>Formations d'intérêt :</span> ${lead.interests.map((item) => `<span class="dk-tag">${esc(item.formation)}</span>`).join("") || "<span class='dk-muted'>aucune</span>"}
        <input list="dk-forms" data-dk-int-input placeholder="+ formation" /><button type="button" class="dk-link" data-dk="int-add" data-id="${lead.id}">Ajouter</button></div>
      <label class="dk-field"><span>Remarque</span><textarea class="dk-cell" data-field="notes" data-id="${lead.id}" rows="2" maxlength="1000">${esc(lead.notes)}</textarea></label>
      <label class="dk-check"><input type="checkbox" data-dk-dnc-toggle="${lead.id}" ${lead.doNotContact ? "checked" : ""}/> Ne plus contacter (à la demande du prospect)</label></section>
      <section class="dk-sec"><h4>Qualification</h4><p><span class="dk-chip is-${fit.result === "eligible" ? "good" : fit.result === "a_verifier" ? "warn" : "bad"}">${fitLabel}</span> ${lead.qualification ? `· ${esc(v.qualifications[lead.qualification.code] || "")}${lead.qualification.reason ? ` (${esc(lead.qualification.reason)})` : ""}` : ""}</p><ul class="dk-reasons-list">${fit.reasons.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul><p class="dk-muted">Calculé uniquement à partir de la ville, du niveau et des règles de la formation : jamais d'après le nom.</p></section>
      <section class="dk-sec"><h4>Rappels ${tasks.length ? `<b class="dk-badge">${tasks.length}</b>` : ""}</h4>${tasks.map((task) => `<div class="dk-task ${task.dueAt && Date.parse(task.dueAt) < Date.now() ? "is-late" : ""}"><div><b>${esc(v.taskTypes[task.type])}</b> · ${task.dueAt ? esc(whenLabel(task.dueAt)) : "date à préciser"}${task.note ? `<small>${esc(task.note)}</small>` : ""}</div><div class="dk-task-actions"><button type="button" class="dk-link" data-dk-task="${task.id}" data-act="done">Fait</button><button type="button" class="dk-link" data-dk-task="${task.id}" data-act="snooze" data-preset="30m">+30 min</button><button type="button" class="dk-link" data-dk-task="${task.id}" data-act="snooze" data-preset="tomorrow">Demain</button><button type="button" class="dk-link" data-dk-task="${task.id}" data-act="reschedule">Choisir…</button><button type="button" class="dk-link is-bad" data-dk-task="${task.id}" data-act="cancel">Annuler</button></div></div>`).join("") || `<p class="dk-muted">Aucun rappel ouvert.</p>`}</section>
      <section class="dk-sec"><h4>RDV</h4>${appts.map((appt) => {
        const active = ["fixe", "a_confirmer", "confirme"].includes(appt.status);
        const past = Date.parse(appt.startAt) <= Date.now();
        return `<div class="dk-appt is-${appt.status}"><div><b>${esc(whenLabel(appt.local, { local: true }))}</b> · <span class="dk-chip is-${appt.status === "visite" ? "good" : appt.status === "non_presente" || appt.status === "annule" ? "bad" : appt.status === "reporte" ? "muted" : "blue"}">${esc(v.appointmentStatuses[appt.status])}</span> <span class="dk-muted">${esc(agentName(appt.agentId))}</span>${appt.note ? `<small>${esc(appt.note)}</small>` : ""}</div>
          ${active ? `<div class="dk-task-actions">${appt.status !== "confirme" ? `<button type="button" class="dk-link" data-dk-appt="${appt.id}" data-act="confirm">Confirmé</button>` : ""}<button type="button" class="dk-link" data-dk-quickstep="rdv" data-id="${lead.id}">Reporter</button><button type="button" class="dk-link" data-dk-appt="${appt.id}" data-act="cancel">Annuler</button>${past ? `<button type="button" class="dk-link is-bad" data-dk-appt="${appt.id}" data-act="no_show">Non présenté</button>` : ""}<button type="button" class="dk-link is-good" data-dk-appt="${appt.id}" data-act="visited">Visite effectuée</button></div>` : appt.status === "non_presente" ? `<div class="dk-task-actions"><button type="button" class="dk-link is-good" data-dk-appt="${appt.id}" data-act="visited">Finalement venu</button></div>` : ""}
        </div>`;
      }).join("") || `<p class="dk-muted">Aucun RDV.</p>`}</section>
      <section class="dk-sec"><h4>Inscription</h4>${reg?.status === "pending" && lead.status !== "registered" ? `<p>Signalée par ${esc(reg.requestedBy)} ${esc(ago(reg.requestedAt))}${reg.note ? ` : « ${esc(reg.note)} »` : ""}. <b>À vérifier</b>.</p>${me.canVerify ? `${d.studentCandidates.length ? `<p class="dk-muted">Fiches étudiant correspondantes (même téléphone ou même nom) :</p>${d.studentCandidates.map((student) => `<div class="dk-task"><div><b>${esc(student.name)}</b> · inscrit le ${esc(student.registeredAt || "—")}</div><button type="button" class="dk-btn is-good" data-dk-verify="${esc(student.id)}" data-id="${lead.id}">Lier et vérifier</button></div>`).join("")}` : `<p class="dk-muted">Aucune fiche étudiant correspondante : créez-la d'abord dans Groupes &amp; paiements (même téléphone), puis revenez ici.</p>`}<button type="button" class="dk-link is-bad" data-dk="reg-reject" data-id="${lead.id}">Refuser (pas d'inscription réelle)</button>` : `<p class="dk-muted">Le responsable vérifie l'inscription et le paiement.</p>`}`
        : lead.status === "registered" ? (d.payment && d.payment.total !== undefined ? `<p>Inscrit ✓ · fiche étudiant liée.</p><dl class="dk-dl"><div><dt>Total formation</dt><dd>${mad(d.payment.total)}</dd></div><div><dt>Encaissé</dt><dd>${mad(d.payment.paid)}</dd></div><div><dt>Reste</dt><dd>${mad(d.payment.remaining)}</dd></div></dl>` : lead.studentId ? "<p>Inscrit ✓ · fiche étudiant liée.</p>" : `<p>Inscrit (statut CRM) · pas encore lié à une fiche étudiant.</p>`)
        : reg?.status === "rejected" ? `<p>Inscription refusée${reg.reason ? ` : ${esc(reg.reason)}` : ""}.</p>` : `<p class="dk-muted">Pas encore inscrit.</p>`}</section>
      <section class="dk-sec"><h4>Historique</h4><ol class="dk-timeline">${[...d.history].reverse().map((item) => `<li class="is-${esc(item.type)}"><time>${esc(whenLabel(item.at))}</time><div><b>${esc(eventText(item))}</b>${item.note ? `<p>${esc(item.note)}</p>` : ""}<small>${esc(item.by || "")}${item.source && item.source !== "human" ? ` · ${item.source === "system" ? "automatique" : "intégration"}` : ""}</small></div></li>`).join("")}</ol></section>
    </aside>`;
  }

  // ---------------------------------------------------------------- VIEW B: Aujourd'hui
  function nextItem() {
    return (D.data?.queue || []).find((item) => !D.skip.has(item.leadId) && byId().has(item.leadId)) || null;
  }
  function cardHtml(lead, reason, extra = "") {
    return `<article class="dk-card" data-row="${lead.id}"><div class="dk-card-main" data-dk-open="${lead.id}"><div class="dk-card-top"><b>${esc(lead.name || "Sans nom")}</b>${chip(lead)}</div><div class="dk-card-meta">${esc(lead.phoneDisplay)}${lead.formation ? ` · ${esc(lead.formation)}` : ""}${lead.city ? ` · ${esc(lead.city)}` : ""}</div>${reason ? `<div class="dk-card-why">${esc(reason)}</div>` : ""}${extra}</div>
      <div class="dk-card-actions">${contactLinks(lead)}<button type="button" class="dk-mini" data-dk-status="${lead.id}">Statut</button><button type="button" class="dk-mini" data-dk-quickstep="note" data-id="${lead.id}">Note</button><button type="button" class="dk-mini" data-dk-quickstep="callback" data-id="${lead.id}">Rappel</button><button type="button" class="dk-mini" data-dk-quickstep="rdv" data-id="${lead.id}">RDV</button><button type="button" class="dk-mini" data-dk-open="${lead.id}">Historique</button></div></article>`;
  }
  function todayView() {
    const q = D.data.queue.filter((item) => byId().has(item.leadId));
    const next = nextItem();
    const nextLead = next && byId().get(next.leadId);
    const groups = [[1, "En retard", "is-red"], [2, "À rappeler maintenant", "is-amber"], [3, "Confirmations de RDV", "is-blue"], [4, "Nouveaux à contacter", ""], [5, "Relances", ""], [6, "Rappels sans date (à préciser)", "is-muted"]];
    const t = today();
    const rdvToday = D.data.appointments.filter((appt) => appt.local.slice(0, 10) === t && !["annule", "reporte"].includes(appt.status)).sort((a, b) => a.local.localeCompare(b.local));
    const laterToday = D.data.tasks.filter((task) => task.status === "open" && task.dueAt && Date.parse(task.dueAt) > Date.now() + 15 * 60000 && casaLocal(task.dueAt).slice(0, 10) === t).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    const section = (title, tone, body, count) => `<section class="dk-group ${tone}"><h3>${title} <b>${count}</b></h3>${body || `<p class="dk-muted">Rien ici.</p>`}</section>`;
    return `<div class="dk-today">
      <section class="dk-hero">${nextLead ? `<div class="dk-hero-label">PROSPECT SUIVANT</div><div class="dk-hero-main"><div><h2>${esc(nextLead.name || nextLead.phoneDisplay)}</h2><p>${esc(nextLead.phoneDisplay)}${nextLead.formation ? ` · ${esc(nextLead.formation)}` : ""}${nextLead.city ? ` · ${esc(nextLead.city)}` : ""}</p><p class="dk-why"><b>Pourquoi maintenant :</b> ${esc(next.reason)}</p></div>
        <div class="dk-hero-actions">${contactLinks(nextLead, { labels: true })}<button type="button" class="dk-btn is-primary" data-dk-status="${nextLead.id}">Statut</button><button type="button" class="dk-btn" data-dk-open="${nextLead.id}">Fiche</button><button type="button" class="dk-link" data-dk-skip="${nextLead.id}">Passer</button></div></div>`
        : `<div class="dk-hero-label">PROSPECT SUIVANT</div><h2>Tout est à jour 🎉</h2><p class="dk-muted">Aucun rappel en retard, aucun nouveau prospect en attente.</p>`}
        <details class="dk-rules"><summary>Comment l'ordre est choisi</summary><ol><li>Engagements en retard (rappels, RDV passés à noter)</li><li>Rappels prévus maintenant</li><li>RDV à confirmer</li><li>Nouveaux prospects, <b>le plus ancien d'abord</b> (aucun n'est oublié)</li><li>Relances : le plus long sans contact d'abord</li><li>Rappels « date à préciser »</li></ol></details>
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
    const pill = (appt) => { const lead = byId().get(appt.leadId); return `<button type="button" class="dk-pill is-${appt.status}" style="--c:${agentColor(appt.agentId)}" data-dk-open="${appt.leadId}"><b>${esc(appt.local.slice(11, 16))}</b> ${esc(lead?.name || lead?.phoneDisplay || "")}<small>${esc(D.data.vocab.appointmentStatuses[appt.status])}${sup() ? ` · ${esc(agentName(appt.agentId))}` : ""}</small></button>`; };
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
      return `${nav}<div class="dk-week">${days.map((d) => { const items = appts.filter((appt) => appt.local.slice(0, 10) === d).sort((a, b) => a.local.localeCompare(b.local)); return `<div class="dk-week-day ${d === today() ? "is-today" : ""}"><h4 data-dk-calday="${d}">${esc(dayLabel(d))} <b>${items.length}</b></h4>${items.map(pill).join("") || `<p class="dk-muted">—</p>`}</div>`; }).join("")}</div>`;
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
  function resultsView() {
    const s = D.data.stats;
    if (!s) return `<p class="dk-muted">Indisponible.</p>`;
    return `<div class="dk-results"><section class="dk-panel"><h3>Mes objectifs</h3>${bar("Personnes contactées aujourd'hui", s.progress.dailyContacts.value, s.progress.dailyContacts.target, "chaque personne compte une fois")}${bar("RDV fixés cette semaine", s.progress.weeklyRdv.value, s.progress.weeklyRdv.target)}${bar("Inscriptions vérifiées ce mois", s.progress.monthlyRegistrations.value, s.progress.monthlyRegistrations.target, "après vérification du responsable")}</section>
      <section class="dk-panel"><h3>Aujourd'hui</h3>${numbersGrid(s.today)}</section><section class="dk-panel"><h3>Cette semaine</h3>${numbersGrid(s.week)}</section><section class="dk-panel"><h3>Ce mois</h3>${numbersGrid(s.month)}${s.month.attendanceRate !== null ? `<p class="dk-muted">Taux de présence aux RDV : ${pct(s.month.attendanceRate)}</p>` : ""}</section>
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
        <section class="dk-panel"><h3>Adéquation (fit)</h3><p>Hors zone : <b>${meta.fit.wrongCity}</b> (${pct(meta.rates.wrongCity)})</p><p>Mauvais profil / formation : <b>${meta.fit.unfit}</b> (${pct(meta.rates.unfit)})</p><p>Qualifiés : <b>${meta.fit.qualified}</b></p><p class="dk-muted">Mesure la publicité : le prospect correspondait-il à la formation ?</p></section>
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
        <label class="dk-field"><span>Villes</span><textarea name="cities" rows="6">${lines(cfg.cities)}</textarea></label>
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
        deskApi(`/leads/${encodeURIComponent(tap.dataset.id)}/tap`, { method: "POST", body: { channel: tap.dataset.dkTap } }).catch(() => {});
        if (tap.dataset.dkTap === "call") setTimeout(() => { if (!D.pop) openPop(tap.dataset.id, "pick", null); }, 1200);
        return;
      }
      if (t.closest("[data-dk-view]")) { setView(t.closest("[data-dk-view]").dataset.dkView); return; }
      if (t.closest("[data-dk-filter]")) { D.filter = t.closest("[data-dk-filter]").dataset.dkFilter; D.limit = 100; if (D.view !== "table") D.view = "table"; render(); return; }
      if (t.closest("[data-dk-status]")) { openPop(t.closest("[data-dk-status]").dataset.dkStatus, "pick", t.closest("[data-dk-status]")); return; }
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
      if (t.closest("[data-dk-pick]")) {
        const pick = t.closest("[data-dk-pick]").dataset.dkPick;
        if (DIRECT.has(pick)) { await runAction(D.pop.leadId, { action: pick }); return; }
        D.pop.step = pick; D.pop.error = ""; D.pop.conflict = null; render(); setTimeout(() => root()?.querySelector(".dk-pop [autofocus]")?.focus(), 30); return;
      }
      if (t.closest("[data-dk-step]")) { D.pop.step = t.closest("[data-dk-step]").dataset.dkStep; D.pop.error = ""; render(); return; }
      if (t.closest("[data-dk-day]")) { D.pop.note = popNote(); D.pop.day = t.closest("[data-dk-day]").dataset.dkDay; D.pop.time = ""; D.pop.conflict = null; render(); return; }
      if (t.closest("[data-dk-time]")) { D.pop.note = popNote(); D.pop.time = t.closest("[data-dk-time]").dataset.dkTime; D.pop.conflict = null; render(); return; }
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
        const lead = D.drawer?.lead || byId().get(leadIdOf(node));
        const res = await deskApi(`/appointments/${encodeURIComponent(node.dataset.dkAppt)}`, { method: "POST", body: { action: node.dataset.act, rev: lead?.rev } });
        applyLead(res.lead);
        toast(node.dataset.act === "no_show" ? "Non présenté noté. Une relance est créée : programmez la suite." : "Enregistré ✓");
        await openDrawer(res.lead.id, { quiet: true });
        await load();
        if (node.dataset.act === "no_show") openPop(res.lead.id, "callback");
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
      if (act === "notif") { D.notifOpen = !D.notifOpen; render(); return; }
      if (act === "notif-read") { await deskApi("/notices/read", { method: "POST", body: {} }); await load(); return; }
      if (act === "push") { await enablePush(); render(); return; }
      if (act === "old-view") { try { localStorage.setItem("cmcg-desk-pref", "leads"); } catch {} showPanel("leads"); return; }
      if (act === "next") { const next = nextItem(); if (next) { if (D.view !== "today") setView("today"); await openDrawer(next.leadId); } return; }
      if (act === "more") { D.limit += 100; render(); return; }
      if (act === "undo") return undoLast();
      if (act === "quick-save") return quickSave();
      if (act === "rdv-save" || act === "rdv-force") {
        const day = D.pop.day || activeAppt(D.pop.leadId)?.local.slice(0, 10) || today();
        const agentId = root().querySelector("[data-dk-pop-agent]")?.value || undefined;
        const lead = byId().get(D.pop.leadId);
        const appt = activeAppt(D.pop.leadId);
        const note = popNote();
        if (appt) { // reschedule the existing RDV (history kept)
          try {
            const res = await deskApi(`/appointments/${encodeURIComponent(appt.id)}`, { method: "POST", body: { action: "reschedule", at: `${day}T${D.pop.time}`, note, agentId, force: act === "rdv-force", rev: lead.rev } });
            applyLead(res.lead); D.pop = null; toast("RDV reporté ✓");
            if (D.drawerId) await openDrawer(D.drawerId, { quiet: true });
            await load();
          } catch (error) {
            if (error.status === 409 && error.data?.canForce) { D.pop.conflict = error.message; render(); } else { D.pop.error = error.message; render(); }
          }
          return;
        }
        await runAction(D.pop.leadId, { action: "rdv", at: `${day}T${D.pop.time}`, note, agentId, force: act === "rdv-force" });
        return;
      }
      if (act === "ni-save") { await runAction(D.pop.leadId, { action: "not_interested", reason: D.pop.reason || "", doNotContact: Boolean(root().querySelector("[data-dk-dnc]")?.checked), note: popNote() }); return; }
      if (act === "city-save") { await runAction(D.pop.leadId, { action: "other_city", city: root().querySelector("[data-dk-city]")?.value || "" }); return; }
      if (act === "nq-save") { await runAction(D.pop.leadId, { action: "not_qualified", qualification: D.pop.qual, reason: popNote() }); return; }
      if (act === "reg-save") { await runAction(D.pop.leadId, { action: "registered", note: popNote() }); return; }
      if (act === "note-save") { await runAction(D.pop.leadId, { action: "note", note: popNote() }); return; }
      if (act === "wrong-save") { await runAction(D.pop.leadId, { action: "wrong_number" }); return; }
      if (act === "suggest-yes") { const s = D.pop.suggestion; await runAction(D.pop.leadId, { action: "callback", preset: "custom", at: s.at, talked: false }); return; }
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
    if (t.matches("[data-q]")) {
      D.quick[t.dataset.q] = t.value;
      if (t.dataset.q === "phone") { D.quick.ref = ""; checkDupe(t.value); }
    }
  });
  document.addEventListener("change", async (event) => {
    const t = event.target;
    if (!root()?.contains(t)) return;
    try {
      if (t.matches(".dk-cell")) { await saveField(t); return; }
      if (t.matches("[data-q]")) { D.quick[t.dataset.q] = t.value; return; }
      if (t.matches("[data-dk-agent]")) { D.agent = t.value; render(); return; }
      if (t.matches("[data-dk-col]")) { D.columns[t.dataset.dkCol] = t.checked; try { localStorage.setItem("cmcg-desk-cols", JSON.stringify(D.columns)); } catch {} render(); return; }
      if (t.matches("[data-dk-sel]")) { if (t.checked) D.selected.add(t.dataset.dkSel); else D.selected.delete(t.dataset.dkSel); render(); return; }
      if (t.matches("[data-dk-daypick]")) { D.pop.note = popNote(); D.pop.day = t.value; D.pop.time = ""; render(); return; }
      if (t.matches("[data-dk-assign]")) {
        const res = await deskApi(`/leads/${encodeURIComponent(t.dataset.dkAssign)}/assign`, { method: "POST", body: { agentId: t.value } });
        applyLead(res.lead); toast("Réattribué ✓"); await openDrawer(res.lead.id, { quiet: true }); await load(); return;
      }
      if (t.matches("[data-dk-dnc-toggle]")) {
        const lead = byId().get(t.dataset.dkDncToggle);
        const res = await deskApi(`/leads/${encodeURIComponent(lead.id)}`, { method: "PATCH", body: { doNotContact: t.checked, rev: lead.rev } });
        applyLead(res.lead); await openDrawer(lead.id, { quiet: true }); await load(); return;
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
    if (event.key === "Escape") {
      if (t.matches?.(".dk-cell")) { const lead = byId().get(t.dataset.id); if (lead) t.value = t.dataset.field === "phone" ? lead.phoneDisplay : lead[t.dataset.field] || ""; t.blur(); return; }
      if (D.importOpen) { D.importOpen = false; renderImport(); return; }
      if (D.pop) { closePop(); return; }
      if (D.notifOpen) { D.notifOpen = false; render(); return; }
      if (D.drawer) { closeDrawer(); return; }
    }
    if (t.matches?.("[data-q]") && event.key === "Enter") { event.preventDefault(); D.quick[t.dataset.q] = t.value; quickSave(); return; }
    if (t.matches?.("input.dk-cell") && event.key === "Enter") {
      event.preventDefault();
      const field = t.dataset.field;
      const rows = [...root().querySelectorAll("tbody tr[data-row]")];
      const at = rows.findIndex((row) => row.dataset.row === t.dataset.id);
      t.blur(); // triggers change -> autosave
      const next = rows[at + (event.shiftKey ? -1 : 1)];
      setTimeout(() => root().querySelector(`tr[data-row="${CSS.escape(next?.dataset.row || "")}"] [data-field="${field}"]`)?.focus(), 0);
      return;
    }
    if (D.pop?.step === "pick" && !["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const pick = PICKS.find((item) => item[3] === event.key.toLowerCase());
      if (pick) { event.preventDefault(); root().querySelector(`[data-dk-pick="${pick[0]}"]`)?.click(); return; }
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !["INPUT", "TEXTAREA"].includes(t.tagName) && D.undo.length) { event.preventDefault(); undoLast(); }
  });
  document.addEventListener("focusout", () => { setTimeout(() => { if (D.pendingRender && !editing()) render(); }, 200); });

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
