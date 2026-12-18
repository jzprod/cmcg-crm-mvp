// CMCG Agent (local app). Provides the few globals the Sales Desk screen expects
// (state, currentUser, toast, escapeHtml, showPanel), the connection screen, the
// WhatsApp status bar, the screenshot capture and the Windows reminders.
// Loaded before /desk-ui.js.
window.DESK_LOCAL = true;
window.DESK_WA_MODE = "app"; // WhatsApp links open the WhatsApp Desktop app (whatsapp://)
var state = null; // eslint-disable-line no-var
var currentUser = null; // eslint-disable-line no-var
window.deskAccess = false;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function toast(message, type = "") {
  const box = document.getElementById("agToasts");
  if (!box) return;
  const item = document.createElement("div");
  item.className = `ag-toast ${type === "error" ? "is-error" : type === "good" ? "is-good" : ""}`;
  item.textContent = message;
  box.append(item);
  setTimeout(() => item.remove(), type === "error" ? 7000 : 4500);
}
function showPanel(name) {
  if (name !== "desk") return; // only the Desk exists in the local app
  document.getElementById("desk")?.classList.add("active");
}

// The language of the screens: kept in this browser (login page included), and on this PC for
// the account (the windows that come over other programs speak it too).
const deskLang = () => { try { return localStorage.getItem("cmcg-agent-lang") === "ar" ? "ar" : "fr"; } catch { return "fr"; } };
if (deskLang() === "ar" && window.DeskAr) window.DeskAr.start();

(() => {
  const A = { status: null, since: "", changedAt: 0, capture: null, notifyAsked: false, lastBeep: 0 };
  const $ = (selector) => document.querySelector(selector);
  const esc = escapeHtml;
  async function call(path, { method = "GET", body } = {}) {
    const response = await fetch(path, { method, headers: { "Content-Type": "application/json", "X-CMCG-Desk": "1" }, body: body ? JSON.stringify(body) : undefined });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || `Erreur ${response.status}`), { status: response.status, data });
    return data;
  }
  const ago = (iso) => {
    if (!iso) return "jamais";
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (minutes < 1) return "à l'instant";
    if (minutes < 60) return `il y a ${minutes} min`;
    if (minutes < 1440) return `il y a ${Math.round(minutes / 60)} h`;
    return `il y a ${Math.round(minutes / 1440)} j`;
  };
  const inLang = (text) => (deskLang() === "ar" && window.DeskAr ? window.DeskAr.say(text) : text);
  const timeOf = (iso) => (iso ? new Date(iso).toLocaleTimeString("fr-MA", { hour: "2-digit", minute: "2-digit" }) : "");

  // ---------- Connection screen (once per PC, by the admin) ----------
  function screenBox(name) {
    A.screen = name;
    const box = $("#agSetup");
    box.hidden = false;
    box.classList.toggle("is-auth", name !== "setup");
    $("#desk").classList.remove("active");
    document.body.classList.remove("ag-slim", "ag-menu-open");
    return box;
  }
  function renderSetup(error = "", values = {}) {
    // The first connection also chooses the admin password of this PC.
    const needAdmin = A.status?.adminSet === false;
    screenBox("setup").innerHTML = `<h1>Connecter ce PC au CRM</h1>
      <p>Une seule fois, par l'administrateur : l'adresse du CRM et la <b>clé de l'application</b> de l'agent qui utilise ce PC.</p>
      <div class="ag-note">Les prospects se travaillent sur ce PC. Toutes les 10 minutes, une copie (prospects, statuts, notes, rappels, RDV) part au CRM, où l'administrateur la consulte.</div>
      ${error ? `<div class="ag-error" role="alert">${esc(error)}</div>` : ""}
      <form data-ag-setup>
        <label class="ag-field"><span>Adresse du CRM</span><input name="crmUrl" type="url" required placeholder="https://…" value="${esc(values.crmUrl || localStorage.getItem("cmcg-agent-crm") || "")}" /></label>
        <label class="ag-field"><span>Clé de l'application</span><input name="key" required autocomplete="off" placeholder="cmcg_…" value="${esc(values.key || "")}" /></label>
        ${needAdmin ? `<label class="ag-field"><span>Mot de passe admin de ce PC</span><input name="adminPassword" type="password" required minlength="6" autocomplete="new-password" /><small>Avec le nom d'utilisateur <b>admin</b>, il ouvre tous les comptes de ce PC.</small></label>
        <label class="ag-field"><span>Confirmer le mot de passe admin</span><input name="adminPassword2" type="password" required minlength="6" autocomplete="new-password" /></label>` : ""}
        <div class="ag-form-foot"><button class="ag-btn is-primary" type="submit">Connecter</button>${A.status?.user ? `<button type="button" class="ag-btn is-ghost" data-ag="setup-cancel">Annuler</button>` : ""}</div>
      </form>`;
  }

  // ---------- Logins: each agent creates her access, "admin" opens them all ----------
  const AUTH_SCREENS = new Set(["login", "register", "admin-init"]);
  function renderAuth(mode = "login", error = "", values = {}) {
    const me = A.me || {};
    const err = error ? `<div class="ag-error" role="alert">${esc(error)}</div>` : "";
    const userField = (hint = "") => `<label class="ag-field"><span>Nom d'utilisateur</span><input name="username" required maxlength="30" autocomplete="username" autocapitalize="none" spellcheck="false" value="${esc(values.username || "")}" />${hint ? `<small>${hint}</small>` : ""}</label>`;
    const passField = (name, label, auto, hint = "") => `<label class="ag-field"><span>${label}</span><input name="${name}" type="password" required ${auto === "new-password" ? 'minlength="6" ' : ""}autocomplete="${auto}" />${hint ? `<small>${hint}</small>` : ""}</label>`;
    const link = (to, text) => `<button type="button" class="ag-link" data-ag="auth-mode" data-mode="${to}">${text}</button>`;
    let html;
    if (mode === "register") {
      html = `<h1>Créer mon accès</h1>
        <p>Votre nom d'utilisateur vous identifie dans le CRM. Il faut Internet pour cette étape.</p>${err}
        <form data-ag-auth="register">
          <label class="ag-field"><span>Prénom et nom</span><input name="name" required maxlength="60" autocomplete="name" value="${esc(values.name || "")}" /></label>
          ${userField("3 à 30 caractères, sans espace ni accent. Ex. : souad.b")}
          ${passField("password", "Mot de passe", "new-password", "6 caractères minimum.")}
          ${passField("confirm", "Confirmer le mot de passe", "new-password")}
          ${me.canClaim ? `<label class="ag-tick"><input type="checkbox" name="claim" ${values.claim ? "checked" : ""} /><span>Je suis <b>${esc(me.keyAgent?.name || "")}</b> : les prospects déjà sur ce PC sont les miens.</span></label>` : ""}
          <button class="ag-btn is-primary is-wide" type="submit">Créer mon accès</button>
        </form>
        <p class="ag-switch">Déjà un accès ? ${link("login", "Se connecter")}</p>`;
    } else if (mode === "admin-init") {
      html = `<h1>Mot de passe administrateur</h1>
        <p>Avec le nom d'utilisateur <b>admin</b>, ce mot de passe ouvre tous les comptes de ce PC.</p>${err}
        <form data-ag-auth="admin-init">
          ${passField("password", "Mot de passe admin", "new-password", "6 caractères minimum.")}
          ${passField("confirm", "Confirmer le mot de passe", "new-password")}
          <button class="ag-btn is-primary is-wide" type="submit">Enregistrer</button>
        </form>
        <p class="ag-switch">${link("login", "Retour à la connexion")}</p>`;
    } else {
      mode = "login";
      html = `<h1>Connexion</h1>
        <p>Entrez votre nom d'utilisateur et votre mot de passe.</p>${err}
        <form data-ag-auth="login">
          ${userField()}
          ${passField("password", "Mot de passe", "current-password")}
          <button class="ag-btn is-primary is-wide" type="submit">Se connecter</button>
        </form>
        <p class="ag-switch">Première fois sur ce PC ? ${link("register", "Créer mon accès")}</p>
        ${me.needAdmin ? `<p class="ag-switch ag-muted">Ce PC n'a pas encore de mot de passe administrateur. ${link("admin-init", "Le choisir")}</p>` : ""}`;
    }
    screenBox(mode).innerHTML = html;
    const first = mode === "register" ? (values.name ? "password" : "name") : mode === "login" && values.username ? "password" : mode === "login" ? "username" : "password";
    document.querySelector(`#agSetup [name="${first}"]`)?.focus();
  }

  // ---------- Status bar ----------
  function renderBar() {
    const s = A.status;
    if (!s) return;
    const u = s.user;
    $("#agWho").textContent = !s.configured ? "Non connecté" : !u ? "Connexion" : u.role === "admin" ? `Admin · compte de ${u.agentName || "—"}` : `${u.agentName || u.name} · données sur ce PC`;
    document.querySelectorAll("[data-ag='capture'], [data-ag='settings'], [data-ag='import-list'], [data-ag='logout']").forEach((button) => { button.hidden = !s.configured || !u; });
    const accounts = $("[data-ag='accounts']");
    if (accounts) accounts.hidden = u?.role !== "admin";
    if (!s.configured || !u) { $("#agPills").innerHTML = ""; A.headExtra = ""; slim(false); return; }
    const l = s.listener || {};
    const fresh = l.listenerCheckedAt && Date.now() - Date.parse(l.listenerCheckedAt) < 60 * 1000;
    let listen;
    const heardCount = (s.heard || []).length;
    const tail = heardCount ? ` · ${heardCount} message(s) entendu(s)` : "";
    if (l.paused) listen = `<button type="button" class="ag-pill is-warn" data-ag="listen-open" title="Voir l'écoute WhatsApp"><i></i>WhatsApp : écoute en pause</button>`;
    else if (l.listener === "on" && fresh) listen = `<button type="button" class="ag-pill is-ok" data-ag="listen-open" title="Voir ce que l'écoute a entendu"><i></i>WhatsApp : à l'écoute${tail}</button>`;
    else if (l.listener === "unsupported") listen = `<button type="button" class="ag-pill is-warn" data-ag="listen-open"><i></i>Écoute indisponible sur ce PC : utilisez la capture</button>`;
    else listen = `<button type="button" class="ag-pill is-bad" data-ag="listen-open"><i></i>WhatsApp : écoute arrêtée (${esc(l.lastError || "…")})</button>`;
    const crm = crmPill(s);
    $("#agPills").innerHTML = callPill() + modeSwitch(s) + listen + crm + rankPill(s);
    // At work, this bar is put away behind ☰ and the list of prospects gets the screen. The
    // Desk's own bar keeps the ranking, and whatever is not as it should be (listening stopped, CRM refused…).
    // (In few words there: the menu has the whole sentence.)
    const short = (pill) => pill.replace(/(<\/i>)([^<]*)(<\/button>)$/, (all, dot, text, end) => `${dot}${esc(unesc(text).replace(/\s*\([^)]*\)\s*$/, "").replace(/ : (envoi en attente|utilisez la capture|reconnectez|prévenez l'administrateur)$/, ""))}${end}`);
    A.headExtra = callPill() + langButton() + modeSwitch(s) + rankPill(s) + [listen, crm].filter((pill) => /is-(bad|warn)/.test(pill)).map(short).join("");
    slim(true);
  }
  const unesc = (text) => { const box = document.createElement("textarea"); box.innerHTML = text; return box.value; };
  function slim(on) {
    const active = on && !A.screen; // (a connection or login screen keeps the bar)
    document.body.classList.toggle("ag-slim", active);
    if (!active) toggleMenu(null, false);
    document.querySelectorAll("[data-dk-head-extra]").forEach((slot) => { if (slot.agShown !== (A.headExtra || "")) { slot.innerHTML = A.headExtra || ""; slot.agShown = A.headExtra || ""; } }); // (what was written, not what is there: it may be shown in Arabic)
  }
  // ☰ in the Desk's bar: the bar of the app (capture, import, accounts, settings, log out) as a small menu under it.
  function toggleMenu(button, open = !document.body.classList.contains("ag-menu-open")) {
    document.body.classList.toggle("ag-menu-open", open);
    const bar = $("#agBar");
    if (open && button) {
      const spot = button.getBoundingClientRect();
      bar.style.top = `${Math.round(spot.bottom + 8)}px`;
      bar.style.right = `${Math.max(8, Math.round(window.innerWidth - spot.right))}px`;
    } else { bar.style.top = ""; bar.style.right = ""; }
    document.querySelectorAll("[data-ag='menu']").forEach((item) => item.setAttribute("aria-expanded", String(open)));
  }
  window.deskHeadExtra = () => A.headExtra || "";
  window.deskHeadMenu = () => `<button type="button" class="dk-icon-btn ag-menu-btn" data-ag="menu" aria-haspopup="true" aria-expanded="${document.body.classList.contains("ag-menu-open")}" aria-label="Menu : capture WhatsApp, import, réglages, se déconnecter" title="Menu : capture WhatsApp, import, réglages, se déconnecter"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18v2H3V6Zm0 5h18v2H3v-2Zm0 5h18v2H3v-2Z"/></svg></button>`;

  // Where calls and messages go, in the Desk's bar (always in view, one click): through the phone
  // on the USB cable (sound on the phone and its headset), or through WhatsApp on this PC
  // (sound on the headset plugged into the PC). Kept per PC: each agent has her own.
  // One click: the whole app in Arabic, or back in French.
  const otherLang = () => (deskLang() === "ar" ? ["fr", "Français", "Afficher l'application en français"] : ["ar", "عربي", "عرض التطبيق بالعربية"]);
  const langButton = () => `<button type="button" class="ag-lang" data-ag="lang" data-ar-keep lang="${otherLang()[0]}" title="${esc(otherLang()[2])}">${otherLang()[1]}</button>`;
  // The same button in the top line of the login page, and in the menu.
  document.querySelectorAll('.ag-actions [data-ag="lang"]').forEach((button) => { [button.lang, button.textContent, button.title] = otherLang(); });
  async function setLang(lang) {
    try { localStorage.setItem("cmcg-agent-lang", lang); } catch { /* kept on the PC only */ }
    if (A.status?.user) await call("/api/agent/lang", { method: "POST", body: { lang } }).catch(() => {});
    window.location.reload();
  }

  // A call runs (on the phone, or in WhatsApp on this PC): a red button here, and Space hangs up
  // unless she is typing. The small window over the other programs does the same there.
  const callPill = () => (A.live ? `<button type="button" class="ag-pill is-call" data-ag="call-hang" title="Raccroche l'appel en cours (touche Espace)" ${A.hanging ? "disabled" : ""}><i></i>${A.hanging ? "On raccroche…" : "Raccrocher"}<kbd>Espace</kbd></button>` : "");
  window.deskCallLive = () => Boolean(A.live);
  const CALL_ARM_MS = 2500; // the key that has just started the call must not cut it
  async function lookCall() {
    if (!A.status?.user || document.hidden || A.looking) return;
    A.looking = true;
    try {
      const { call: live } = await call("/api/agent/call");
      const changed = Boolean(live) !== Boolean(A.live);
      A.live = live;
      if (changed) renderBar();
    } catch { /* the next look says */ } finally { A.looking = false; }
  }
  async function hangNow() {
    if (A.hanging || !A.live) return;
    A.hanging = true; renderBar();
    try {
      const res = await window.deskUsbHangUp();
      if (res.ok) A.live = null;
      toast(res.ok ? "Raccroché. Notez le résultat de l'appel." : res.message || "L'appel n'a pas pu être raccroché.", res.ok ? "good" : "error");
    } catch (error) { toast(error.message || "L'appel n'a pas pu être raccroché.", "error"); }
    A.hanging = false; renderBar();
  }
  const typingIn = (item) => Boolean(item?.isContentEditable || item?.matches?.("textarea, select, input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit])"));
  const spaceOfCall = (event) => event.code === "Space" && A.live && !event.ctrlKey && !event.altKey && !event.metaKey && !typingIn(event.target);
  document.addEventListener("keydown", (event) => {
    if (!spaceOfCall(event)) return;
    event.preventDefault(); event.stopPropagation();
    if (!event.repeat && A.live.forMs + 1500 >= CALL_ARM_MS) hangNow();
  }, true);
  document.addEventListener("keyup", (event) => { if (spaceOfCall(event)) { event.preventDefault(); event.stopPropagation(); } }, true);
  setInterval(lookCall, 1500);

  const MODE_ICON = {
    phone: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm0 3v13h8V5H8Zm4 14.2a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"/></svg>`,
    pc: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-6v2h3v2H7v-2h3v-2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm0 2v9h16V6H4Z"/></svg>`,
  };
  function modeSwitch(s) {
    const phone = s.usbCalls === true;
    const one = (on, key, label, title) => `<button type="button" class="${on ? "is-on" : ""}" data-ag="mode-${key}" aria-pressed="${on}" title="${title}">${MODE_ICON[key]}${label}</button>`;
    const state = phone ? s.phone || "" : "";
    const lost = state && state !== "ready" ? `<button type="button" class="ag-pill is-bad ag-phone-lost" data-ag="phone-reconnect" title="${esc(PHONE_LOST[state]?.[1] || "")}"><i></i>${esc(A.phoneBusy ? "Recherche du téléphone…" : PHONE_LOST[state]?.[0] || "Téléphone : reconnecter")}</button>` : "";
    // Said once when it changes, not at every look.
    if (phone && A.phoneWas && state && state !== A.phoneWas) toast(state === "ready" ? "Téléphone reconnecté." : PHONE_LOST[state]?.[1] || "Téléphone débranché.", state === "ready" ? "good" : "error");
    A.phoneWas = state;
    return lost + `<span class="ag-mode${A.modeBusy ? " is-busy" : ""}" role="group" aria-label="Appels et messages : par le téléphone ou par ce PC">${one(phone, "phone", "Téléphone", "Appels et messages par le téléphone (câble USB) : le son reste sur le téléphone et son casque")}${one(!phone, "pc", "PC", "Appels et messages par WhatsApp sur ce PC : le son passe par le casque branché au PC")}</span>`;
  }
  const PHONE_LOST = {
    none: ["Téléphone débranché : reconnecter", "Téléphone débranché : rebranchez le câble USB et déverrouillez le téléphone. Il est retrouvé tout seul ; sinon cliquez sur « reconnecter »."],
    unauthorized: ["Téléphone : accepter sur l'écran", "Sur le téléphone, acceptez « Autoriser le débogage USB » (cochez « Toujours autoriser »)."],
    several: ["Plusieurs téléphones branchés", "Laissez un seul téléphone branché sur ce PC."],
  };
  async function phoneReconnect() {
    if (A.phoneBusy) return;
    A.phoneBusy = true;
    renderBar();
    try {
      const found = await call("/api/agent/usb/reconnect", { method: "POST", body: {} });
      A.phoneBusy = false;
      if (A.status) A.status.phone = found.phone;
      if (found.phone === A.phoneWas && found.phone !== "ready") toast(PHONE_LOST[found.phone]?.[1] || "Téléphone introuvable.", "error");
    } catch (error) { A.phoneBusy = false; toast(error.message || "Téléphone introuvable.", "error"); }
    renderBar();
  }
  const MODE_PHONE_SAY = { ready: "Mode Téléphone : appels et messages par le téléphone.", unauthorized: "Mode Téléphone : déverrouillez le téléphone et acceptez « Autoriser le débogage USB ».", none: "Mode Téléphone : branchez le téléphone avec le câble USB et déverrouillez-le.", several: "Mode Téléphone : laissez un seul téléphone branché." };
  async function setMode(phone) {
    if (A.modeBusy || !A.status || (A.status.usbCalls === true) === phone) return;
    A.modeBusy = true;
    renderBar();
    try {
      const found = await call("/api/agent/usb", { method: "POST", body: { on: phone } });
      A.status.usbCalls = found.on;
      A.status.phone = found.on ? found.phone : "";
      A.phoneWas = A.status.phone;
      if (found.on) toast(MODE_PHONE_SAY[found.phone] || MODE_PHONE_SAY.ready, found.phone === "ready" ? "good" : "error");
      else toast("Mode PC : les appels WhatsApp et les messages passent par WhatsApp sur ce PC, avec le casque du PC.", "good");
    } catch (error) { toast(error.message || "Le mode n'a pas pu être changé.", "error"); }
    A.modeBusy = false;
    renderBar();
    if (typeof window.deskReload === "function") window.deskReload();
  }

  // The day's ranking between agents: who calls new prospects at once (by share, not by number).
  const placeOf = (rank) => (rank === 1 ? "1re" : `${rank}e`);
  function rankPill(s) {
    if (!s.alert || s.alert.on === false) return "";
    const r = s.alert.ranking || {};
    let label = "Classement du jour";
    if (r.me && r.count > 1) label = `Classement : ${placeOf(r.me.rank)} sur ${r.count} · ${r.me.pct} %`;
    else if (r.me) label = `Appels immédiats : ${r.me.pct} %`;
    else if (r.count) label = "Classement : à vous d'entrer";
    return `<button type="button" class="ag-pill is-rank${r.me && r.me.rank === 1 && r.count > 1 ? " is-first" : ""}" data-ag="rank-open" title="${esc(r.hint || "Qui appelle les nouveaux prospects tout de suite : cliquez pour voir le classement")}"><i></i>${esc(label)}</button>`;
  }
  function openRank() { A.rankOpen = true; A.rankKey = ""; renderRank(); }
  function renderRank() {
    const alert = A.status?.alert || {};
    const r = alert.ranking || {};
    const stats = alert.stats || {};
    const key = JSON.stringify([r.rows, r.hint, r.crm, stats.streak, stats.best, stats.missed]);
    if (key === A.rankKey && $("#agModal [data-ag-rank]")) return; // nothing new: the open panel is left alone
    A.rankKey = key;
    const rows = (r.rows || []).map((row) => `<li class="${row.me ? "is-me" : ""}"><span class="ag-rank-n">${row.rank}</span><span class="ag-rank-who">${esc(row.name)}${row.me ? " <small>(vous)</small>" : ""}</span><span class="ag-rank-bar" aria-hidden="true"><i style="width:${row.pct}%"></i></span><b>${row.pct} %</b><small>${row.now} sur ${row.total}</small></li>`).join("");
    const mine = r.me ? `<p class="ag-rank-hint">${esc(r.hint || `Vous avez appelé tout de suite ${r.me.now} prospect${r.me.now > 1 ? "s" : ""} sur ${r.me.total} aujourd'hui (${r.me.pct} %).`)}</p>` : r.hint ? `<p class="ag-rank-hint">${esc(r.hint)}</p>` : "";
    const foot = r.crm === false ? "Pour l'instant seuls les comptes de ce PC sont classés : le classement entre tous les PC s'affiche dès que le CRM est mis à jour."
      : r.crm ? `Les chiffres des autres PC datent de ${ago(r.at)} (mis à jour toutes les 2 minutes).` : "Les chiffres des autres PC arrivent du CRM (il faut Internet).";
    $("#agModal").innerHTML = `<div class="ag-scrim" data-ag="rank-close"></div><div class="ag-modal is-mid" role="dialog" aria-label="Classement du jour" data-ag-rank>
      <div class="ag-modal-head"><h2>Classement du jour : qui appelle tout de suite</h2><button type="button" class="ag-btn is-ghost" data-ag="rank-close">Fermer</button></div>
      <p class="ag-muted">La part de vos nouveaux prospects appelés tout de suite avec « Appeler maintenant » (votre première réponse à la fenêtre « nouveau prospect »), et non leur nombre : tout le monde ne reçoit pas le même nombre de prospects. À égalité, celui qui en a appelé le plus passe devant. Une fenêtre restée sans réponse ne compte ni pour ni contre.</p>
      ${mine}
      ${rows ? `<ol class="ag-rank">${rows}</ol>` : `<p class="ag-rank-empty">Personne n'a encore répondu à une fenêtre « nouveau prospect » aujourd'hui. Le premier appel immédiat ouvre le classement.</p>`}
      <p class="ag-muted">Votre série d'appels immédiats : <b>×${stats.streak || 0}</b> (record ×${stats.best || 0}). ${esc(foot)}</p></div>`;
  }

  // One pill for the CRM: the 10-minute copy of the prospects and the 5-minute counts.
  function crmPill(s) {
    const r = s.report || {};
    const y = s.sync || {};
    const behind = (attempt, done) => Boolean(attempt) && (!done || Date.parse(attempt) > Date.parse(done));
    if (r.revoked) return `<button type="button" class="ag-pill is-bad" data-ag="settings"><i></i>Clé refusée par le CRM : ${s.user?.role === "admin" ? "reconnectez" : "prévenez l'administrateur"}</button>`;
    const error = (y.lastError && behind(y.lastAttemptAt, y.lastSyncAt) && y.lastError) || (r.lastError && behind(r.lastAttemptAt, r.lastSentAt) && r.lastError) || "";
    if (error) return `<button type="button" class="ag-pill is-warn" data-ag="report-preview" title="${esc(error)}"><i></i>CRM injoignable : envoi en attente</button>`;
    if (!y.lastSyncAt) return `<button type="button" class="ag-pill" data-ag="report-preview"><i></i>${y.running ? "Première synchro CRM…" : "CRM : pas encore synchronisé"}</button>`;
    return `<button type="button" class="ag-pill is-ok" data-ag="report-preview" title="Copie de vos prospects envoyée au CRM toutes les ${y.everyMinutes || 10} min : cliquez pour le détail"><i></i>CRM synchronisé ${ago(y.lastSyncAt)}</button>`;
  }

  async function refresh() {
    try {
      // In one of the Desk's windows (a status to note, an RDV, a message): the « nouveau prospect » window waits.
      const inWindow = document.hasFocus() && window.deskBusy?.() === true;
      const status = await call(`/api/agent/status?since=${encodeURIComponent(A.since)}${inWindow ? "&busy=1" : ""}`);
      const first = !A.status;
      // The app was updated or restarted since this page loaded: load the new code,
      // but never while the agent is typing (the next check tries again).
      if (status.build && A.build && status.build !== A.build) {
        const typing = document.activeElement?.matches?.("input, textarea, select, [contenteditable]") || document.querySelector("[data-dk-pop], .dk-pop");
        if (!typing) { window.location.reload(); return; }
        if (!A.reloadToast) { A.reloadToast = true; toast("Nouvelle version de l'application : elle se charge dès que vous avez fini de taper."); }
      } else if (status.build) A.build = status.build;
      A.status = status;
      // Re-render a screen only when it changes: the check runs every 5 s and must
      // not wipe what is being typed.
      if (!status.configured) { renderBar(); if (A.screen !== "setup") renderSetup(); return; }
      if (!status.user) {
        // Logged out, or the app restarted (logins live in its memory): back to the login page.
        if (state) {
          const typing = document.activeElement?.matches?.("input, textarea, select, [contenteditable]");
          if (!typing) window.location.reload();
          return;
        }
        renderBar();
        if (!A.me) A.me = await call("/api/auth/me").catch(() => ({}));
        if (!AUTH_SCREENS.has(A.screen)) renderAuth("login");
        return;
      }
      const files = JSON.stringify(status.media || []);
      const mediaChanged = files !== A.files;
      A.files = files;
      window.DESK_LOCAL_FILES = status.media || [];
      window.DESK_LOCAL_VIDEO = status.locationVideo || null;
      if (first || !state) {
        $("#agSetup").hidden = true;
        A.screen = "";
        const who = status.user.agentName || status.user.name || "Agent";
        currentUser = { role: "sales", agentName: who, label: who };
        const welcome = sessionStorage.getItem("cmcg-agent-welcome");
        if (welcome) {
          sessionStorage.removeItem("cmcg-agent-welcome");
          toast(welcome === "created" ? `Accès créé : « ${who} » est ajouté au CRM.` : `Accès créé et relié à « ${who} » dans le CRM.`, "good");
        }
        window.deskAccess = true;
        state = {}; // lets the Desk start (it waits for this global)
        if (!window.location.hash.includes("view=desk")) history.replaceState(null, "", "#view=desk");
      }
      (status.events || []).forEach((event) => {
        A.since = event.id > A.since ? event.id : A.since;
        // A WhatsApp call started from the « nouveau prospect » window: the prospect's status
        // window waits here, also when the app was only opened for it.
        const callName = event.sim ? "Appel" : "Appel WhatsApp";
        if (event.type === "alert-calling" && !first) {
          A.alertLead = { id: event.leadId, tries: 0 };
          toast(`${callName} de ${event.label} : lancement${event.usb ? " sur le téléphone (quelques secondes)" : ""}…`);
        }
        if (event.type === "alert-call" && (!first || Date.now() - Date.parse(event.at) < 5 * 60 * 1000)) {
          A.alertLead = { id: event.leadId, tries: 0 };
          toast(event.ok
            ? (event.usb && !event.called ? "Sur le téléphone, touchez l'icône d'appel de WhatsApp. Notez le résultat ici après l'appel." : `${callName} lancé${event.usb ? " sur le téléphone" : ""} : ${event.label}. Notez le résultat ici après l'appel.`)
            : `L'appel de ${event.label} n'a pas pu partir : ${event.message || "vérifiez le téléphone ou WhatsApp"}. ${event.callback ? "Le rappel reste dans « À rappeler »" : event.wrote ? "Le prospect reste en haut de la liste" : "Le prospect reste dans « Nouveaux »"}.`, event.ok ? "good" : "error");
        }
        // The « vous a réécrit » window: WhatsApp opened on her conversation, or the app was asked; her status waits here.
        if (event.type === "message-open" && (!first || Date.now() - Date.parse(event.at) < 5 * 60 * 1000)) {
          A.alertLead = { id: event.leadId, tries: 0 };
          if (event.how === "reply") toast(`La conversation de ${event.label} s'ouvre dans WhatsApp. Son statut vous attend ici.`, "good");
          if (event.how === "no-app") toast("WhatsApp ne s'ouvre pas sur ce PC : vérifiez qu'il est installé.", "error");
        }
        // A call that came in and was taken: the caller's status window waits here.
        if (event.type === "incoming-taken" && event.leadId && (!first || Date.now() - Date.parse(event.at) < 5 * 60 * 1000)) {
          A.alertLead = { id: event.leadId, tries: 0 };
          toast(`Appel de ${event.label} décroché${event.created ? " : ajouté à vos prospects" : ""}. Notez le résultat ici après l'appel.`, "good");
        }
        if (first) return;
        if (event.type === "incoming-missed") {
          const what = `Appel ${event.kind === "whatsapp" ? "WhatsApp " : ""}${event.refused ? "refusé" : "manqué"} de ${event.label}`;
          toast(!event.leadId ? `${what}.` : event.created ? `${what} : ajouté dans « Nouveaux »${event.noNumber ? " (pas de numéro : demandez-le-lui dans WhatsApp)" : ""}.` : `${what} : il est dans « À rappeler ».`, "error");
        }
        if (event.type === "call-dialled" && !first) { toast(`Appel avec ${event.label || "le prospect"} terminé : notez le résultat.`, "good"); A.alertLead = { id: event.leadId, tries: 0 }; }
        if (event.type === "call-hung" && !first) { toast("Raccroché. Notez le résultat de l'appel.", "good"); if (event.leadId) A.alertLead = { id: event.leadId, tries: 0 }; }
        if (event.type === "call-problem" && !first) toast(event.message || "L'appel n'a pas pu être raccroché.", "error");
        if (event.type === "incoming-problem") toast(`Appel de ${event.label} : ${event.message || "répondez sur le téléphone"}`, "error");
        if (event.type === "callback-later") toast(`Rappel de ${event.label} reporté à ${event.time}.`);
        if (event.type === "new") toast(`Nouveau prospect WhatsApp capté : ${event.label}${event.code ? ` (code ${event.code})` : ""}${event.noNumber ? ". Pas de numéro : demandez-le-lui, puis saisissez-le dans la colonne Téléphone." : ""}`, "good");
        if (event.type === "recontact" && !event.window) toast(`${event.label} a réécrit sur WhatsApp : remis dans « Aujourd'hui »`);
        if (event.type === "saved") toast(`Message de « ${event.label} » (contact enregistré, numéro caché) : ouvrez « WhatsApp : à l'écoute » pour l'ajouter.`);
      });
      if (A.changedAt && status.changedAt !== A.changedAt && typeof window.deskReload === "function") window.deskReload();
      if (A.alertLead && typeof window.deskShowStatus === "function") {
        const want = A.alertLead;
        window.deskShowStatus(want.id).then((shown) => { want.tries += 1; if ((shown || want.tries > 8) && A.alertLead === want) A.alertLead = null; }).catch(() => {});
      }
      A.changedAt = status.changedAt;
      if (!first && mediaChanged) window.deskReload?.();
      renderBar();
      if (A.listenOpen) renderListen();
      if (A.rankOpen) renderRank();
    } catch {
      $("#agPills").innerHTML = `<span class="ag-pill is-bad"><i></i>Application arrêtée : relancez « CMCG Agent »</span>`;
      A.headExtra = ""; slim(false); // the bar comes back: it is what says so
    }
  }

  // ---------- Windows reminders (callbacks, RDV confirmations) ----------
  async function reminders() {
    if (!A.status?.configured || !A.status?.user) return;
    try {
      const { reminders: list } = await call("/api/agent/reminders");
      list.forEach((item) => {
        if ("Notification" in window && Notification.permission === "granted") {
          const note = new Notification(inLang(item.title), { body: inLang(item.body), tag: `cmcg-${item.leadId}-${item.kind}`, requireInteraction: true });
          note.onclick = () => { window.focus(); window.location.hash = `#view=desk&lead=${item.leadId}`; note.close(); };
        }
        toast(`${item.title} · ${item.body}`);
      });
    } catch {}
  }
  function askNotifications() {
    if (A.notifyAsked || !("Notification" in window) || Notification.permission !== "default") return;
    A.notifyAsked = true;
    Notification.requestPermission().catch(() => {});
  }

  // ---------- Screenshot capture ----------
  const KIND = { new: ["Nouveau", "k-new"], existing: ["Déjà dans votre liste", "k-existing"], "name-only": ["Nom seulement", "k-name-only"], doubtful: ["À vérifier", "k-doubtful"] };
  function openCapture() {
    A.capture = { images: [], items: [], busy: 0, error: "", grabbing: false, calib: null };
    renderCapture();
    grabWindow();
  }
  // First guess for the chat-list frame: left third of the window, under the search bar.
  const guessArea = (width, height) => ({ left: Math.round(width * 0.05), top: Math.round(height * 0.22), right: Math.round(width * 0.42) });
  async function grabWindow({ full = false } = {}) {
    const c = A.capture;
    if (!c || c.grabbing) return;
    c.grabbing = true;
    c.error = "";
    renderCapture();
    try {
      const res = await call("/api/capture/window", { method: "POST", body: { full } });
      if (A.capture !== c) return;
      if (res.needArea) {
        const saved = res.area && res.area.right <= res.width && res.area.top < res.height ? res.area : null;
        c.calib = { image: res.image, width: res.width, height: res.height, area: saved ? { left: saved.left, top: saved.top, right: saved.right } : guessArea(res.width, res.height) };
      } else {
        c.calib = null;
        c.images.push({ url: res.crop, done: true, found: res.candidates.length });
        addCandidates(res.candidates);
        if (c.mode === "import") c.preview = null;
        if (!res.candidates.length) c.error = c.mode === "import" ? "Aucune discussion reconnue. Dans WhatsApp, affichez la liste de l'étiquette, puis « Lire la suite ». Cadre mal placé ? « Recadrer »." : "Aucune discussion reconnue. Dans WhatsApp, affichez la liste des discussions (filtre « Non lues »), puis « Capturer encore ». Cadre mal placé ? « Recadrer ».";
      }
    } catch (error) {
      if (A.capture === c) c.error = error.message;
    } finally {
      c.grabbing = false;
      if (A.capture === c) renderCapture();
    }
  }
  function calibHtml(c) {
    const k = c.calib;
    const pct = (value, total) => Math.max(0, Math.min(100, (value / total) * 100)).toFixed(2);
    return `<div class="ag-calib">
      <p><b>Une seule fois :</b> avec la souris, tracez un cadre autour de la <b>liste des discussions</b> (sous la recherche et les filtres, sans la discussion ouverte à droite). Le cadre descend toujours jusqu'en bas.</p>
      <div class="ag-calib-box" data-ag-calib><img src="${k.image}" alt="Fenêtre WhatsApp capturée" draggable="false" />
        <div class="ag-calib-rect" data-ag-calib-rect style="left:${pct(k.area.left, k.width)}%;top:${pct(k.area.top, k.height)}%;width:${pct(k.area.right - k.area.left, k.width)}%;bottom:0"></div></div>
      <div class="ag-foot"><span class="ag-muted">Cette image reste sur ce PC et n'est pas enregistrée.</span><span><button type="button" class="ag-btn is-ghost" data-ag="calib-cancel">Annuler</button> <button type="button" class="ag-btn is-primary" data-ag="calib-save">Enregistrer ce cadre et lire les discussions</button></span></div>
    </div>`;
  }
  function captureKey(item) { return item.phone || `name:${String(item.name || "").toLowerCase()}`; }
  function renderCapture() {
    const c = A.capture;
    if (!c) { $("#agModal").innerHTML = ""; return; }
    if (c.mode === "import") { $("#agModal").innerHTML = `<div class="ag-scrim" data-ag="capture-close"></div><div class="ag-modal" role="dialog" aria-label="Importer une liste WhatsApp">${importHtml(c)}</div>`; return; }
    const counts = { new: 0, existing: 0, "name-only": 0, doubtful: 0 };
    c.items.forEach((item) => { counts[item.kind] = (counts[item.kind] || 0) + 1; });
    const selected = c.items.filter((item) => item.pick).length;
    $("#agModal").innerHTML = `<div class="ag-scrim" data-ag="capture-close"></div>
      <div class="ag-modal" role="dialog" aria-label="Capture WhatsApp">
        <div class="ag-modal-head"><h2>Capture WhatsApp : ne perdre aucun prospect</h2><button type="button" class="ag-btn is-ghost" data-ag="capture-close">Fermer</button></div>
        <div class="ag-steps">
          <div><b>1. Dans WhatsApp</b>Cliquez sur le filtre « Non lues » (ou faites défiler jusqu'aux discussions du jour). WhatsApp peut rester derrière cette fenêtre.</div>
          <div><b>2. Ici</b>« Capturer WhatsApp » : les discussions visibles sont lues sur ce PC.</div>
          <div><b>3. La suite</b>Faites défiler la liste dans WhatsApp, puis « Capturer encore ».</div>
        </div>
        ${c.calib ? calibHtml(c) : `<div class="ag-grab"><button type="button" class="ag-btn is-primary" data-ag="grab" ${c.grabbing ? "disabled" : ""}>${c.grabbing ? "Lecture de WhatsApp…" : c.images.length ? "📷 Capturer encore (après avoir fait défiler)" : "📷 Capturer WhatsApp"}</button>
          ${A.status?.captureArea ? `<button type="button" class="ag-btn is-ghost" data-ag="reframe" ${c.grabbing ? "disabled" : ""}>Recadrer</button>` : ""}
          <span class="ag-muted">Autre méthode : <kbd>Windows</kbd> + <kbd>Maj</kbd> + <kbd>S</kbd>, puis <kbd>Ctrl</kbd> + <kbd>V</kbd> ici.</span></div>
        <div class="ag-drop is-small" data-ag-drop>${c.busy ? `Lecture de ${c.busy} capture(s)…` : "Ou collez / glissez une capture d'écran ici"}</div>`}
        ${c.error ? `<div class="ag-error">${esc(c.error)}</div>` : ""}
        <div class="ag-thumbs">${c.images.map((image, index) => `<figure><img src="${image.url}" alt="Capture ${index + 1}" /><figcaption>${image.done ? `${image.found} trouvé(s)` : "lecture…"}</figcaption></figure>`).join("")}</div>
        ${c.items.length ? `<div class="ag-summary"><span>🟢 ${counts.new} nouveau(x)</span><span>🔵 ${counts.existing} déjà dans votre liste</span><span>🟠 ${counts["name-only"]} nom seulement</span><span>🔴 ${counts.doubtful} à vérifier</span></div>
        <table class="ag-table"><thead><tr><th></th><th>Type</th><th>Numéro</th><th>Message</th><th>Heure</th><th>Code pub</th></tr></thead><tbody>
          ${c.items.map((item, index) => `<tr>
            <td><input type="checkbox" data-ag-pick="${index}" ${item.pick ? "checked" : ""} /></td>
            <td><span class="ag-kind ${KIND[item.kind][1]}">${KIND[item.kind][0]}</span>${item.kind === "existing" ? `<div class="ag-muted">${esc(item.lead?.name || item.lead?.phoneDisplay || "")} · ${esc(item.lead?.stage || "")}</div>${item.lead?.youWrote ? `<div class="ag-muted">Vous lui avez écrit depuis l'application ces dernières 24 h : cochez seulement s'il a répondu.</div>` : ""}` : ""}</td>
            <td>${item.kind === "new" ? `<b>${esc(item.phoneDisplay || item.phone)}</b>${item.warning ? `<div class="ag-muted">${esc(item.warning)}</div>` : ""}`
              : item.kind === "existing" ? `${esc(item.lead?.phoneDisplay || "")}${item.byName ? `<div class="ag-muted">trouvé par le nom « ${esc(item.name)} »</div>` : ""}`
              : `<input type="text" data-ag-phone="${index}" value="${esc(item.typed ?? item.raw ?? "")}" placeholder="06…" />${item.name ? `<div class="ag-muted">${esc(item.name)} : ouvrez la discussion pour voir le numéro</div>` : `<div class="ag-muted">${esc(item.warning || "Vérifiez le numéro")}</div>`}`}</td>
            <td class="ag-msg" data-ar-keep>${esc(item.preview || "")}</td>
            <td>${esc(item.timeLabel || "")}</td>
            <td>${esc(item.code || "")}</td></tr>`).join("")}
        </tbody></table>
        <p class="ag-muted">Coché sur « Déjà dans votre liste » = noter qu'il a réécrit et le remettre dans « Aujourd'hui » (seulement s'il n'y a rien eu depuis 24 h).</p>` : ""}
        <div class="ag-foot"><span class="ag-muted">Les captures sont lues sur ce PC puis effacées. Rien n'est envoyé au CRM.</span>
          <button type="button" class="ag-btn is-primary" data-ag="capture-add" ${selected && !c.busy ? "" : "disabled"}>Ajouter / mettre à jour (${selected})</button></div>
      </div>`;
  }
  function addCandidates(list) {
    const c = A.capture;
    list.forEach((candidate) => {
      const key = captureKey(candidate);
      if (c.items.some((item) => captureKey(item) === key)) return;
      // Known chat: ticked ("he wrote again") unless she wrote to him herself lately.
      // Import of an old list: everything read is ticked; the agent unticks what she wants to leave out.
      c.items.push({ ...candidate, pick: c.mode === "import" ? true : candidate.kind === "new" || (candidate.kind === "existing" && !candidate.lead?.youWrote) });
    });
  }
  async function readImage(dataUrl) {
    const c = A.capture;
    const image = { url: dataUrl, done: false, found: 0 };
    c.images.push(image);
    c.busy += 1;
    c.error = "";
    renderCapture();
    try {
      const result = await call("/api/capture/ocr", { method: "POST", body: { image: dataUrl } });
      image.found = result.candidates.length;
      addCandidates(result.candidates);
      if (!result.candidates.length) c.error = "Aucune discussion reconnue sur cette capture. Capturez la liste des discussions (numéros et messages bien visibles).";
    } catch (error) {
      c.error = error.message;
    } finally {
      image.done = true;
      c.busy -= 1;
      if (A.capture === c) renderCapture();
    }
  }
  function readFiles(files) {
    [...files].filter((file) => file.type.startsWith("image/")).slice(0, 10).forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => readImage(String(reader.result));
      reader.readAsDataURL(file);
    });
  }
  async function addCapture() {
    const c = A.capture;
    const items = c.items.filter((item) => item.pick).map((item) => ({
      phone: item.kind === "new" ? item.phone : item.kind === "existing" ? item.phone || "" : (item.typed ?? item.raw ?? ""),
      leadId: item.kind === "existing" ? item.lead?.id : "",
      name: item.kind === "name-only" ? item.name || "" : "", // a saved WhatsApp contact: keep the name she saved
      code: item.code || "",
      preview: item.preview || "",
      receivedAt: item.receivedAt || "",
      receivedApprox: item.receivedApprox === true,
      recontact: item.kind === "existing",
    }));
    try {
      const result = await call("/api/capture/add", { method: "POST", body: { items } });
      toast(`${result.created} nouveau(x) prospect(s) ajouté(s) · ${result.recontacts} relance(s)${result.coded ? ` · ${result.coded} code(s) pub` : ""}${result.errors.length ? ` · ${result.errors.length} erreur(s)` : ""}`, result.errors.length ? "error" : "good");
      if (result.errors.length) { c.error = result.errors.map((item) => `${item.phone} : ${item.error}`).join(" · "); renderCapture(); return; }
      A.capture = null;
      renderCapture();
      window.deskReload?.();
    } catch (error) {
      c.error = error.message;
      renderCapture();
    }
  }

// ---------- Old WhatsApp lists (Business labels "RDV", "Paid") ----------
  // Same screen reading as the capture; the people go to their own lists in the Desk
  // (Anciens RDV / Anciens clients), never among the new prospects.
  const IMP_KINDS = {
    old_rdv: { title: "Anciens RDV", label: "RDV", hint: "Les personnes de l'étiquette « RDV » : elles iront dans la liste « Anciens RDV ». Aucun RDV n'est créé dans le calendrier (date et présence inconnues)." },
    old_client: { title: "Anciens clients (payé)", label: "Paid", hint: "Les personnes de l'étiquette « Paid » : elles iront dans « Anciens clients ». Noté « déclaré » : aucun paiement n'est créé." },
    // The whole chat list, no label: everybody she talked with before the app.
    old_chat: { title: "Anciennes discussions", label: "Discussions", all: true, hint: "Toutes vos discussions WhatsApp d'avant l'application : elles iront dans « Anciennes discussions », sans « Nouveau » ni flamme. Les personnes déjà dans votre liste ne changent pas." },
  };
  async function openImport() {
    A.capture = { mode: "import", step: "kind", kind: "", label: "", images: [], items: [], busy: 0, error: "", grabbing: false, calib: null, imports: null, contacts: null, preview: null };
    renderCapture();
    try { A.capture.imports = (await call("/api/capture/imports")).imports; } catch { A.capture.imports = []; }
    if (A.capture?.mode === "import") renderCapture();
  }
  const impName = (item) => item.name || item.lead?.name || "";
  // The number for one line read on the screen: read, typed, found in the contacts file, or known.
  const impPhone = (item) => (item.typed ?? "").trim() || item.phone || item.matched || (item.kind === "existing" ? item.lead?.phoneDisplay || "" : "") || "";
  function impRows(c) {
    // Old discussions: someone shown by a name, without a number, comes in under that name.
    return c.items.filter((item) => item.pick && (impPhone(item) || (IMP_KINDS[c.kind]?.all && impName(item)))).map((item) => ({ phone: impPhone(item), name: impName(item), lastAt: item.receivedAt || "" }));
  }
  function importHtml(c) {
    const kind = IMP_KINDS[c.kind];
    const head = `<div class="ag-modal-head"><h2>Importer une liste WhatsApp${kind ? ` : ${esc(kind.title)}` : ""}</h2><button type="button" class="ag-btn is-ghost" data-ag="capture-close">Fermer</button></div>`;
    if (c.step === "kind") {
      const past = (c.imports || []).slice(0, 8);
      return `${head}
        <p class="ag-muted">Les anciens RDV, les anciens clients et toutes vos anciennes discussions WhatsApp vont dans <b>leurs propres listes</b> : ils ne se mélangent pas avec les nouveaux prospects (ni « Nouveau » ni flamme), ne comptent pas dans les chiffres du jour et ne sont jamais proposés par PROSPECT SUIVANT. Seul un message reçu pendant que l'écoute tourne est un nouveau prospect. Tout reste sur ce PC.</p>
        <div class="ag-imp-kinds">${Object.entries(IMP_KINDS).map(([key, item]) => `<button type="button" class="ag-imp-kind ${c.kind === key ? "is-on" : ""}" data-ag="imp-kind" data-kind="${key}"><b>${esc(item.title)}</b><span>${item.all ? "Toute la liste des discussions" : `Étiquette « ${esc(item.label)} »`}</span><small>${esc(item.hint)}</small></button>`).join("")}</div>
        ${kind && !kind.all ? `<label class="ag-field">Nom de l'étiquette dans WhatsApp<input type="text" data-ag-imp-label maxlength="40" value="${esc(c.label)}" /></label>` : ""}
        ${c.error ? `<div class="ag-error">${esc(c.error)}</div>` : ""}
        <div class="ag-foot"><span class="ag-muted">Vous pourrez annuler l'import en entier.</span><button type="button" class="ag-btn is-primary" data-ag="imp-start" ${kind ? "" : "disabled"}>Commencer</button></div>
        ${past.length ? `<h3 class="ag-imp-h3">Imports précédents</h3><table class="ag-table"><tbody>${past.map((item) => `<tr><td>${esc(new Date(item.at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }))}</td><td>${esc(IMP_KINDS[item.kind]?.title || item.kind)} · « ${esc(item.label)} »</td><td>${item.created} ajouté(s), ${item.tagged} déjà là</td><td>${item.undoneAt ? `<span class="ag-muted">Annulé</span>` : `<button type="button" class="ag-btn is-ghost" data-ag="imp-undo" data-id="${esc(item.id)}">Annuler cet import</button>`}</td></tr>`).join("")}</tbody></table>` : ""}`;
    }
    const names = c.items.filter((item) => !item.phone && item.kind !== "existing");
    const found = names.filter((item) => item.matched).length;
    const rows = impRows(c);
    const missing = c.items.filter((item) => item.pick && !impPhone(item)).length;
    const p = c.preview;
    return `${head}
      <div class="ag-steps">
        <div><b>1. Dans WhatsApp</b>${kind?.all ? "Affichez la liste de toutes vos discussions, sans filtre, en commençant par le haut." : `Affichez l'étiquette « ${esc(c.label)} » : le filtre en haut de la liste des discussions (ou Menu ⋮ → Étiquettes).`} WhatsApp peut rester derrière cette fenêtre.</div>
        <div><b>2. Ici</b>« Lire l'écran » : les discussions visibles sont lues sur ce PC.</div>
        <div><b>3. Jusqu'en bas</b>Faites défiler la liste dans WhatsApp, puis « Lire la suite ». Recommencez jusqu'à la dernière discussion.</div>
      </div>
      ${c.calib ? calibHtml(c) : `<div class="ag-grab"><button type="button" class="ag-btn is-primary" data-ag="grab" ${c.grabbing ? "disabled" : ""}>${c.grabbing ? "Lecture de WhatsApp…" : c.images.length ? "📷 Lire la suite (après avoir fait défiler)" : "📷 Lire l'écran"}</button>
        ${A.status?.captureArea ? `<button type="button" class="ag-btn is-ghost" data-ag="reframe" ${c.grabbing ? "disabled" : ""}>Recadrer</button>` : ""}</div>`}
      ${c.error ? `<div class="ag-error">${esc(c.error)}</div>` : ""}
      ${c.items.length ? `<div class="ag-summary"><span>${c.items.length} discussion(s) lue(s)</span><span>${c.items.length - names.length} avec numéro</span><span>${names.length} nom(s) enregistré(s)${names.length ? ` · ${found} numéro(s) trouvé(s)` : ""}</span></div>` : ""}
      ${names.length ? `<div class="ag-note"><b>${names.length} contact(s) enregistré(s) sous un nom</b> : WhatsApp n'affiche pas leur numéro. ${kind?.all ? "Sans numéro, ils entrent sous leur nom WhatsApp (le numéro se saisit plus tard dans la colonne Téléphone). Pour avoir les numéros tout de suite : donnez" : "Donnez"} le fichier des contacts du téléphone, l'application y cherche ces noms (le fichier est lu sur ce PC et oublié aussitôt).
          <div class="ag-imp-file"><label class="ag-btn"><input type="file" accept=".vcf,.csv,text/vcard,text/csv" data-ag-contacts hidden />📇 Choisir le fichier des contacts (.vcf ou .csv)</label>
          <span class="ag-muted">Android : Contacts → ⋮ → Exporter → fichier .vcf, puis envoyez-le sur ce PC. Ou contacts.google.com → Exporter → CSV Google.</span></div>
          ${c.contacts ? `<div class="ag-muted">${c.contacts.contacts} contacts dans le fichier · ${Object.keys(c.contacts.matches).length} nom(s) trouvé(s) · ${c.contacts.ambiguous.length} en double · ${c.contacts.missing.length} introuvable(s) : tapez leur numéro ci-dessous ou décochez-les.</div>` : ""}</div>` : ""}
      ${c.items.length ? `<table class="ag-table"><thead><tr><th></th><th>Contact</th><th>Numéro</th><th>Dernier message</th></tr></thead><tbody>
        ${c.items.map((item, index) => `<tr>
          <td><input type="checkbox" data-ag-pick="${index}" ${item.pick ? "checked" : ""} /></td>
          <td>${esc(impName(item) || "—")}${item.kind === "existing" ? `<div class="ag-muted">déjà dans votre liste : sera marqué, pas dupliqué</div>` : ""}</td>
          <td>${item.phone || item.kind === "existing" ? esc(item.phoneDisplay || item.lead?.phoneDisplay || item.phone) : `<input type="text" data-ag-phone="${index}" value="${esc(item.typed ?? item.matched ?? "")}" placeholder="06…" />${item.matched && item.typed == null ? `<div class="ag-muted">trouvé dans les contacts</div>` : item.ambiguous ? `<div class="ag-muted">plusieurs contacts à ce nom</div>` : ""}`}</td>
          <td>${esc(item.timeLabel || "")}</td></tr>`).join("")}
      </tbody></table>` : ""}
      ${p ? `<div class="ag-imp-preview"><b>Vérification :</b> ${p.created} nouveau(x) dans « ${esc(kind?.title || "")} » · ${p.tagged} déjà dans votre liste (marqués) · ${p.already} déjà importé(s) · ${p.skipped.length} ignoré(s)${p.skipped.length ? ` (${esc(p.skipped.slice(0, 3).map((item) => `${item.name || item.phone} : ${item.reason}`).join(" ; "))}${p.skipped.length > 3 ? "…" : ""})` : ""}</div>` : ""}
      <div class="ag-foot"><span class="ag-muted">${missing ? (kind?.all ? `${missing} coché(s) sans numéro : importé(s) sous leur nom WhatsApp. ` : `${missing} coché(s) sans numéro : ignoré(s). `) : ""}Rien n'est envoyé au CRM.</span>
        <span><button type="button" class="ag-btn is-ghost" data-ag="imp-back">← Autre liste</button>
        ${p ? `<button type="button" class="ag-btn is-primary" data-ag="imp-save" ${rows.length ? "" : "disabled"}>Confirmer l'import</button>` : `<button type="button" class="ag-btn is-primary" data-ag="imp-check" ${rows.length && !c.grabbing ? "" : "disabled"}>Vérifier (${rows.length})</button>`}</span></div>`;
  }
  async function importCheck(save) {
    const c = A.capture;
    try {
      const report = await call("/api/capture/import", { method: "POST", body: { kind: c.kind, label: c.label, rows: impRows(c), dryRun: !save } });
      if (!save) { c.preview = report; c.error = ""; renderCapture(); return; }
      toast(`Import « ${c.label} » : ${report.created} ajouté(s), ${report.tagged} déjà dans votre liste (marqués). Annulable dans « Importer une liste ».`, "good");
      A.capture = null;
      renderCapture();
      window.deskReload?.();
    } catch (error) { c.error = error.message; c.preview = null; renderCapture(); }
  }
  async function readContacts(file) {
    const c = A.capture;
    if (!file || c?.mode !== "import") return;
    if (file.size > 15 * 1024 * 1024) { c.error = "Fichier trop gros (15 Mo au plus)."; renderCapture(); return; }
    const text = await file.text();
    const names = c.items.filter((item) => !item.phone && item.kind !== "existing").map((item) => item.name);
    try {
      const result = await call("/api/capture/contacts", { method: "POST", body: { text, names } });
      c.contacts = { contacts: result.contacts, matches: result.matches, ambiguous: result.ambiguous, missing: result.missing };
      c.items.forEach((item) => {
        if (item.phone || item.kind === "existing") return;
        item.matched = result.matches[item.name] || "";
        item.ambiguous = result.ambiguous.includes(item.name);
        if (item.matched) item.pick = true;
      });
      c.error = "";
      c.preview = null;
    } catch (error) { c.error = error.message; }
    renderCapture();
  }

  // ---------- Files to paste in WhatsApp ----------
  // The Desk calls this from a prospect's file button: the file goes to the
  // Windows clipboard, then the Desk opens the chat; the agent pastes and sends.
  window.deskLocalFiles = (ids) => call("/api/agent/media/clipboard", { method: "POST", body: { ids } });
  // One-click WhatsApp call (wacall.ps1): opens the chat, checks it is this prospect,
  // clicks WhatsApp's voice-call icon. Answers { called, reason, message }.
  window.deskWaCall = (leadId) => call("/api/agent/wacall", { method: "POST", body: { leadId } });
  // Calls through the phone on the USB cable, when turned on in the settings of this PC.
  window.deskUsbOn = () => A.status?.usbCalls === true;
  // With the phone on, messages leave through it too (texts, files, the message of an RDV), unless switched back in ⚙.
  window.deskUsbMessagesOn = () => A.status?.usbMessages !== false;
  window.deskUsbCall = (leadId, whatsapp) => call("/api/agent/usb/call", { method: "POST", body: { leadId, whatsapp } });
  window.deskUsbHangUp = () => call("/api/agent/usb/hangup", { method: "POST", body: {} });
  window.deskUsbChat = (leadId) => call("/api/agent/usb/chat", { method: "POST", body: { leadId } });
  // The phone sends its own position in WhatsApp; it records a voice message that the laptop starts, pauses and sends.
  window.deskUsbMessage = (payload) => call("/api/agent/usb/message", { method: "POST", body: payload });
  window.deskUsbLocation = (leadId) => call("/api/agent/usb/location", { method: "POST", body: { leadId } });
  window.deskUsbVoice = (leadId, action) => call("/api/agent/usb/voice", { method: "POST", body: { leadId, action } });
  window.deskMediaOpen = () => call("/api/agent/media/open", { method: "POST", body: {} });
  window.deskWaRead = (leadId) => call("/api/agent/waread", { method: "POST", body: { leadId } });
  // The RDV confirmation sent by the app itself (wacall.ps1 -Send): the text, then the
  // files, in the chat it has verified. Answers { sent, text, files, filesSeen, message }.
  window.deskWaSend = (payload) => call("/api/agent/wasend", { method: "POST", body: payload });
  // ⚙ : her series of « Appeler maintenant », in a few words.
  function alertSeries(stats) {
    if (!stats) return "";
    const answered = (stats.now || 0) + (stats.later || 0) + (stats.closed || 0);
    return ` Series of the open account: <b>×${stats.streak || 0}</b> (record ${stats.best || 0})${answered ? `; today "now" ${stats.now || 0} time${stats.now === 1 ? "" : "s"} out of ${answered}` : ""}.`;
  }
  // ⚙ : the « appel entrant » window, on or off for this PC, and a try of it (nothing rings, nothing is answered).
  async function incomingStep(test, button) {
    const box = document.querySelector("[data-ag-incoming]");
    const say = (html) => { if (box) box.innerHTML = html; };
    button.disabled = true;
    try {
      if (test) {
        say("<p>The window is on the screen: answer it (Space, <b>Répondre</b>, <b>Refuser</b>, or the cross).</p>");
        const { answer } = await call("/api/agent/alert/incoming/test", { method: "POST", body: {} });
        const heard = { call: "Répondre: on a real call the phone would pick up now.", close: "Refuser: on a real call the phone would cut it, and the prospect would go to « À rappeler ».",
          hide: "Hidden: on a real call the phone would go on ringing.", timeout: "No answer: on a real call the window stays for as long as the phone rings." }[String(answer || "").split(":")[0]];
        say(heard ? `<p><b>Test done.</b> ${heard} Nothing was answered and nothing was written.</p>` : "<p><b>The window could not be shown on this PC.</b> Windows PowerShell is needed (it is part of Windows 10 and 11).</p>");
      } else {
        const next = A.status?.alert?.incoming?.on === false;
        const res = await call("/api/agent/alert/incoming", { method: "POST", body: { on: next } });
        if (A.status) A.status.alert = { ...(A.status.alert || {}), incoming: { on: res.on } };
        button.textContent = res.on ? "Turn off" : "Turn on";
        say(`<p><b>${res.on ? "On." : "Off."}</b></p>`);
      }
    } catch (error) { say(`<p>${esc(error.message || "Error")}</p>`); }
    button.disabled = false;
  }
  // ⚙ : the « vous a réécrit » window, on or off for this PC, and a try of it (WhatsApp is not opened, nobody is called).
  // What the app sees of WhatsApp on this PC, in words.
  const followSays = (f) => (f?.on === false ? "<b>Off.</b>" : `<b>On.</b> ${{ ok: `WhatsApp is read: ${f?.count || 0} conversations seen.`, none: "WhatsApp is not open on this PC.", nolist: "WhatsApp shows no conversation list: it is starting, or logged out.", wait: "WhatsApp is starting." }[f?.state] || "Waiting for the first look (20 seconds after the app starts)."}`);
  async function followStep(button) {
    const box = document.querySelector("[data-ag-follow]");
    button.disabled = true;
    try {
      const { on } = await call("/api/agent/follow", { method: "POST", body: { on: A.status?.follow?.on === false } });
      A.status.follow = { ...A.status.follow, on };
      button.textContent = on ? "Turn off" : "Turn on";
      if (box) box.innerHTML = `<p>${followSays({ on })}</p>`;
    } catch (error) { toast(error.message, "error"); }
    button.disabled = false;
  }
  async function messageStep(test, button) {
    const box = document.querySelector("[data-ag-message]");
    const say = (html) => { if (box) box.innerHTML = html; };
    button.disabled = true;
    try {
      if (test) {
        say("<p>The window is in the corner of the screen: answer it (<b>Répondre</b>, <b>Appeler</b>, a click on the name, or the cross).</p>");
        const { answer } = await call("/api/agent/alert/message/test", { method: "POST", body: {} });
        const heard = { reply: "Répondre: for a real prospect the conversation would open in WhatsApp on this PC.", call: "Appeler: for a real prospect the call would start now.", open: "The name: for a real prospect the app would come in front with the status to change.",
          later: "Closed: a real prospect would stay on top of the list, with the unread message.", timeout: "No answer: a real prospect would stay on top of the list, with the unread message.", busy: "Another window of this kind is already on the screen." }[answer];
        say(heard ? `<p><b>Test done.</b> ${heard} Nothing was opened and nothing was written.</p>` : "<p><b>The window could not be shown on this PC.</b> Windows PowerShell is needed (it is part of Windows 10 and 11).</p>");
      } else {
        const res = await call("/api/agent/alert/message", { method: "POST", body: { on: A.status?.alert?.message?.on === false } });
        if (A.status) A.status.alert = { ...(A.status.alert || {}), message: { on: res.on } };
        button.textContent = res.on ? "Turn off" : "Turn on";
        say(`<p><b>${res.on ? "On." : "Off."}</b></p>`);
      }
    } catch (error) { say(`<p>${esc(error.message || "Error")}</p>`); }
    button.disabled = false;
  }
  // ⚙ : the « c'est l'heure de rappeler » window, on or off for this PC, and a try of it (nobody is called, no callback moves).
  async function callbackStep(test, button) {
    const box = document.querySelector("[data-ag-callback]");
    const say = (html) => { if (box) box.innerHTML = html; };
    button.disabled = true;
    try {
      if (test) {
        say("<p>The window is on the screen: answer it (Space, a button, <b>Autre durée</b>, or wait 45 seconds).</p>");
        const { answer } = await call("/api/agent/alert/callback/test", { method: "POST", body: {} });
        const [kind, value] = String(answer || "").split(":");
        const minutes = Number(value) || 5;
        const heard = { call: value === "alt" ? "The small call button: on a real callback the other kind of call would start now." : value === "space" ? "Space: on a real callback the call would start now." : "The big button: on a real callback the call would start now.",
          later: `Put off ${minutes} minute${minutes === 1 ? "" : "s"}: a real callback would move by that much, and the window would come back then.`,
          close: "Closed: a real callback would stay in the list « À rappeler », without a window.", timeout: "No answer in 45 seconds: on a real callback the window would come back 5 minutes later." }[kind];
        say(heard ? `<p><b>Test done.</b> ${heard} Nobody was called and no callback changed.</p>` : "<p><b>The window could not be shown on this PC.</b> Windows PowerShell is needed (it is part of Windows 10 and 11).</p>");
      } else {
        const next = A.status?.alert?.callback?.on === false;
        const res = await call("/api/agent/alert/callback", { method: "POST", body: { on: next } });
        if (A.status) A.status.alert = { ...(A.status.alert || {}), callback: { on: res.on } };
        button.textContent = res.on ? "Turn off" : "Turn on";
        say(`<p><b>${res.on ? "On." : "Off."}</b></p>`);
      }
    } catch (error) { say(`<p>${esc(error.message || "Error")}</p>`); }
    button.disabled = false;
  }
  // ⚙ : the « nouveau prospect » window, on or off for this PC, and a try of it (nobody is called).
  async function alertStep(test, button) {
    const box = document.querySelector("[data-ag-alert]");
    const say = (html) => { if (box) box.innerHTML = html; };
    button.disabled = true;
    try {
      if (test) {
        say("<p>The window is on the screen: answer it (Space, a button, or wait 45 seconds).</p>");
        const { answer } = await call("/api/agent/alert/test", { method: "POST", body: {} });
        const kind = String(answer || "").split(":")[0];
        const heard = { call: answer === "call:space" ? "Space: on a real prospect the WhatsApp call would start now." : "The big button: on a real prospect the WhatsApp call would start now.", later: "\"Dans 5 min\": on a real prospect the window would come back in 5 minutes.", close: "Closed: on a real prospect the window would not come back.", timeout: "No answer in 45 seconds: on a real prospect the window would come back in 5 minutes.", busy: "Another window of this kind is already on the screen." }[kind];
        say(heard ? `<p><b>Test done.</b> ${heard} Nobody was called, and the series did not change.</p>` : "<p><b>The window could not be shown on this PC.</b> Windows PowerShell is needed (it is part of Windows 10 and 11).</p>");
      } else {
        const next = A.status?.alert?.on === false;
        const res = await call("/api/agent/alert", { method: "POST", body: { on: next } });
        if (A.status) A.status.alert = { ...(A.status.alert || {}), on: res.on };
        button.textContent = res.on ? "Turn off" : "Turn on";
        say(`<p><b>${res.on ? "On." : "Off."}</b>${alertSeries(A.status?.alert?.stats)}</p>`);
      }
    } catch (error) { say(`<p>${esc(error.message || "Error")}</p>`); }
    button.disabled = false;
  }
  // The agent's own quick messages, kept on this PC.
  window.deskQuick = {
    list: () => call("/api/agent/quick"),
    save: (message) => call("/api/agent/quick", { method: "POST", body: message }),
    remove: (id) => call(`/api/agent/quick/${encodeURIComponent(id)}`, { method: "DELETE" }),
    // The order she gives her messages and the centre's: the ids, as arranged.
    order: (ids) => call("/api/agent/quick/order", { method: "POST", body: { ids } }),
  };
  const sizeLabel = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} Mo` : `${Math.max(1, Math.round(bytes / 1024))} Ko`);
  const kindIcon = (item) => (item.kind === "video" ? "🎬" : item.kind === "image" ? "🖼️" : item.kind === "audio" ? "🎤" : "📎");
  // The settings window (⚙) is in English (the agents' screens stay in French).
  const agoEn = (iso) => {
    if (!iso) return "never";
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 1440) return `${Math.round(minutes / 60)} h ago`;
    return `${Math.round(minutes / 1440)} days ago`;
  };
  function filesHtml(s) {
    const media = s.media || [];
    return `<section class="ag-files"><h3>Centre media (photos, directions video, brochure…)</h3>
      <p class="ag-muted">The app reads the files in the folder below. Name them by use: <code>localisation-plan.jpg</code>, <code>localisation-video.mp4</code>, <code>localisation-vocal.mp3</code> (a recorded voice message), <code>brochure.pdf</code>. A message whose attached files are <code>localisation</code> takes every file that starts with "localisation". Tip: a shared folder (Google Drive for desktop, OneDrive) gives every PC the same files.</p>
      <div class="ag-folder"><code>${esc(s.mediaDir || "")}</code><button type="button" class="ag-btn" data-ag="media-open">Open folder</button><button type="button" class="ag-btn is-ghost" data-ag="media-folder">Change folder</button></div>
      ${media.length ? `<ul>${media.map((item) => `<li><span>${kindIcon(item)} <b>${esc(item.name)}</b> <small class="ag-muted">${esc(item.ext.toUpperCase())} · ${sizeLabel(item.size)}${item.tooBig ? " · too large (100 MB max.)" : ""}</small></span></li>`).join("")}</ul>` : `<p class="ag-muted">The folder is empty.</p>`}
      <form class="ag-media-form" data-ag-media><input name="file" type="file" required accept=".mp4,.mov,.m4v,.3gp,.jpg,.jpeg,.png,.webp,.pdf,.mp3,.m4a,.ogg,.opus,.wav,.aac" /><button type="submit" class="ag-btn">Copy to folder</button></form>
      <h4 class="ag-sub">Location video</h4>
      <p class="ag-muted">The video file sent by the message component « Vidéo de localisation ». It stays on this PC, wherever you keep it: WhatsApp on this PC sends that exact file to the prospect's chat, and nothing is ever picked in a phone's gallery. Link it once; replace the file or link another one whenever the video changes.</p>
      <div class="ag-folder"><code>${s.locationVideo ? esc(s.locationVideo.path) : "Not linked yet"}</code><button type="button" class="ag-btn" data-ag="video-pick">Choose video…</button><button type="button" class="ag-btn is-ghost" data-ag="video-path">Paste a path</button>${s.locationVideo ? `<button type="button" class="ag-btn is-ghost" data-ag="video-unlink">Unlink</button>` : ""}</div>
      ${s.locationVideo ? `<p class="${s.locationVideo.missing || s.locationVideo.tooBig ? "ag-error" : "ag-muted"}">${s.locationVideo.missing ? "This file is no longer there (moved or deleted): link the video again." : s.locationVideo.tooBig ? "This video is larger than 100 MB: WhatsApp would refuse it." : `Linked: ${esc(s.locationVideo.name)} · ${sizeLabel(s.locationVideo.size)}`}</p>` : ""}
    </section>`;
  }

  // ---------- Settings / transparency ----------
  async function openReportPreview() {
    try {
      const report = await call("/api/agent/report-preview");
      const y = A.status?.sync || {};
      $("#agModal").innerHTML = `<div class="ag-scrim" data-ag="modal-close"></div><div class="ag-modal is-mid" role="dialog" aria-label="Envoi au CRM">
        <div class="ag-modal-head"><h2>Ce que ce PC envoie au CRM</h2><button type="button" class="ag-btn is-ghost" data-ag="modal-close">Fermer</button></div>
        <p>Toutes les ${y.everyMinutes || 10} minutes, une <b>copie de vos prospects</b> part au CRM : nom, numéro, statut, notes, rappels, RDV et historique. L'administrateur la voit dans le CRM, sans pouvoir la modifier : les prospects se travaillent ici.</p>
        <dl class="ag-dl"><dt>Dernière synchro</dt><dd>${y.lastSyncAt ? `${ago(y.lastSyncAt)} (${timeOf(y.lastSyncAt)})` : "pas encore faite"}</dd>
          <dt>Changements à envoyer</dt><dd>${y.pending || 0} prospect(s)</dd>
          ${y.lastError ? `<dt>Dernière erreur</dt><dd>${esc(y.lastError)}</dd>` : ""}</dl>
        <details class="ag-check"><summary>Chiffres du jour, envoyés aussi toutes les 5 minutes</summary><pre class="ag-pre">${esc(JSON.stringify(report, null, 1))}</pre></details>
        <div class="ag-foot"><span class="ag-muted">Sans Internet, rien n'est perdu : l'envoi reprend tout seul.</span><button type="button" class="ag-btn is-primary" data-ag="sync">Synchroniser maintenant</button></div></div>`;
    } catch (error) { toast(error.message, "error"); }
  }
  // Check for updates: the same version offers nothing to download; a newer one is
  // downloaded, checked and installed, then the app restarts by itself.
  async function updateStep(install, button) {
    const box = document.querySelector("[data-ag-update]");
    if (!box || button.disabled) return;
    button.disabled = true;
    box.innerHTML = `<p class="ag-muted">${install ? "Downloading and installing… keep this window open." : "Checking…"}</p>`;
    try {
      if (!install) {
        const found = await call("/api/agent/update");
        if (found.error) box.innerHTML = `<p class="ag-bad">${esc(found.error)}</p>`;
        else if (!found.newer) box.innerHTML = `<p><b>This PC is up to date</b> (version ${esc(found.current)}). Nothing to download.</p>`;
        else box.innerHTML = `<p><b>Version ${esc(found.latest)} is available</b> (this PC has ${esc(found.current)}).${found.notes ? ` ${esc(found.notes)}` : ""}</p><p class="ag-muted">The app restarts after the update and everyone logs in again. Prospects, settings and the key stay as they are.</p><div class="ag-foot" style="justify-content:flex-start"><button type="button" class="ag-btn is-primary" data-ag="update-install">Download and install version ${esc(found.latest)}</button></div>`;
      } else {
        const done = await call("/api/agent/update/install", { method: "POST", body: {} });
        box.innerHTML = `<p><b>Version ${esc(done.version)} is being installed.</b> The app restarts in a few seconds and this window reloads by itself.</p>`;
      }
    } catch (error) { box.innerHTML = `<p class="ag-bad">${esc(error.message)}</p>`; }
    button.disabled = false;
  }
  const USB_SAY = { ready: "Phone connected and ready.", unauthorized: "Phone found: unlock it and accept \"Allow USB debugging\" (tick \"Always allow\").", none: "No phone found: plug in the USB cable, unlock the phone, and check that USB debugging is on.", several: "Several phones are plugged in: leave only one." };
  async function usbStep(toggle, button) {
    const box = document.querySelector("[data-ag-usb]");
    if (!box || button.disabled) return;
    button.disabled = true;
    box.innerHTML = `<p class="ag-muted">${toggle && !A.status.usbCalls ? "Getting the phone tool from Google (once)…" : "Checking…"}</p>`;
    try {
      const found = toggle ? await call("/api/agent/usb", { method: "POST", body: { on: !A.status.usbCalls } }) : await call("/api/agent/usb");
      A.status.usbCalls = found.on;
      if (toggle) { openSettings(); return; }
      box.innerHTML = `<p><b>${found.on ? "On." : "Off."}</b> ${found.installed ? esc(USB_SAY[found.phone] || "") : "The phone tool is not installed yet: click Turn on."}</p>`;
    } catch (error) { box.innerHTML = `<p class="ag-bad">${esc(error.message)}</p>`; }
    button.disabled = false;
  }
  function openSettings() {
    const s = A.status;
    const u = s.user || {};
    const admin = u.role === "admin";
    $("#agModal").innerHTML = `<div class="ag-scrim" data-ag="modal-close"></div><div class="ag-modal" role="dialog" aria-label="Settings" lang="en">
      <div class="ag-modal-head"><h2>Settings for this PC</h2><button type="button" class="ag-btn is-ghost" data-ag="modal-close">Close</button></div>
      <dl class="ag-dl"><dt>Open account</dt><dd>${esc(u.agentName || "")} ${admin ? "(opened by the admin)" : `(${esc(u.username || "")})`}</dd><dt>App key</dt><dd>${esc(s.agent?.name || "")}</dd><dt>CRM</dt><dd>${esc(s.crmHost)}</dd><dt>Known ad codes</dt><dd>${s.codes}</dd>
        <dt>Data on this PC</dt><dd>${esc(s.dataDir)}</dd><dt>Version</dt><dd>${esc(s.version)}</dd></dl>
      <section class="ag-backup"><h3>Courses, levels and statuses</h3>
        <p class="ag-muted">The lists in the "Formation" and "Niveau / Étude" fields, and your own statuses in the status window. Edit them here, no new install needed.</p>
        <div class="ag-foot" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="ag-btn is-primary" data-ag="courses-open">Edit course list</button><button type="button" class="ag-btn is-primary" data-ag="levels-open">Edit level list</button><button type="button" class="ag-btn is-primary" data-ag="statuses-open">Edit my statuses</button></div></section>
      <section class="ag-backup"><h3>Calls through the phone (USB cable)</h3>
        <p>The phone is plugged into this PC with a USB cable and dials when you click <b>Appeler</b>. Voice and microphone stay on the phone: pair the headset with the phone, not with the PC. Android only.</p>
        <p class="ag-muted">Once on the phone: Settings &gt; About phone &gt; tap "Build number" 7 times, then Developer options &gt; USB debugging. Plug it in and accept "Always allow from this computer".</p>
        <div class="ag-foot" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="ag-btn is-primary" data-ag="usb-toggle">${s.usbCalls ? "Turn off" : "Turn on"}</button><button type="button" class="ag-btn" data-ag="usb-check">Check the phone</button></div>
        <div data-ag-usb aria-live="polite">${s.usbCalls ? "<p><b>On.</b></p>" : ""}</div>
        ${s.usbCalls ? `<h4 class="ag-sub">Messages</h4>
        <p>${s.usbMessages !== false ? "<b>Sent by the phone.</b> Texts, files of the media folder, the location video and the message of an RDV leave through WhatsApp on the phone: nothing moves on this PC's screen, and the agent keeps working. Files are copied from this PC over the cable, never picked in the phone's gallery." : "<b>Sent by WhatsApp on this PC.</b> The app opens the chat in WhatsApp for Windows, pastes the text and the files and presses Enter: the mouse and the keyboard must be left alone meanwhile."}</p>
        <div class="ag-foot" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="ag-btn" data-ag="usb-messages">${s.usbMessages !== false ? "Send with WhatsApp on this PC instead" : "Send through the phone"}</button></div>` : ""}</section>
      <section class="ag-backup"><h3>New lead: "call now" window</h3>
        <p>When a new WhatsApp prospect arrives and the agent is free (no call on the phone, no voice message being recorded, no window open in the app), a big <b>Appeler maintenant</b> window comes in front of every other program. A click, or the <b>Space</b> key whatever program is in front, starts the WhatsApp call${s.usbCalls ? " on the phone" : ""}. <b>Dans 5 min</b> asks again later, <b>Fermer</b> (or Esc) drops it for that prospect.</p>
        <p class="ag-muted">Only for a prospect nobody has contacted yet. Nothing is called without that click or that key. Left unanswered, the window closes after 45 seconds and comes back 5 minutes later, 3 times at most.</p>
        <p>To make "now" the answer worth giving, the window shows a clock running since the prospect wrote, and the agent's <b>series</b>: her answers <b>Appeler maintenant</b> in a row. <b>Dans 5 min</b> and <b>Fermer</b> put the series back to zero; a window nobody answered does not.</p>
        <p>The agents are also <b>ranked</b> each day by the share of their new prospects they called at once (not by the number: they do not receive the same number of prospects). The ranking is in the app's top bar, in the window (with how many more immediate calls it takes to reach 1st place) and in the CRM (Agent reports). For it, this PC sends its agents' counts to the CRM: numbers only, nothing of the prospects.${s.alert?.ranking?.crm === false ? " <b>The CRM does not have the ranking yet</b> (it needs its update): only this PC's accounts are ranked for now." : ""}</p>
        <div class="ag-foot" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="ag-btn is-primary" data-ag="alert-toggle">${s.alert?.on === false ? "Turn on" : "Turn off"}</button><button type="button" class="ag-btn" data-ag="alert-test">Show the window (test: no call)</button></div>
        <div data-ag-alert aria-live="polite"><p><b>${s.alert?.on === false ? "Off." : "On."}</b>${alertSeries(s.alert?.stats)}</p></div>
        <h4 class="ag-sub">Sound of a new lead</h4>
        <p class="ag-muted">Played when the window appears. The app has its own cash-register sound; to hear another one (a sale notification you downloaded, for example), link that file here: it stays on this PC. wav, mp3, m4a, wma or aac, 5 MB at most.</p>
        <div class="ag-folder"><code>${s.alert?.sound?.kind === "file" ? esc(s.alert.sound.path) : s.alert?.sound?.kind === "none" ? "No sound" : "The app's own sound"}</code><button type="button" class="ag-btn" data-ag="alert-sound-pick">Choose a sound…</button><button type="button" class="ag-btn is-ghost" data-ag="alert-sound-path">Paste a path</button>${s.alert?.sound?.kind !== "builtin" ? `<button type="button" class="ag-btn is-ghost" data-ag="alert-sound-builtin">App's own sound</button>` : ""}${s.alert?.sound?.kind !== "none" ? `<button type="button" class="ag-btn is-ghost" data-ag="alert-sound-none">No sound</button>` : ""}</div>
        ${s.alert?.sound?.missing ? `<p class="ag-error">This file is no longer there (moved or deleted): the app's own sound plays until you link it again.</p>` : ""}</section>
      <section class="ag-backup"><h3>Callback: "time to call back" window</h3>
        <p>When an agent programs a callback (<b>À rappeler</b>: in 30 minutes, at an hour, tomorrow, on a date), the same big window comes in front of every other program when that time arrives: <b>Rappeler maintenant</b> (a click, or the <b>Space</b> key) starts the call${s.usbCalls ? " on the phone" : ""}. <b>Dans 5 min</b>, <b>Dans 10 min</b> or <b>Autre durée</b> (her own number of minutes) move the callback, and the window comes back then. <b>Fermer</b> (or Esc) leaves the callback in her list « À rappeler ».</p>
        <p class="ag-muted">It waits while she is on a call or has a window open in the app. Left unanswered, it closes after 45 seconds and comes back 5 minutes later, 3 times at most. A callback more than 2 hours late gets no window: it is in the list « Rappels en retard ». The app must be running on this PC at that time.</p>
        <div class="ag-foot" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="ag-btn is-primary" data-ag="callback-toggle">${s.alert?.callback?.on === false ? "Turn on" : "Turn off"}</button><button type="button" class="ag-btn" data-ag="callback-test">Show the window (test: no call)</button></div>
        <div data-ag-callback aria-live="polite"><p><b>${s.alert?.callback?.on === false ? "Off." : "On."}</b></p></div></section>
      <section class="ag-backup"><h3>Messages: "wrote again" window</h3>
        <p>When a prospect of the list comes back on WhatsApp (after a day or more without an exchange, an old discussion, or an answer to the agent's intro), a small window appears in the corner of the screen with the name, the status and the message. <b>Répondre</b> opens that conversation in WhatsApp on this PC, <b>Appeler</b> starts the call, a click on the name shows the status in the app. It never takes the keyboard.</p>
        <p class="ag-muted">Not for each message of a conversation under way: those only bring the prospect to the top of the list, with the number of unread messages. The window waits while she is on a call or has a window open in the app, and leaves after 25 seconds. WhatsApp on this PC must be running with its notifications on: that is how the app hears the messages.</p>
        <div class="ag-foot" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="ag-btn is-primary" data-ag="message-toggle">${s.alert?.message?.on === false ? "Turn on" : "Turn off"}</button><button type="button" class="ag-btn" data-ag="message-test">Show the window (test)</button></div>
        <div data-ag-message aria-live="polite"><p><b>${s.alert?.message?.on === false ? "Off." : "On."}</b></p></div></section>
      <section class="ag-backup"><h3>WhatsApp: last conversations on top</h3>
        <p>The app looks at the conversation list of WhatsApp on this PC. When an agent writes to a prospect, calls or opens the conversation there, or does it on the phone (WhatsApp shows the same conversations on both), that prospect comes to the <b>top of the list</b>: the status is changed without searching. A message read in WhatsApp is no longer counted as unread.</p>
        <p class="ag-muted">Read only: nothing is clicked or written in WhatsApp. Only the time is kept, and only for prospects of the list; it is never counted as a contact or a result. WhatsApp must be open on this PC, or minimised, and logged in.</p>
        <div class="ag-foot" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="ag-btn is-primary" data-ag="follow-toggle">${s.follow?.on === false ? "Turn on" : "Turn off"}</button></div>
        <div data-ag-follow aria-live="polite"><p>${followSays(s.follow)}</p></div></section>
      <section class="ag-backup"><h3>Incoming calls: "the phone rings" window</h3>
        <p>When the phone on the USB cable rings (a normal call or a WhatsApp call), a big window comes in front of every other program with the caller: the prospect's name, status and formation when the number is in the list. <b>Répondre</b> (a click, or the <b>Space</b> key) makes the phone pick up; <b>Refuser</b> cuts the call. As soon as the call is taken, on the laptop or on the phone itself, the prospect's status window opens. A caller who is not in the list is added as a prospect.</p>
        <p class="ag-muted">A call that is not taken is written in the prospect's history, and the prospect goes to « À rappeler » (at once for a missed call, 10 minutes later for a refused one). The sound stays on the phone and its headset. ${s.usbCalls ? "" : "<b>It needs the calls through the phone (USB cable) to be on, above.</b>"}</p>
        <div class="ag-foot" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="ag-btn is-primary" data-ag="incoming-toggle">${s.alert?.incoming?.on === false ? "Turn on" : "Turn off"}</button><button type="button" class="ag-btn" data-ag="incoming-test">Show the window (test: no call)</button></div>
        <div data-ag-incoming aria-live="polite"><p><b>${s.alert?.incoming?.on === false ? "Off." : "On."}</b></p></div></section>
      <section class="ag-backup"><h3>Updates</h3>
        <p>This PC has version <b>${esc(s.version)}</b>. New versions are downloaded from the project's GitHub page: no file to carry from PC to PC.</p>
        <div class="ag-foot" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="ag-btn is-primary" data-ag="update-check">Check for updates</button></div>
        <div data-ag-update aria-live="polite"></div></section>
      ${filesHtml(s)}
      <div class="ag-foot" style="justify-content:flex-start;flex-wrap:wrap">
        ${admin ? `<a class="ag-btn" href="/api/agent/backup">Download a backup</a>` : ""}
        <button type="button" class="ag-btn" data-ag="notify">Turn on Windows reminders</button>
        <button type="button" class="ag-btn" data-ag="listen-toggle">${s.listener?.paused ? "Resume" : "Pause"} WhatsApp listening</button>
        ${admin ? `<button type="button" class="ag-btn" data-ag="reconnect">Change key</button>` : ""}
      </div>
      ${backupHtml(s, admin)}</div>`;
  }
  // Three copies of the prospects: this PC, the day's files outside the app, the CRM.
  function backupHtml(s, admin) {
    const b = s.backup || {};
    return `<section class="ag-backup"><h3>Backups</h3>
      <p>Every hour, today's copy (<b>.json</b> to restore, <b>.csv</b> for Excel) is written to <b>${esc(b.dir || "")}</b> and kept 60 days. Last one: <b>${esc(agoEn(b.lastAt))}</b>.${b.lastError ? ` <span class="ag-bad">Problem: ${esc(b.lastError)}</span>` : ""}</p>
      <p class="ag-muted">The CRM keeps a copy too (every 10 minutes). A new PC connected with the agent's key gets her prospects back automatically.</p>
      ${admin ? `<div class="ag-foot" style="justify-content:flex-start;flex-wrap:wrap">
        <button type="button" class="ag-btn" data-ag="backups-open">Open folder</button>
        <button type="button" class="ag-btn" data-ag="backups-now">Back up now</button>
        <button type="button" class="ag-btn" data-ag="restore-crm">Restore from the CRM</button>
        <label class="ag-btn">Import a backup<input type="file" accept=".json,application/json" data-ag-restore-file hidden /></label>
      </div>
      <p class="ag-muted">Restoring or importing never deletes anything: missing prospects are added, existing ones keep their most recent version.</p>` : ""}
    </section>`;
  }
  // Lists kept on this PC and edited by the agents: the courses of « Formation » and
  // the levels of « Niveau / Étude ». Any account can edit them.
  const LISTS = {
    courses: { api: "/api/agent/courses", title: "Training courses", hint: 'The list in the "Formation" field, in this order. Prospects already entered keep their course.', one: "course", saved: "Course list saved ✓" },
    levels: { api: "/api/agent/levels", title: "Education levels", hint: 'The list in the "Niveau / Étude" field, in this order. Prospects already entered keep their level. "Sans niveau" always stays: choosing it marks the prospect as not qualified.', one: "level", saved: "Level list saved ✓" },
  };
  async function openList(kind) {
    try {
      const data = await call(LISTS[kind].api);
      A.courses = { kind, list: data[kind].slice(), defaults: data.defaults, fixed: data.fixed || "" };
      renderCourses();
      setTimeout(() => document.querySelector("[data-ag-course-new]")?.focus(), 50);
    } catch (error) { toast(error.message, "error"); }
  }
  const openCourses = () => openList("courses");
  function renderCourses() {
    const c = A.courses;
    if (!c) return;
    const L = LISTS[c.kind];
    const typed = document.querySelector("[data-ag-course-new]")?.value || "";
    const rows = c.list.map((name, i) => {
      const fixed = c.fixed && name === c.fixed;
      return `<li class="ag-course">
        <span class="ag-course-no">${i + 1}</span>
        <input class="ag-course-name" data-ag-course="${i}" value="${esc(name)}" maxlength="60" aria-label="${L.one} ${i + 1}" ${fixed ? "readonly" : ""} />
        <button type="button" class="ag-btn is-ghost" data-ag="course-up" data-i="${i}" ${i ? "" : "disabled"} aria-label="Move up" title="Move up">↑</button>
        <button type="button" class="ag-btn is-ghost" data-ag="course-down" data-i="${i}" ${i < c.list.length - 1 ? "" : "disabled"} aria-label="Move down" title="Move down">↓</button>
        <button type="button" class="ag-btn is-ghost ag-course-del" data-ag="course-del" data-i="${i}" ${fixed ? 'disabled title="Always in the list"' : 'title="Remove"'} aria-label="Remove ${esc(name)}">✕</button></li>`;
    }).join("");
    $("#agModal").innerHTML = `<div class="ag-scrim" data-ag="modal-close"></div><div class="ag-modal is-mid" role="dialog" aria-label="${L.title}" lang="en">
      <div class="ag-modal-head"><h2>${L.title}</h2><button type="button" class="ag-btn is-ghost" data-ag="modal-close">Close</button></div>
      <p class="ag-muted">${L.hint}</p>
      <ol class="ag-courses">${rows || `<li class="ag-muted">No ${L.one} yet.</li>`}</ol>
      <div class="ag-course-add"><input data-ag-course-new maxlength="60" placeholder="New ${L.one}" aria-label="New ${L.one}" value="${esc(typed)}" /><button type="button" class="ag-btn" data-ag="course-add">Add</button></div>
      <div class="ag-foot"><button type="button" class="ag-btn is-ghost" data-ag="courses-reset">Default list</button><button type="button" class="ag-btn is-primary" data-ag="courses-save">Save</button></div></div>`;
  }
  function addCourse() {
    const input = document.querySelector("[data-ag-course-new]");
    const name = (input?.value || "").replace(/\s+/g, " ").trim();
    if (!name || !A.courses) return;
    if (A.courses.list.some((item) => item.toLowerCase() === name.toLowerCase())) { toast("Already in the list.", "error"); return; }
    A.courses.list.push(name.slice(0, 60));
    if (input) input.value = "";
    renderCourses();
    document.querySelector("[data-ag-course-new]")?.focus();
  }
  window.deskLevels = { open: () => openList("levels") };
  window.deskCourses = { open: openCourses };
  // The agents' own statuses, shown in the status window under « Mes statuts ».
  async function openStatuses() {
    try {
      const data = await call("/api/agent/statuses");
      A.statuses = data.statuses.map((item) => ({ ...item }));
      renderStatuses();
      setTimeout(() => document.querySelector("[data-ag-status-new]")?.focus(), 50);
    } catch (error) { toast(error.message, "error"); }
  }
  const DAY_CHOICES = [[0, "No follow-up"], [1, "Follow up in 1 day"], [2, "Follow up in 2 days"], [3, "Follow up in 3 days"], [7, "Follow up in 1 week"], [14, "Follow up in 2 weeks"], [30, "Follow up in 1 month"]];
  const daySelect = (value, attrs) => `<select class="ag-status-days" ${attrs}>${DAY_CHOICES.map(([days, label]) => `<option value="${days}" ${Number(value) === days ? "selected" : ""}>${label}</option>`).join("")}${DAY_CHOICES.some(([days]) => days === Number(value)) ? "" : `<option value="${Number(value)}" selected>Follow up in ${Number(value)} days</option>`}</select>`;
  function renderStatuses() {
    const list = A.statuses;
    if (!list) return;
    // Redrawing the list (a row removed) must not wipe the status being typed, nor its follow-up.
    const typed = document.querySelector("[data-ag-status-new]")?.value || "";
    const typedDays = document.querySelector("[data-ag-status-new-days]")?.value;
    const rows = list.map((item, i) => `<li class="ag-course">
        <span class="ag-course-no">${i + 1}</span>
        <input class="ag-course-name" data-ag-status="${i}" value="${esc(item.label)}" maxlength="40" aria-label="Status ${i + 1}" />
        ${daySelect(item.days, `data-ag-status-days="${i}" aria-label="Follow-up for status ${i + 1}"`)}
        <button type="button" class="ag-btn is-ghost ag-course-del" data-ag="status-del" data-i="${i}" aria-label="Remove ${esc(item.label)}" title="Remove">✕</button></li>`).join("");
    $("#agModal").innerHTML = `<div class="ag-scrim" data-ag="modal-close"></div><div class="ag-modal is-mid" role="dialog" aria-label="My statuses" lang="en">
      <div class="ag-modal-head"><h2>My statuses</h2><button type="button" class="ag-btn is-ghost" data-ag="modal-close">Close</button></div>
      <p class="ag-muted">Your own results after talking to a prospect (e.g. "Will come with a friend"). They show in the status window under « Mes statuts ». The prospect stays in your list as « En discussion »; with a follow-up, a reminder is created.</p>
      <ol class="ag-courses">${rows || '<li class="ag-muted">No status yet.</li>'}</ol>
      <div class="ag-course-add"><input data-ag-status-new maxlength="40" placeholder="New status" aria-label="New status" value="${esc(typed)}" />${daySelect(typedDays === undefined ? 2 : Number(typedDays), 'data-ag-status-new-days aria-label="Follow-up for the new status"')}<button type="button" class="ag-btn" data-ag="status-add">Add</button></div>
      <div class="ag-foot"><span class="ag-muted">The CRM's own statuses (RDV, BV…) don't change.</span><button type="button" class="ag-btn is-primary" data-ag="statuses-save">Save</button></div></div>`;
  }
  function addStatus() {
    const input = document.querySelector("[data-ag-status-new]");
    const label = (input?.value || "").replace(/\s+/g, " ").trim();
    if (!label || !A.statuses) return;
    if (A.statuses.some((item) => item.label.toLowerCase() === label.toLowerCase())) { toast("Already in the list.", "error"); return; }
    const days = document.querySelector("[data-ag-status-new-days]");
    A.statuses.push({ label: label.slice(0, 40), days: Number(days?.value || 0) });
    // Added: the entry line starts empty again.
    if (input) input.value = "";
    if (days) days.value = "2";
    renderStatuses();
    document.querySelector("[data-ag-status-new]")?.focus();
  }
  window.deskStatuses = { open: openStatuses };
  const restoredText = (r) => `${r.leads.added} prospect(s) added, ${r.leads.updated} updated, ${r.leads.kept} already up to date.`;
  // The admin's list of this PC's accounts: open one, give a new password.
  async function openAccounts() {
    try {
      const { accounts } = await call("/api/auth/accounts");
      const open = A.status?.user?.agentId;
      const rows = accounts.map((a) => `<tr class="${a.agentId === open ? "is-on" : ""}">
          <td><b>${esc(a.name)}</b>${a.keyAgent ? ` <span class="ag-muted">· clé de ce PC</span>` : ""}</td>
          <td>${a.username ? esc(a.username) : `<span class="ag-muted">pas encore d'accès</span>`}</td>
          <td>${a.leads}</td>
          <td>${a.lastLoginAt ? ago(a.lastLoginAt) : "—"}</td>
          <td class="ag-acc-act">${a.agentId === open ? `<span class="ag-kind k-new">Ouvert</span>` : `<button type="button" class="ag-btn" data-ag="acc-open" data-id="${esc(a.agentId)}">Ouvrir</button>`}${a.username ? ` <button type="button" class="ag-btn is-ghost" data-ag="acc-reset" data-user="${esc(a.username)}">Mot de passe</button>` : ""}</td></tr>
        ${a.username ? `<tr hidden data-ag-reset-row="${esc(a.username)}"><td colspan="5"><form class="ag-inline" data-ag-reset="${esc(a.username)}"><label>Nouveau mot de passe pour <b>${esc(a.username)}</b><input name="password" type="password" required minlength="6" autocomplete="new-password" /></label><button type="submit" class="ag-btn is-primary">Enregistrer</button></form></td></tr>` : ""}`).join("");
      $("#agModal").innerHTML = `<div class="ag-scrim" data-ag="modal-close"></div><div class="ag-modal is-mid" role="dialog" aria-label="Comptes de ce PC">
        <div class="ag-modal-head"><h2>Comptes de ce PC</h2><button type="button" class="ag-btn is-ghost" data-ag="modal-close">Fermer</button></div>
        <p class="ag-muted">Chaque agent crée son accès sur l'écran de connexion. Ouvrez un compte pour voir et travailler ses prospects.</p>
        <table class="ag-table"><thead><tr><th>Agent</th><th>Utilisateur</th><th>Prospects</th><th>Dernière connexion</th><th></th></tr></thead><tbody>${rows}</tbody></table>
        <details class="ag-check ag-adminpass"><summary>Changer le mot de passe admin</summary>
          <form data-ag-adminpass>
            <label class="ag-field"><span>Mot de passe actuel</span><input name="current" type="password" required autocomplete="current-password" /></label>
            <label class="ag-field"><span>Nouveau mot de passe</span><input name="next" type="password" required minlength="6" autocomplete="new-password" /></label>
            <label class="ag-field"><span>Confirmer le nouveau mot de passe</span><input name="confirm" type="password" required minlength="6" autocomplete="new-password" /></label>
            <button type="submit" class="ag-btn is-primary">Enregistrer</button>
          </form></details></div>`;
    } catch (error) { toast(error.message, "error"); }
  }
  // ---------- Listener log: what the WhatsApp listener heard (this session only) ----------
  const OUTCOME = {
    new: ["Nouveau prospect ajouté", "k-new"],
    recontact: ["A réécrit : remis dans « Aujourd'hui »", "k-existing"],
    known: ["Déjà suivi : rien à faire", "k-known"],
    saved: ["Contact enregistré : saisissez son numéro", "k-name-only"],
    added: ["Ajouté", "k-new"],
    "new-name": ["Nouveau prospect ajouté sous son nom WhatsApp : numéro à demander", "k-new"],
  };
  function openListen() { A.listenOpen = true; A.heardKey = ""; renderListen(true); }
  function renderListen(force = false) {
    const s = A.status;
    if (!s || !A.listenOpen) return;
    const heard = s.heard || [];
    const key = JSON.stringify([heard, s.listener, s.seen]);
    const typing = [...document.querySelectorAll("[data-ag-heard-phone]")].some((input) => input.value.trim());
    if (!force && (key === A.heardKey || typing)) return;
    A.heardKey = key;
    const l = s.listener || {};
    const fresh = l.listenerCheckedAt && Date.now() - Date.parse(l.listenerCheckedAt) < 60 * 1000;
    const line = l.paused ? "⏸ En pause : les nouveaux messages ne sont pas ajoutés."
      : l.listener === "on" && fresh ? `✅ À l'écoute (vérifié ${ago(l.listenerCheckedAt)}). Dernier message WhatsApp : ${l.lastWhatsappAt ? timeOf(l.lastWhatsappAt) : "aucun depuis le démarrage"}.`
      : l.listener === "unsupported" ? "⚠️ Écoute indisponible sur ce PC (Windows trop ancien ?) : utilisez 📷 Capture WhatsApp."
      : `❌ Écoute arrêtée : ${l.lastError || "raison inconnue"}.`;
    $("#agModal").innerHTML = `<div class="ag-scrim" data-ag="listen-close"></div><div class="ag-modal" role="dialog" aria-label="Écoute WhatsApp">
      <div class="ag-modal-head"><h2>Écoute WhatsApp</h2><button type="button" class="ag-btn is-ghost" data-ag="listen-close">Fermer</button></div>
      <p class="ag-listen-state">${esc(line)}</p>
      ${s.seen ? `<p class="ag-muted">Depuis le démarrage de l'application : ${s.seen.notifications} notification(s) WhatsApp, dont ${s.seen.messages} message(s) d'une personne.${s.seen.notifications > s.seen.messages ? " Les autres : groupes ou résumés (« 3 nouveaux messages »)." : ""}${s.seen.notifications === 0 ? " Aucune : WhatsApp n'envoie pas de notification à Windows (voir la liste ci-dessous)." : ""}</p>` : ""}
      <details class="ag-check" ${heard.length ? "" : "open"}><summary>Pour que l'écoute entende les messages (à vérifier une fois)</summary><ol>
        <li>L'application <b>WhatsApp</b> pour Windows est ouverte et connectée au numéro de travail (la fenêtre peut être réduite).</li>
        <li>WhatsApp : ⚙ Paramètres → Notifications → notifications de messages activées <b>et « Afficher les aperçus »</b> (sans aperçu, pas de numéro ni de code pub).</li>
        <li>Windows : Paramètres → Système → Notifications → <b>WhatsApp activé</b>, et « Ne pas déranger » désactivé.</li>
        <li>Test : depuis un autre téléphone, envoyez « Bonjour A7 » à ce numéro WhatsApp. Il apparaît ci-dessous en quelques secondes.</li>
      </ol><p class="ag-muted">Limite : quand la fenêtre WhatsApp est au premier plan, surtout sur la discussion ouverte, WhatsApp n'affiche souvent pas de notification, donc l'écoute ne l'entend pas. Pour ces messages-là, <b>📷 Capture WhatsApp</b> rattrape tout.</p></details>
      ${heard.length ? `<table class="ag-table ag-heard"><thead><tr><th>Heure</th><th>De</th><th>Message</th><th>Code</th><th>Résultat</th></tr></thead><tbody>
        ${heard.map((item) => `<tr>
          <td>${esc(timeOf(item.at))}</td>
          <td><b>${esc(item.who || "?")}</b>${item.saved ? `<div class="ag-muted">contact enregistré</div>` : ""}</td>
          <td class="ag-msg" data-ar-keep>${esc(item.preview || "")}</td>
          <td>${esc(item.code || "")}</td>
          <td><span class="ag-kind ${(OUTCOME[item.outcome] || OUTCOME.known)[1]}">${esc((OUTCOME[item.outcome] || OUTCOME.known)[0])}</span>
            ${item.outcome === "saved" ? `<form class="ag-heard-add" data-ag-heard="${esc(item.id)}"><input data-ag-heard-phone inputmode="tel" maxlength="20" placeholder="Son numéro : 06…" aria-label="Numéro de ${esc(item.who)}" /><button type="submit" class="ag-btn">Ajouter</button></form>`
              : item.leadId ? `<button type="button" class="ag-btn is-ghost" data-ag="open-lead" data-id="${esc(item.leadId)}">Ouvrir la fiche</button>` : ""}</td></tr>`).join("")}
      </tbody></table>` : `<p class="ag-muted">Rien entendu depuis le démarrage de l'application.</p>`}
      <p class="ag-muted">Un nom sans numéro (elle écrit sous un nom WhatsApp, ou c'est un contact enregistré dans le téléphone) : elle devient un prospect sous ce nom. Demandez-lui son numéro dans WhatsApp, puis saisissez-le dans la colonne Téléphone de sa ligne. Si ce n'est pas un prospect (famille, collègue…), classez-la « Non qualifié ». Cette liste reste sur ce PC, n'est jamais envoyée au CRM et s'efface quand l'application redémarre.</p>
      <div class="ag-foot"><span class="ag-muted">Groupes et messages personnels apparaissent aussi ici : utilisez le numéro WhatsApp du travail.</span>
        <button type="button" class="ag-btn" data-ag="listen-toggle">${l.paused ? "Reprendre l'écoute" : "Mettre l'écoute en pause"}</button></div></div>`;
  }

  // ---------- Events ----------
  document.addEventListener("submit", async (event) => {
    const authForm = event.target.closest("[data-ag-auth]");
    if (authForm) {
      event.preventDefault();
      const mode = authForm.dataset.agAuth;
      const data = Object.fromEntries(new FormData(authForm));
      const keep = { username: data.username || "", name: data.name || "", claim: data.claim === "on" };
      if (mode !== "login" && data.password !== data.confirm) { renderAuth(mode, "Les deux mots de passe ne sont pas identiques.", keep); return; }
      const button = authForm.querySelector("[type='submit']");
      button.disabled = true;
      try {
        if (mode === "login") await call("/api/auth/login", { method: "POST", body: { username: data.username, password: data.password } });
        else if (mode === "register") {
          const result = await call("/api/auth/register", { method: "POST", body: { name: data.name, username: data.username, password: data.password, claim: data.claim === "on" } });
          sessionStorage.setItem("cmcg-agent-welcome", result.linked === "created" ? "created" : "linked");
        } else await call("/api/auth/admin-init", { method: "POST", body: { password: data.password } });
        window.location.reload();
      } catch (error) { renderAuth(mode, error.message, keep); }
      return;
    }
    const reset = event.target.closest("[data-ag-reset]");
    if (reset) {
      event.preventDefault();
      const button = reset.querySelector("[type='submit']");
      button.disabled = true;
      try {
        await call("/api/auth/reset", { method: "POST", body: { username: reset.dataset.agReset, password: reset.password.value } });
        toast(`Nouveau mot de passe enregistré pour ${reset.dataset.agReset}.`, "good");
        reset.reset();
        reset.closest("tr").hidden = true;
      } catch (error) { toast(error.message, "error"); }
      button.disabled = false;
      return;
    }
    const adminPass = event.target.closest("[data-ag-adminpass]");
    if (adminPass) {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(adminPass));
      if (data.next !== data.confirm) { toast("Les deux nouveaux mots de passe ne sont pas identiques.", "error"); return; }
      const button = adminPass.querySelector("[type='submit']");
      button.disabled = true;
      try {
        await call("/api/auth/admin-password", { method: "POST", body: { current: data.current, next: data.next } });
        toast("Mot de passe admin changé.", "good");
        adminPass.reset();
        adminPass.closest("details").open = false;
      } catch (error) { toast(error.message, "error"); }
      button.disabled = false;
      return;
    }
    const upload = event.target.closest("[data-ag-media]");
    if (upload) {
      event.preventDefault();
      const file = upload.file.files[0];
      if (!file) return;
      if (file.size > 100 * 1024 * 1024) { toast("File too large (100 MB max.)", "error"); return; }
      const button = upload.querySelector("button");
      button.disabled = true;
      button.textContent = "Copying…";
      try {
        const response = await fetch(`/api/agent/media?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "X-CMCG-Desk": "1", "Content-Type": "application/octet-stream" }, body: file });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `Erreur ${response.status}`);
        toast(`"${data.item.name}" copied to the media folder.`, "good");
        await refresh();
        openSettings();
      } catch (error) {
        toast(error.message, "error");
        button.disabled = false;
        button.textContent = "Copy to folder";
      }
      return;
    }
    const heardForm = event.target.closest("[data-ag-heard]");
    if (heardForm) {
      event.preventDefault();
      const phone = heardForm.querySelector("[data-ag-heard-phone]").value;
      const button = heardForm.querySelector("button");
      button.disabled = true;
      try {
        const result = await call(`/api/agent/heard/${encodeURIComponent(heardForm.dataset.agHeard)}/add`, { method: "POST", body: { phone } });
        toast(result.existing ? "Ce numéro était déjà dans votre liste : relance notée." : "Prospect ajouté.", "good");
        heardForm.querySelector("[data-ag-heard-phone]").value = "";
        await refresh();
        renderListen(true);
        window.deskReload?.();
      } catch (error) { toast(error.message, "error"); button.disabled = false; }
      return;
    }
    const form = event.target.closest("[data-ag-setup]");
    if (!form) return;
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    if (data.adminPassword !== undefined && data.adminPassword !== data.adminPassword2) { renderSetup("Les deux mots de passe admin ne sont pas identiques.", data); return; }
    delete data.adminPassword2;
    const button = form.querySelector("[type='submit']");
    button.disabled = true;
    button.textContent = "Connexion…";
    try {
      await call("/api/agent/setup", { method: "POST", body: data });
      localStorage.setItem("cmcg-agent-crm", data.crmUrl);
      A.status = null;
      await refresh();
      toast("Connecté. Bonne journée !", "good");
      askNotifications();
    } catch (error) { renderSetup(error.message, data); }
  });
  document.addEventListener("click", async (event) => {
    const target = event.target.closest("[data-ag]");
    if (!target) return;
    const act = target.dataset.ag;
    if (act === "menu") { toggleMenu(target); return; }
    if (act === "auth-mode") { renderAuth(target.dataset.mode); return; }
    if (act === "logout") {
      target.disabled = true;
      await call("/api/auth/logout", { method: "POST", body: {} }).catch(() => {});
      window.location.reload();
      return;
    }
    if (act === "accounts") { openAccounts(); return; }
    if (act === "acc-open") {
      target.disabled = true;
      try { await call("/api/auth/open", { method: "POST", body: { agentId: target.dataset.id } }); window.location.reload(); }
      catch (error) { toast(error.message, "error"); target.disabled = false; }
      return;
    }
    if (act === "acc-reset") {
      const row = [...document.querySelectorAll("[data-ag-reset-row]")].find((item) => item.dataset.agResetRow === target.dataset.user);
      if (row) { row.hidden = !row.hidden; if (!row.hidden) row.querySelector("input")?.focus(); }
      return;
    }
    if (act === "setup-cancel") { $("#agSetup").hidden = true; A.screen = ""; showPanel("desk"); renderBar(); return; }
    if (act === "capture") { openCapture(); askNotifications(); return; }
    if (act === "import-list") { openImport(); return; }
    if (act === "imp-kind" && A.capture?.mode === "import") { const key = target.dataset.kind; A.capture.kind = key; A.capture.label = IMP_KINDS[key].label; A.capture.error = ""; renderCapture(); return; }
    if (act === "imp-start" && A.capture?.mode === "import") { const c = A.capture; c.label = (document.querySelector("[data-ag-imp-label]")?.value || c.label).trim() || IMP_KINDS[c.kind].label; c.step = "read"; renderCapture(); grabWindow(); return; }
    if (act === "imp-back" && A.capture?.mode === "import") { if (!A.capture.items.length || window.confirm("Revenir au choix de la liste ? Les discussions lues seront oubliées.")) openImport(); return; }
    if (act === "imp-check") { target.disabled = true; await importCheck(false); return; }
    if (act === "imp-save") { target.disabled = true; await importCheck(true); return; }
    if (act === "imp-undo") {
      if (!window.confirm("Annuler cet import ? Les personnes ajoutées par cet import et pas encore travaillées seront retirées ; les marques sur vos prospects déjà connus aussi.")) return;
      try {
        const result = await call(`/api/capture/imports/${encodeURIComponent(target.dataset.id)}/undo`, { method: "POST", body: {} });
        toast(`Import annulé : ${result.removed} retiré(s)${result.kept ? `, ${result.kept} gardé(s) car déjà travaillé(s)` : ""}${result.untagged ? `, ${result.untagged} marque(s) retirée(s)` : ""}.`, "good");
        window.deskReload?.();
        openImport();
      } catch (error) { toast(error.message, "error"); }
      return;
    }
    if (act === "capture-close") { if (!A.capture?.items.some((item) => item.pick) || window.confirm(A.capture.mode === "import" ? "Fermer sans importer les discussions lues ?" : "Fermer sans ajouter les numéros trouvés ?")) { A.capture = null; renderCapture(); } return; }
    if (act === "capture-add") { target.disabled = true; await addCapture(); return; }
    if (act === "grab") { grabWindow(); return; }
    if (act === "reframe") { grabWindow({ full: true }); return; }
    if (act === "calib-cancel") { if (A.capture) { A.capture.calib = null; renderCapture(); } return; }
    if (act === "calib-save") {
      const k = A.capture?.calib;
      if (!k) return;
      try {
        await call("/api/capture/area", { method: "POST", body: { ...k.area, width: k.width, height: k.height } });
        if (A.status) A.status.captureArea = true;
        A.capture.calib = null;
        toast("Cadre enregistré. Lecture des discussions…", "good");
        grabWindow();
      } catch (error) { toast(error.message, "error"); }
      return;
    }
    if (act === "media-open") { call("/api/agent/media/open", { method: "POST", body: {} }).catch((error) => toast(error.message, "error")); return; }
    if (act === "video-pick" || act === "video-path" || act === "video-unlink") {
      let body = { path: "" };
      if (act === "video-pick") { body = { pick: true }; toast("A Windows file window opens on this PC: choose the video."); }
      if (act === "video-path") {
        const typed = window.prompt("Full path of the location video (in the Explorer: Shift + right-click the file > Copy as path):", A.status?.locationVideo?.path || "");
        if (!typed) return;
        body = { path: typed };
      }
      try {
        const done = await call("/api/agent/location-video", { method: "POST", body });
        if (!done.cancelled) toast(done.locationVideo ? `Location video linked: ${done.locationVideo.name}` : "Location video unlinked.", "good");
        await refresh(); openSettings();
      } catch (error) { toast(error.message, "error"); }
      return;
    }
    if (act === "media-folder") {
      const path = window.prompt("Full path of the media folder (e.g. G:\\My Drive\\CMCG Media):", A.status?.mediaDir || "");
      if (!path) return;
      try { await call("/api/agent/media/folder", { method: "POST", body: { path } }); toast("Media folder changed.", "good"); await refresh(); openSettings(); } catch (error) { toast(error.message, "error"); }
      return;
    }
    if (act === "listen-open") { openListen(); return; }
    if (act === "listen-close") { A.listenOpen = false; $("#agModal").innerHTML = ""; return; }
    if (act === "rank-open") { openRank(); return; }
    if (act === "rank-close") { A.rankOpen = false; $("#agModal").innerHTML = ""; return; }
    if (act === "open-lead") { A.listenOpen = false; $("#agModal").innerHTML = ""; window.location.hash = `#view=desk&lead=${target.dataset.id}`; return; }
    if (act === "modal-close") { $("#agModal").innerHTML = ""; return; }
    if (act === "settings") { openSettings(); return; }
    if (act === "lang") { setLang(otherLang()[0]); return; }
    if (act === "call-hang") { hangNow(); return; }
    if (act === "phone-reconnect") { phoneReconnect(); return; }
    if (act === "mode-phone" || act === "mode-pc") { setMode(act === "mode-phone"); return; }
    if (act === "usb-toggle" || act === "usb-check") { usbStep(act === "usb-toggle", target); return; }
    if (act === "usb-messages") {
      target.disabled = true;
      call("/api/agent/usb/messages", { method: "POST", body: { on: A.status.usbMessages === false } })
        .then((res) => { A.status.usbMessages = res.on; openSettings(); if (typeof window.deskReload === "function") window.deskReload(); })
        .catch((error) => { target.disabled = false; toast(error.message || "Error", "error"); });
      return;
    }
    if (act === "alert-toggle" || act === "alert-test") { alertStep(act === "alert-test", target); return; }
    if (act === "callback-toggle" || act === "callback-test") { callbackStep(act === "callback-test", target); return; }
    if (act === "message-toggle" || act === "message-test") { messageStep(act === "message-test", target); return; }
    if (act === "follow-toggle") { followStep(target); return; }
    if (act === "incoming-toggle" || act === "incoming-test") { incomingStep(act === "incoming-test", target); return; }
    if (act === "alert-sound-pick" || act === "alert-sound-path" || act === "alert-sound-builtin" || act === "alert-sound-none") {
      let body = act === "alert-sound-none" ? { none: true } : { builtin: true };
      if (act === "alert-sound-pick") { body = { pick: true }; toast("A Windows file window opens on this PC: choose the sound."); }
      if (act === "alert-sound-path") {
        const typed = window.prompt("Full path of the sound file (in the Explorer: Shift + right-click the file > Copy as path):", A.status?.alert?.sound?.path || "");
        if (!typed) return;
        body = { path: typed };
      }
      try {
        const done = await call("/api/agent/alert/sound", { method: "POST", body });
        if (!done.cancelled) toast(done.sound.kind === "file" ? `Sound linked: ${done.sound.name}` : done.sound.kind === "none" ? "No sound for the window." : "The app's own sound plays.", "good");
        await refresh(); openSettings();
      } catch (error) { toast(error.message, "error"); }
      return;
    }
    if (act === "update-check" || act === "update-install") { updateStep(act === "update-install", target); return; }
    if (act === "courses-open") { openCourses(); return; }
    if (act === "levels-open") { openList("levels"); return; }
    if (act === "statuses-open") { openStatuses(); return; }
    if (act === "status-add") { addStatus(); return; }
    if (act === "status-del" && A.statuses) { A.statuses.splice(Number(target.dataset.i), 1); renderStatuses(); return; }
    if (act === "statuses-save" && A.statuses) {
      if (document.querySelector("[data-ag-status-new]")?.value.trim()) addStatus();
      target.disabled = true;
      try {
        await call("/api/agent/statuses", { method: "POST", body: { statuses: A.statuses } });
        A.statuses = null;
        $("#agModal").innerHTML = "";
        await window.deskReload?.();
        toast("Statuses saved ✓", "good");
      } catch (error) { toast(error.message, "error"); target.disabled = false; }
      return;
    }
    if (act === "course-add") { addCourse(); return; }
    if (["course-up", "course-down", "course-del"].includes(act) && A.courses) {
      const i = Number(target.dataset.i);
      const list = A.courses.list;
      if (act === "course-del") list.splice(i, 1);
      else { const j = act === "course-up" ? i - 1 : i + 1; if (j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]]; }
      renderCourses();
      return;
    }
    if (act === "courses-reset" && A.courses) { A.courses.list = A.courses.defaults.slice(); renderCourses(); return; }
    if (act === "courses-save" && A.courses) {
      const pending = document.querySelector("[data-ag-course-new]")?.value.trim();
      if (pending) addCourse();
      target.disabled = true;
      try {
        const kind = A.courses.kind;
        // Levels put back to the default list follow the CRM list again.
        const asDefault = kind === "levels" && A.courses.list.length === A.courses.defaults.length && A.courses.list.every((item, i) => item === A.courses.defaults[i]);
        await call(LISTS[kind].api, { method: "POST", body: asDefault ? { reset: true } : { [kind]: A.courses.list } });
        A.courses = null;
        $("#agModal").innerHTML = "";
        await window.deskReload?.();
        toast(LISTS[kind].saved, "good");
      } catch (error) { toast(error.message, "error"); target.disabled = false; }
      return;
    }
    if (act === "report-preview") { openReportPreview(); return; }
    if (act === "notify") { A.notifyAsked = false; askNotifications(); toast("Allow notifications when the window asks."); return; }
    if (act === "backups-open") { try { await call("/api/agent/backups/open", { method: "POST" }); } catch (error) { toast(error.message, "error"); } return; }
    if (act === "backups-now") {
      try { await call("/api/agent/backups/now", { method: "POST" }); await refresh(); openSettings(); toast("Today's backup written ✓", "good"); } catch (error) { toast(`Not backed up: ${error.message}`, "error"); }
      return;
    }
    if (act === "restore-crm") {
      target.disabled = true;
      try { const r = await call("/api/agent/restore/crm", { method: "POST" }); toast(`From the CRM: ${restoredText(r)}`, "good"); setTimeout(() => window.location.reload(), 1500); }
      catch (error) { toast(`Not restored: ${error.message}`, "error"); target.disabled = false; }
      return;
    }
    if (act === "reconnect") { $("#agModal").innerHTML = ""; renderSetup(); return; }
    if (act === "sync") {
      target.disabled = true;
      target.textContent = "Envoi…";
      try {
        const { report, sync } = await call("/api/agent/sync", { method: "POST", body: {} });
        const error = sync?.lastError || report?.lastError;
        if (error) toast(`Pas envoyé : ${error}`, "error");
        else if (sync?.running) toast("Synchro déjà en cours : réessayez dans un instant.");
        else toast(`CRM synchronisé ✓${sync?.sent ? ` (${sync.sent} prospect(s) envoyé(s))` : ""}`, "good");
      }
      catch (error) { toast(error.message, "error"); }
      $("#agModal").innerHTML = "";
      refresh();
      return;
    }
    if (act === "listen-toggle") {
      const paused = !A.status?.listener?.paused;
      if (paused && !window.confirm("Mettre l'écoute WhatsApp en pause ? Les nouveaux messages ne seront plus ajoutés automatiquement.")) return;
      await call("/api/agent/listener", { method: "POST", body: { paused } }).catch((error) => toast(error.message, "error"));
      if (!A.listenOpen) $("#agModal").innerHTML = "";
      await refresh();
      renderListen(true);
    }
  });
  document.addEventListener("change", async (event) => {
    const pick = event.target.closest("[data-ag-pick]");
    if (pick && A.capture) { A.capture.items[Number(pick.dataset.agPick)].pick = pick.checked; if (A.capture.mode === "import") A.capture.preview = null; renderCapture(); }
    const days = event.target.closest("[data-ag-status-days]");
    if (days && A.statuses) { A.statuses[Number(days.dataset.agStatusDays)].days = Number(days.value); return; }
    const backup = event.target.closest("[data-ag-restore-file]");
    if (backup?.files?.[0]) {
      try {
        const data = JSON.parse(await backup.files[0].text());
        const r = await call("/api/agent/restore/file", { method: "POST", body: { data } });
        toast(`Backup imported: ${restoredText(r)}`, "good");
        setTimeout(() => window.location.reload(), 1500);
      } catch (error) { toast(`Not imported: ${error instanceof SyntaxError ? "this file is not a .json backup" : error.message}`, "error"); }
      backup.value = "";
    }
    const file = event.target.closest("[data-ag-contacts]");
    if (file?.files?.[0]) { await readContacts(file.files[0]); file.value = ""; }
  });
  document.addEventListener("input", (event) => {
    const course = event.target.closest("[data-ag-course]");
    if (course && A.courses) { A.courses.list[Number(course.dataset.agCourse)] = course.value; return; }
    const status = event.target.closest("[data-ag-status]");
    if (status && A.statuses) { A.statuses[Number(status.dataset.agStatus)].label = status.value; return; }
    const field = event.target.closest("[data-ag-phone]");
    if (!field || !A.capture) return;
    const item = A.capture.items[Number(field.dataset.agPhone)];
    item.typed = field.value;
    if (A.capture.mode === "import" && A.capture.preview) { A.capture.preview = null; const btn = document.querySelector('[data-ag="imp-save"]'); if (btn) { btn.outerHTML = `<button type="button" class="ag-btn is-primary" data-ag="imp-check">Vérifier</button>`; } document.querySelector(".ag-imp-preview")?.remove(); }
    const digits = field.value.replace(/\D/g, "");
    if (digits.length >= 9 && !item.pick) { item.pick = true; const box = document.querySelector(`[data-ag-pick="${field.dataset.agPhone}"]`); if (box) box.checked = true; }
  });
  // A choice in the menu, a click anywhere else, or Esc: the menu goes away.
  document.addEventListener("click", (event) => {
    if (document.body.classList.contains("ag-menu-open") && !event.target.closest("[data-ag='menu']")) toggleMenu(null, false);
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && document.body.classList.contains("ag-menu-open")) toggleMenu(null, false);
    if (event.key === "Enter" && event.target.closest?.("[data-ag-course-new]")) { event.preventDefault(); addCourse(); }
    if (event.key === "Enter" && event.target.closest?.("[data-ag-status-new]")) { event.preventDefault(); addStatus(); }
  });
  document.addEventListener("paste", (event) => {
    if (!A.capture) return;
    const files = [...(event.clipboardData?.items || [])].filter((item) => item.type.startsWith("image/")).map((item) => item.getAsFile()).filter(Boolean);
    if (!files.length) return;
    event.preventDefault();
    readFiles(files);
  });
  let drag = null;
  document.addEventListener("pointerdown", (event) => {
    const box = event.target.closest("[data-ag-calib]");
    if (!box || !A.capture?.calib) return;
    event.preventDefault();
    const k = A.capture.calib;
    const at = (e) => { const r = box.getBoundingClientRect(); return { x: Math.max(0, Math.min(k.width, ((e.clientX - r.left) / r.width) * k.width)), y: Math.max(0, Math.min(k.height, ((e.clientY - r.top) / r.height) * k.height)) }; };
    drag = { box, at, start: at(event) };
    try { box.setPointerCapture(event.pointerId); } catch { /* synthetic event */ }
  });
  document.addEventListener("pointermove", (event) => {
    if (!drag || !A.capture?.calib) return;
    const k = A.capture.calib;
    const now = drag.at(event);
    k.area = { left: Math.round(Math.min(drag.start.x, now.x)), right: Math.round(Math.max(drag.start.x, now.x)), top: Math.round(Math.min(drag.start.y, now.y)) };
    const rect = drag.box.querySelector("[data-ag-calib-rect]");
    if (rect) Object.assign(rect.style, { left: `${(k.area.left / k.width) * 100}%`, top: `${(k.area.top / k.height) * 100}%`, width: `${((k.area.right - k.area.left) / k.width) * 100}%` });
  });
  document.addEventListener("pointerup", () => { drag = null; });
  document.addEventListener("dragover", (event) => { if (A.capture) { event.preventDefault(); document.querySelector("[data-ag-drop]")?.classList.add("is-over"); } });
  document.addEventListener("drop", (event) => { if (A.capture) { event.preventDefault(); readFiles(event.dataTransfer?.files || []); } });

  refresh();
  setInterval(refresh, 5000);
  setInterval(reminders, 30000);
  setTimeout(reminders, 4000);
})();
