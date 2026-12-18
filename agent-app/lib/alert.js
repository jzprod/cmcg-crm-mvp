"use strict";
// « Nouveau prospect : appeler maintenant ».
//
// A WhatsApp prospect nobody has contacted yet has just arrived. As soon as the agent is
// free (no call on the phone, no voice message being recorded, no window open in the app),
// a window comes over every other program (alert.ps1) with the sound of a sale and one big
// button: a click, or Space whatever program has the keyboard, and the WhatsApp call starts.
// « Dans 5 min » asks again later; « Fermer » never again for this prospect; left
// unanswered, the window goes away by itself and comes back a few times.
// Calling now is made the choice worth making: a clock runs since the prospect wrote, her
// answers « Appeler maintenant » in a row make a series the other answers end, and the
// agents are ranked by the share of their new prospects they called at once.
// Nothing is ever called without that click or that key.
//
// « C'est l'heure de rappeler »: the same window for a callback she programmed (« À rappeler »
// with an hour, a duration or a day) when its time comes. She calls back now, or puts it off
// by 5 or 10 minutes or by a time of her own: the callback itself moves to that time, so the
// window comes back then. « Fermer » leaves the callback in her list.
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const LATER_MS = 5 * 60 * 1000;       // « Dans 5 min »
const FRESH_MS = 2 * 60 * 60 * 1000;  // after that, the prospect has not "just arrived" any more
const MAX_UNANSWERED = 3;             // windows left without an answer, for one prospect
const BUSY_RETRY_MS = 10 * 1000;      // she is on a call or in a window: look again
const GAP_MS = 1500;                  // between two windows
const AFTER_CALL_MS = 20 * 1000;      // after a call asked from the window: time for the phone and the app to say she is on it
const TIMEOUT_SEC = 45;               // a window nobody answers
const ARM_MS = 1200;                  // Space counts only after the window has been there that long
const IDLE_WAIT_SEC = 6;              // the window waits for a pause in what she types, at most this long
const BRAVO_SEC = 12;                 // after its answer the window says bravo and closes itself; stopped if still there after that
const CALLBACK_DELAYS = [5, 10];      // « Dans 5 min », « Dans 10 min »
const CALLBACK_CHIPS = [15, 30, 60];  // behind « Autre durée », next to the box where she types her own
const CALLBACK_MAX_MIN = 24 * 60;     // her own delay, at most
const CALLBACK_FRESH_MS = 2 * 60 * 60 * 1000; // a callback due longer ago than that stays in her list, without a window
const CUSTOM_SEC = 60;                // the window waits that long while she chooses her own delay

const CHEERS = [
  "Ce prospect vient d'écrire : c'est le meilleur moment pour l'appeler.",
  "Plus l'appel est rapide, plus il a de chances de répondre. À vous !",
  "Il a son téléphone en main maintenant : appelez-le avant qu'il passe à autre chose.",
  "Nouveau prospect, nouveau RDV possible. C'est parti !",
];
const clean = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const failure = (status, message) => Object.assign(new Error(message), { status });

// ---- Her series, and her day ------------------------------------------------------------
// The series: the answers « Appeler maintenant » in a row. « Dans 5 min » and « Fermer » end
// it; a window nobody answered (she was away from the PC) does not.
// The day (now, later, closed): one count per PROSPECT, by her first answer to its window.
// « now » is a prospect called at once; a call after « Dans 5 min » is not one. A prospect
// whose windows nobody answered is in « missed » only: neither for her nor against her.
// It counts her answers, never calls: whether a call started is in the prospect's history, not here.
const dayOf = (ms) => { const d = new Date(ms); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-"); };
const whole = (value) => { const n = Math.floor(Number(value)); return Number.isFinite(n) && n > 0 ? Math.min(n, 1000000) : 0; };
// What is kept for one agent, read safely: the day's counts start again each day, the series and the record stay.
function statsOf(raw, day) {
  const from = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const today = from.day === day;
  const streak = whole(from.streak);
  return { day, now: today ? whole(from.now) : 0, later: today ? whole(from.later) : 0, closed: today ? whole(from.closed) : 0, missed: today ? whole(from.missed) : 0, streak, best: Math.max(whole(from.best), streak) };
}
// first: her first answer for this prospect (the only one that counts in the day).
function countAnswer(raw, kind, day, first = true) {
  const stats = statsOf(raw, day);
  if (kind === "call") { stats.streak += 1; stats.best = Math.max(stats.best, stats.streak); if (first) stats.now += 1; }
  else if (kind === "later") { stats.streak = 0; if (first) stats.later += 1; }
  else if (kind === "close") { stats.streak = 0; if (first) stats.closed += 1; }
  else if (kind === "timeout") stats.missed += 1;
  return stats;
}
function cheerOf({ streak = 0, best = 0, turn = 0 } = {}) {
  if (!streak || turn % 3 === 2) return CHEERS[turn % CHEERS.length];
  return streak === best ? `Encore un appel et vous battez votre record de ${best} !` : `Série de ${streak} en cours : gardez-la, appelez maintenant !`;
}

// ---- The ranking between agents ---------------------------------------------------------
// By the SHARE of their new prospects called at once, not by their number: the agents do
// not receive the same number of prospects. Equal shares: the one who called more of them
// at once is ahead; equal there too, they share the place.
// rows: [{ agentId, name, now, later, closed, streak }], one per agent, of the same day.
const ahead = (a, b) => { const left = a.now * b.total; const right = b.now * a.total; return left > right || (left === right && a.now > b.now); };
function rankingOf(rows, meId = "") {
  const list = (Array.isArray(rows) ? rows : [])
    .map((row) => ({ agentId: String(row?.agentId || ""), name: clean(row?.name, 40) || "Agent", now: whole(row?.now), total: whole(row?.now) + whole(row?.later) + whole(row?.closed), streak: whole(row?.streak) }))
    .filter((row) => row.agentId && row.total > 0);
  list.forEach((row) => { row.pct = Math.round((100 * row.now) / row.total); row.rank = 1 + list.filter((other) => other !== row && ahead(other, row)).length; row.me = row.agentId === meId; });
  list.sort((a, b) => a.rank - b.rank || b.now - a.now || a.name.localeCompare(b.name, "fr"));
  const me = list.find((row) => row.me) || null;
  const others = list.filter((row) => !row.me);
  // How many more prospects called at once, in a row, to go up: one place (toNext), and to the first (toFirst).
  // null: out of reach today (the first is at 100 % and she is not).
  const mine = me ? { now: me.now, total: me.total } : { now: 0, total: 0 };
  const rankWith = (calls) => 1 + others.filter((other) => ahead(other, { now: mine.now + calls, total: mine.total + calls })).length;
  const current = me ? me.rank : others.length + 1;
  let toFirst = null;
  let toNext = null;
  if (others.length && current > 1) {
    for (let calls = 1; calls <= 200; calls += 1) {
      const rank = rankWith(calls);
      if (!toNext && rank < current) toNext = { calls, rank };
      if (rank === 1) { toFirst = calls; break; }
    }
  }
  return { rows: list, count: list.length, me, others: others.length, toFirst, toNext };
}
// The same day once she has called one more prospect at once.
function rankingAfter(rows, meId, meName = "") {
  const list = Array.isArray(rows) ? rows : [];
  const known = list.some((row) => row?.agentId === meId);
  const next = known ? list.map((row) => (row.agentId === meId ? { ...row, now: whole(row.now) + 1 } : row)) : [...list, { agentId: meId, name: meName, now: 1, later: 0, closed: 0, streak: 1 }];
  return rankingOf(next, meId);
}
const placeOf = (rank) => (rank === 1 ? "1re" : `${rank}e`);
const callsOf = (calls) => `${calls} appel${calls > 1 ? "s" : ""} immédiat${calls > 1 ? "s" : ""}`;
// What the screens say of it (French): chip (where she is), hint (what it takes to go up),
// win (once she has answered « Appeler maintenant »; after: rankingAfter()). null: nobody to
// be ranked with today.
function rankTexts(board, after = null) {
  if (!board || !board.others) return null;
  const me = board.me;
  const chip = me ? `Classement : ${placeOf(me.rank)} sur ${board.count}` : "Classement : à vous d'entrer";
  let hint;
  if (!me) hint = board.toFirst ? `${callsOf(board.toFirst)} et vous prenez la 1re place du classement` : "Appelez tout de suite pour entrer au classement du jour";
  else if (me.rank === 1) hint = "Vous êtes à la 1re place : gardez-la, appelez maintenant !";
  else if (board.toFirst) hint = `Encore ${callsOf(board.toFirst)} pour prendre la 1re place`;
  else if (board.toNext) hint = `Encore ${callsOf(board.toNext.calls)} pour passer à la ${placeOf(board.toNext.rank)} place`;
  else hint = "La 1re place est à 100 % aujourd'hui : chaque appel immédiat vous en rapproche";
  let win = "";
  if (after?.me && after.others) {
    const before = me ? me.rank : board.others + 1;
    if (after.me.rank === 1 && before > 1) win = "Vous prenez la 1re place !";
    else if (after.me.rank < before) win = `Vous passez à la ${placeOf(after.me.rank)} place !`;
    else if (after.me.rank === 1) win = "Vous gardez la 1re place";
    else win = `Classement : ${placeOf(after.me.rank)} sur ${after.count}`;
  }
  return { chip, hint, win };
}

// ---- The sounds -----------------------------------------------------------------------
// The app's own (sounds/, made by sounds/make-sounds.js), or one sound file of this PC
// linked in ⚙ by its full path, or none.
const SOUND_DIR = path.join(__dirname, "..", "sounds");
const SOUND_EXTS = ["wav", "mp3", "m4a", "wma", "aac"];
const SOUND_MAX_BYTES = 5 * 1024 * 1024;
const NO_SOUND = "none";
// The setting kept on this PC: "" the app's own sound, "none" silence, else the full path
// of the file (settings page, in English).
function linkSound(file) {
  const raw = String(file || "").trim().replace(/^"+|"+$/g, "").trim(); // « Copy as path » adds quotes
  if (!raw || raw === NO_SOUND) return raw;
  if (!path.isAbsolute(raw)) throw failure(400, "Give the full path of the sound file (e.g. C:\\Users\\…\\Downloads\\sale.mp3).");
  const full = path.resolve(raw);
  let stat = null;
  try { stat = fs.statSync(full); } catch { /* refused below */ }
  if (!stat || !stat.isFile()) throw failure(400, "This file does not exist on this PC.");
  if (!SOUND_EXTS.includes(path.extname(full).slice(1).toLowerCase())) throw failure(400, `Not a sound file: choose a ${SOUND_EXTS.join(", ")} file.`);
  if (stat.size > SOUND_MAX_BYTES) throw failure(413, "This sound file is larger than 5 MB: choose a short sound.");
  return full;
}
// What ⚙ shows (kind, name, path, missing) and what the window plays (play, bravo): her
// file while it is there, the app's own when it has been moved or deleted.
function soundInfo(setting) {
  const value = typeof setting === "string" ? setting : "";
  if (value === NO_SOUND) return { kind: "none", name: "", path: "", missing: false, play: "", bravo: "", remind: "", message: "" };
  const own = { play: path.join(SOUND_DIR, "nouveau-prospect.wav"), bravo: path.join(SOUND_DIR, "bravo.wav"), remind: path.join(SOUND_DIR, "rappel.wav"), message: path.join(SOUND_DIR, "message.wav") };
  if (!value) return { kind: "builtin", name: "", path: "", missing: false, ...own };
  let there = false;
  try { there = fs.statSync(value).isFile(); } catch { /* moved or deleted */ }
  return { kind: "file", name: path.basename(value), path: value, missing: !there, play: there ? value : own.play, bravo: own.bravo, remind: own.remind, message: own.message };
}

// The same two keys in every window that calls: Space is a WhatsApp call, Enter a normal one,
// whichever of the two is the big button. enter: "alt" or "call", what Enter does (Space does the other).
const KEYS_WA = { key: "Espace", altKey: "Entrée", enter: "alt" };
const KEYS_SIM = { key: "Entrée", altKey: "Espace", enter: "call" };

// What the window shows. info: { name, phone (as displayed), code, message, at, usb, open };
// stats: her series (statsOf); rank: rankTexts(); sound: soundInfo(); turn: which window of this session it is.
function viewOf(info, { nowMs = Date.now(), test = false, cheer = "", turn = 0, stats = null, rank = null, sound = null } = {}) {
  const seconds = Math.round((nowMs - Date.parse(info.at || "")) / 1000);
  const streak = whole(stats?.streak);
  const best = Math.max(whole(stats?.best), streak);
  const now = whole(stats?.now);
  const answered = now + whole(stats?.later) + whole(stats?.closed);
  const name = clean(info.name, 60);
  const quote = clean(info.message, 150);
  return {
    // The clock runs in the window from sinceSec: the time since the prospect wrote.
    badge: "NOUVEAU PROSPECT", ago: "Arrivé il y a", sinceSec: Number.isFinite(seconds) && seconds > 0 ? seconds : 0,
    name: name || clean(info.phone, 30),
    sub: [name ? clean(info.phone, 30) : "", "WhatsApp", info.code ? `code pub ${clean(info.code, 30)}` : ""].filter(Boolean).join(" · "),
    // With colleagues to be ranked with, the line under the chips says what it takes to go up.
    quote: quote ? `« ${quote} »` : "", cheer: cheer || rank?.hint || cheerOf({ streak, best, turn }),
    call: "Appeler maintenant", callSub: [info.usb ? "Appel WhatsApp par le téléphone" : "Appel WhatsApp", streak ? `série ×${streak + 1}` : ""].filter(Boolean).join(" · "), ...KEYS_WA,
    // A normal call by the SIM card (phone on the USB cable only): Enter, answer "call:alt".
    alt: info.alt ? ["Appel normal (carte SIM)", clean(info.altPhone, 30)].filter(Boolean).join(" · ") : "",
    later: "Dans 5 min", close: "Fermer", lose: streak ? "« Dans 5 min » ou « Fermer » remet la série à zéro" : "", note: test ? "ESSAI : aucun appel ne part" : "",
    streak, best, streakText: streak ? `Série ×${streak}` : "Série à lancer",
    todayText: answered ? `Aujourd'hui : ${Math.round((100 * now) / answered)} % (${now} sur ${answered})` : "",
    rankText: rank?.chip || "", bestText: !rank?.chip && best ? `Record : ${best}` : "",
    // The bravo screen, once she has answered « Appeler maintenant » ({n} is filled in by the window).
    winTitle: "C'est parti !", winSpeedSec: "{n} s après son message", winSpeedMin: "{n} min après son message", winStreak: "Série ×{n}", winRecord: best ? "Nouveau record !" : "", winRank: rank?.win || "",
    sound: sound?.play || "", winSound: sound?.bravo || "",
    armMs: ARM_MS, timeoutSec: TIMEOUT_SEC, idleWaitSec: test ? 0 : IDLE_WAIT_SEC,
    // Phone on the USB cable: the call is on the phone, the app comes in front to note its result.
    // WhatsApp on this PC: WhatsApp itself comes in front for the call.
    front: !test && info.usb === true, appTitle: "CMCG Agent", open: info.open || "",
  };
}

// ---- « C'est l'heure de rappeler » ------------------------------------------------------
const delayLabel = (minutes) => (minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`);
// The minutes of an answer "later:<minutes>" of that window (5 when it says nothing readable).
function delayOf(answer) {
  const minutes = Math.round(Number(String(answer || "").split(":")[1]));
  return Number.isFinite(minutes) && minutes >= 1 ? Math.min(CALLBACK_MAX_MIN, minutes) : CALLBACK_DELAYS[0];
}
// What that window shows. info: { name, phone (as displayed), code, formation, dueAt (ISO),
// time ("15:00", as she reads it), note (what she wrote with the callback), usb, open,
// channel: "whatsapp" | "sim" (how the big button calls), alt: the other way is offered too }.
function callbackViewOf(info, { nowMs = Date.now(), test = false, sound = null } = {}) {
  const seconds = Math.round((nowMs - Date.parse(info.dueAt || "")) / 1000);
  const late = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const name = clean(info.name, 60);
  const note = clean(info.note, 150);
  const time = clean(info.time, 10);
  const sim = info.channel === "sim";
  return {
    theme: "callback",
    // The clock runs in the window from sinceSec: the time since the hour she had programmed.
    badge: "C'EST L'HEURE DE RAPPELER", ago: time ? `Prévu à ${time} · depuis` : "Prévu depuis", sinceSec: late,
    name: name || clean(info.phone, 30),
    sub: [name ? clean(info.phone, 30) : "", clean(info.formation, 40), info.code ? `code pub ${clean(info.code, 30)}` : ""].filter(Boolean).join(" · "),
    quote: note ? `Votre note : « ${note} »` : "",
    cheer: late >= 5 * 60 ? `Ce rappel était prévu${time ? ` à ${time}` : ""} : votre appel est attendu.` : `Vous avez promis de rappeler${time ? ` à ${time}` : ""} : c'est le moment.`,
    call: "Rappeler maintenant", callSub: sim ? "Appel normal par le téléphone" : info.usb ? "Appel WhatsApp par le téléphone" : "Appel WhatsApp", ...(sim ? KEYS_SIM : KEYS_WA),
    // The other way to call (phone on the USB cable only): answer "call:alt".
    alt: info.alt ? (sim ? "Plutôt un appel WhatsApp" : "Plutôt un appel normal (carte SIM)") : "",
    // Later: one button per delay (answer "later:<minutes>"), and her own behind « Autre durée ».
    laters: CALLBACK_DELAYS.map((minutes) => ({ label: `Dans ${delayLabel(minutes)}`, minutes })),
    custom: { label: "Autre durée", title: "Me le rappeler dans", chips: CALLBACK_CHIPS.map((minutes) => ({ label: delayLabel(minutes), minutes })), unit: "min", ok: "OK", back: "Retour", max: CALLBACK_MAX_MIN, sec: CUSTOM_SEC },
    later: "", close: "Fermer", lose: "« Fermer » : le rappel reste dans votre liste « À rappeler »", note: test ? "ESSAI : aucun appel ne part, rien n'est reporté" : "",
    streak: 0, best: 0, streakText: "", todayText: "", rankText: "", bestText: "",
    // The bravo screen: under a minute and a half after the hour, the callback was on time.
    winTitle: "C'est parti !", winSpeedSec: "Rappel à l'heure", winSpeedMin: "{n} min après l'heure prévue", winStreak: "", winRecord: "", winRank: "",
    sound: sound?.remind || "", winSound: sound?.bravo || "",
    armMs: ARM_MS, timeoutSec: TIMEOUT_SEC, idleWaitSec: test ? 0 : IDLE_WAIT_SEC,
    front: !test && info.usb === true, appTitle: "CMCG Agent", open: info.open || "",
  };
}

// ---- « Appel entrant » ---------------------------------------------------------------------
// The phone on the USB cable rings. info: { kind: "sim" | "whatsapp", name, phone (as displayed),
// status (its label), formation, known (a prospect of her list), open }. The window answers
// "call:space" / "call:click" (« Répondre ») or "close" (« Refuser »); the app closes it itself
// ("gone") as soon as the phone stops ringing.
const RING_SEC = 120;
const RING_BACK_MS = 20 * 1000; // a window put aside by a call comes back that long after it
function incomingViewOf(info) {
  const name = clean(info.name, 60);
  const phone = clean(info.phone, 30);
  const whatsapp = info.kind === "whatsapp";
  return {
    theme: "incoming",
    badge: whatsapp ? "APPEL WHATSAPP ENTRANT" : "APPEL ENTRANT", ago: "Sonne depuis", sinceSec: 0,
    name: name || phone || "Numéro masqué",
    sub: [name ? phone : "", clean(info.status, 40), clean(info.formation, 40)].filter(Boolean).join(" · "),
    quote: "",
    cheer: info.known ? "Un de vos prospects vous appelle : sa fiche s'ouvre dès que vous décrochez." : "Appel d'un inconnu : décrochez, il est ajouté à vos prospects.",
    call: "Répondre", callSub: whatsapp ? "Le téléphone décroche l'appel WhatsApp" : "Le téléphone décroche", key: "Espace",
    alt: "", laters: [], later: "", close: "Refuser", lose: info.known ? "« Refuser » : l'appel est coupé, le prospect passe dans « À rappeler »" : "« Refuser » : l'appel est coupé", note: "",
    streak: 0, best: 0, streakText: "", todayText: "", rankText: "", bestText: "",
    winTitle: "Décroché !", winSpeedSec: "", winSpeedMin: "", winStreak: "", winRecord: "", winRank: "",
    sound: "", winSound: "",
    armMs: ARM_MS, timeoutSec: RING_SEC, idleWaitSec: 0,
    front: true, appTitle: "CMCG Agent", open: info.open || "",
  };
}

// Shows the window and gives its answer as soon as she gives it: "call:space", "call:click",
// "call:alt", "later" ("later:<minutes>" for a callback), "close", "timeout", or "error" when
// the window could not be shown at all. After
// « call » the window stays a moment to say bravo; the call does not wait for it.
// Tests: CMCG_AGENT_FAKE_ALERT=<file> writes what would be shown in <file> and answers
// what <file>.answer says ("close" without it).
function showWindow(view, { script = path.join(__dirname, "..", "alert.ps1"), env = process.env } = {}) {
  const fake = env.CMCG_AGENT_FAKE_ALERT;
  if (fake) {
    fs.appendFileSync(fake, `${JSON.stringify(view)}\n`);
    // A call that comes in: the pretend window stays until it is closed from here, unless
    // « <file>.incoming » says what she answers.
    if (view.theme === "incoming") {
      let said = "";
      try { said = fs.readFileSync(`${fake}.incoming`, "utf8").trim(); } catch { /* she answers nothing */ }
      let give;
      const waits = new Promise((resolve) => { give = resolve; });
      waits.stop = (why = "gone") => give(why);
      if (said) give(said);
      return waits;
    }
    let answer = "close";
    try { answer = fs.readFileSync(`${fake}.answer`, "utf8").trim() || "close"; } catch { /* no answer file */ }
    return Promise.resolve(answer);
  }
  if (process.platform !== "win32") return Promise.resolve("error");
  let close = () => {};
  const shown = new Promise((resolve) => {
    let out = "";
    let done = false;
    let guard = null;
    let late = null;
    let child;
    const stop = () => { try { child.kill(); } catch { /* gone */ } };
    close = (why = "gone") => { finish(why); stop(); };
    const finish = (answer) => { if (done) return; done = true; clearTimeout(guard); resolve(answer); };
    try {
      child = spawn("powershell.exe", ["-NoProfile", "-NoLogo", "-ExecutionPolicy", "Bypass", "-STA", "-WindowStyle", "Hidden", "-File", script], {
        env: { ...env, CMCG_ALERT: Buffer.from(JSON.stringify(view), "utf8").toString("base64") }, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
      });
    } catch { finish("error"); return; }
    // The window closes itself; this is for a window that would not.
    guard = setTimeout(() => { stop(); finish("timeout"); }, (view.timeoutSec + view.idleWaitSec + 25 + (view.custom ? 4 * CUSTOM_SEC : 0)) * 1000);
    child.stdout.on("data", (chunk) => {
      out += chunk;
      const end = out.indexOf("\n");
      if (end < 0 || done) return;
      finish(out.slice(0, end).trim() || "error");
      late = setTimeout(stop, (view.theme === "incoming" ? 1 : BRAVO_SEC) * 1000); // (a call taken: the window leaves at once)
      if (late.unref) late.unref();
    });
    child.on("error", () => finish("error"));
    child.on("exit", () => { clearTimeout(late); finish(out.trim().split(/\r?\n/)[0] || "error"); });
  });
  // stop(why): closes the window from here; its answer is then why ("gone" when nothing is said).
  shown.stop = (why) => close(why);
  return shown;
}

// leadOf(id) -> lead or null; fresh(lead) -> nobody has contacted it; describe(lead) -> info for
// viewOf; busy() -> "" or why she cannot be interrupted now; call(lead, how) starts the call;
// stats() -> her series; count(kind, first) notes her answer in it (first: her first answer
// for this prospect); rank(first) -> rankTexts() for her; sound() -> soundInfo().
// callbacks (optional), for the « c'est l'heure de rappeler » window: enabled(); find(taskId) ->
// { lead, task } while that callback is still due and nobody dealt with it, else null;
// describe(lead, task) -> info for callbackViewOf; call(lead, how, task) starts the call;
// snooze(lead, task, minutes) moves the callback; settle(taskId, how) notes that the window
// has been answered for that hour ("call", "close", "timeout", "error").
function create({ leadOf, fresh, describe, busy, call, enabled = () => true, stats = () => null, count = () => {}, rank = () => null, sound = () => null, callbacks = null, show = showWindow, log = () => {}, now = Date.now,
  later = (fn, ms) => { const timer = setTimeout(fn, ms); if (timer.unref) timer.unref(); return timer; }, cancel = clearTimeout } = {}) {
  const queue = []; // { leadId, notBefore, unanswered, answered }
  let showing = false;
  let timer = null;
  let waitingFor = "";
  let shown = 0;
  let quietUntil = 0;
  let open = null; // the window on the screen now (new prospect or callback)
  const present = (shownView) => {
    const mine = show(shownView);
    open = mine;
    const gone = () => { if (open === mine) open = null; };
    Promise.resolve(mine).then(gone, gone);
    return mine;
  };
  const plan = (ms) => { if (timer) cancel(timer); timer = later(() => { timer = null; pump().catch((error) => log(`alert: ${error.message}`)); }, ms); };
  const recent = (lead) => { const at = Date.parse(describe(lead).at || ""); return !Number.isFinite(at) || now() - at <= FRESH_MS; };
  const wanted = (lead) => Boolean(lead && fresh(lead) && recent(lead));
  const view = (info, test, first = true) => viewOf(info, { nowMs: now(), test, turn: Math.max(0, shown - 1), stats: stats(), rank: rank(first), sound: sound() });
  const dueOf = (taskId) => (callbacks && callbacks.enabled() ? callbacks.find(taskId) || null : null);
  const kept = (item) => (item.taskId ? Boolean(dueOf(item.taskId)) : enabled() && wanted(leadOf(item.leadId)));

  // A prospect that has just arrived. False when the window is switched off or it already waits.
  function offer(leadId) {
    if (!enabled() || !leadId || queue.some((item) => item.leadId === leadId) || !wanted(leadOf(leadId))) return false;
    queue.push({ leadId, notBefore: now(), unanswered: 0, answered: false });
    if (!showing) plan(0);
    return true;
  }
  // A callback whose time has come. False when its window is switched off, it already waits, or it is not due.
  function remind(taskId) {
    if (!taskId || queue.some((item) => item.taskId === taskId) || !dueOf(taskId)) return false;
    queue.push({ taskId, notBefore: now(), unanswered: 0 });
    if (!showing) plan(0);
    return true;
  }
  // The window of a callback, and what her answer does.
  async function askCallback(item) {
    const drop = () => { const at = queue.indexOf(item); if (at >= 0) queue.splice(at, 1); };
    const found = dueOf(item.taskId);
    if (!found) { drop(); return; }
    let answer = "error";
    try { answer = String(await present(callbackViewOf(callbacks.describe(found.lead, found.task), { nowMs: now(), sound: sound() })) || "error"); }
    catch (error) { log(`alert: the callback window failed (${error.message})`); }
    const kind = answer.split(":")[0];
    // The phone rang: the window left the screen for the call, and comes back after it.
    if (kind === "interrupted") { item.notBefore = now() + RING_BACK_MS; log("alert: callback window put aside, the phone rings"); return; }
    // Noted, moved or closed in the app while the window was there: nothing more to do with it.
    const still = dueOf(item.taskId);
    if (kind === "call") {
      drop();
      if (!still) { log("alert: callback asked, but it was dealt with meanwhile: nothing called"); return; }
      callbacks.settle(item.taskId, "call");
      log(`alert: callback asked (${answer.split(":")[1] || "button"})`);
      try { await callbacks.call(still.lead, answer, still.task); } catch (error) { log(`alert: the callback failed (${error.message})`); }
      quietUntil = now() + AFTER_CALL_MS;
    } else if (kind === "later") {
      drop();
      if (!still) return;
      const minutes = delayOf(answer);
      try { callbacks.snooze(still.lead, still.task, minutes); log(`alert: callback put off (${minutes} min)`); }
      catch (error) { callbacks.settle(item.taskId, "error"); log(`alert: the callback could not be put off (${error.message})`); }
    } else if (kind === "close") {
      drop();
      if (still) callbacks.settle(item.taskId, "close");
      log("alert: callback window closed");
    } else {
      item.unanswered += 1;
      if (kind !== "timeout" || item.unanswered >= MAX_UNANSWERED) { drop(); if (still) callbacks.settle(item.taskId, kind === "timeout" ? "timeout" : "error"); log(kind === "timeout" ? "alert: callback window not answered, given up for this hour" : `alert: no callback window (${answer})`); }
      else { item.notBefore = now() + LATER_MS; log("alert: callback window not answered, again in 5 min"); }
    }
  }
  async function pump() {
    if (showing) return;
    for (let i = queue.length - 1; i >= 0; i -= 1) if (!kept(queue[i])) queue.splice(i, 1);
    if (!queue.length) return;
    // She is on the call she has just asked for: the next window waits until the phone and the app can say so.
    if (now() < quietUntil) { plan(quietUntil - now()); return; }
    const item = queue.find((entry) => entry.notBefore <= now());
    if (!item) { plan(Math.max(1000, Math.min(...queue.map((entry) => entry.notBefore)) - now())); return; }
    showing = true;
    try {
      const why = await busy();
      if (why) {
        if (waitingFor !== why) { waitingFor = why; log(`alert: waits, the agent is busy (${why})`); }
        plan(BUSY_RETRY_MS);
        return;
      }
      waitingFor = "";
      if (item.taskId) { await askCallback(item); if (queue.length) plan(GAP_MS); return; }
      shown += 1;
      let answer = "error";
      try { answer = String(await present(view(describe(leadOf(item.leadId)), false, !item.answered)) || "error"); }
      catch (error) { log(`alert: the window failed (${error.message})`); }
      const kind = answer.split(":")[0];
      // The phone rang: the window left the screen for the call, and comes back after it (nothing counts).
      if (kind === "interrupted") { item.notBefore = now() + RING_BACK_MS; log("alert: window put aside, the phone rings"); plan(RING_BACK_MS); return; }
      const drop = () => { const at = queue.indexOf(item); if (at >= 0) queue.splice(at, 1); };
      if (["call", "later", "close", "timeout"].includes(kind)) {
        try { count(kind, kind !== "timeout" && !item.answered); } catch (error) { log(`alert: the series was not noted (${error.message})`); }
        if (kind !== "timeout") item.answered = true;
      }
      if (kind === "call") {
        drop();
        const lead = leadOf(item.leadId);
        // Contacted from the app while the window was there: one contact is enough.
        if (!lead || !fresh(lead)) log("alert: call asked, but the prospect was contacted meanwhile: nothing called");
        else { log(`alert: call asked (${answer.split(":")[1] || "button"})`); try { await call(lead, answer); } catch (error) { log(`alert: the call failed (${error.message})`); } quietUntil = now() + AFTER_CALL_MS; }
      } else if (kind === "later") {
        item.notBefore = now() + LATER_MS; item.unanswered = 0;
        log("alert: in 5 min");
      } else if (kind === "close") {
        drop();
        log("alert: closed");
      } else {
        item.unanswered += 1;
        if (kind !== "timeout" || item.unanswered >= MAX_UNANSWERED) { drop(); log(kind === "timeout" ? "alert: no answer, given up for this prospect" : `alert: no window (${answer})`); }
        else { item.notBefore = now() + LATER_MS; log("alert: no answer, again in 5 min"); }
      }
      if (queue.length) plan(GAP_MS);
    } finally { showing = false; }
  }
  // The window as it will look, for ⚙: nothing is called and nothing counts, whatever is answered.
  async function test(info, kind = "lead") {
    if (showing) return "busy";
    showing = true;
    try { return String(await present(kind === "incoming" ? { ...incomingViewOf(info), note: "ESSAI : aucun appel n'arrive, rien n'est décroché" } : kind === "callback" ? callbackViewOf(info, { nowMs: now(), test: true, sound: sound() }) : view(info, true)) || "error"); }
    catch { return "error"; }
    finally { showing = false; if (queue.length) plan(GAP_MS); }
  }
  // The phone rings: its window, over any other of the app (two windows would share the Space
  // key). Returns { answer: Promise<"call:…" | "close" | "gone" | "timeout" | "error">, close() }.
  function ring(info) {
    if (open && typeof open.stop === "function") open.stop("interrupted");
    let mine;
    try { mine = show(incomingViewOf(info)); } catch (error) { log(`alert: the incoming call window failed (${error.message})`); mine = Promise.resolve("error"); }
    return { answer: Promise.resolve(mine).then((answer) => String(answer || "error"), () => "error"), close: () => { if (mine && typeof mine.stop === "function") mine.stop("gone"); } };
  }
  return { offer, remind, ring, test, pump, has: (taskId) => queue.some((item) => item.taskId === taskId), status: () => ({ waiting: queue.length, showing }) };
}

module.exports = { create, viewOf, callbackViewOf, incomingViewOf, RING_BACK_MS, delayOf, CALLBACK_DELAYS, CALLBACK_CHIPS, CALLBACK_MAX_MIN, CALLBACK_FRESH_MS, showWindow, statsOf, countAnswer, cheerOf, dayOf, rankingOf, rankingAfter, rankTexts, linkSound, soundInfo, CHEERS, SOUND_EXTS, NO_SOUND, LATER_MS, FRESH_MS, MAX_UNANSWERED, BUSY_RETRY_MS, AFTER_CALL_MS, TIMEOUT_SEC };
