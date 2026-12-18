// Calls through the agent's Android phone, connected by USB cable (no Bluetooth):
// the PC only tells the phone what to dial; voice and microphone stay on the phone
// (its headset), for SIM calls and WhatsApp calls alike.
// Uses Google's adb (Android platform-tools), downloaded once from Google into the
// app's folder. The phone needs « USB debugging » and « Always allow from this computer ».
const fs = require("fs");
const path = require("path");
const { execFile, spawnSync } = require("child_process");

const TOOLS_URL = "https://dl.google.com/android/repository/platform-tools-latest-windows.zip";
const fake = () => process.env.CMCG_AGENT_FAKE_ADB || ""; // tests: commands are appended to this file
const exe = (home) => process.env.CMCG_AGENT_ADB || path.join(home, "platform-tools", "adb.exe");
// Tests only: the pretend phone "did" what was asked (to exercise what follows a real send).
const fakeDone = () => process.env.CMCG_AGENT_FAKE_ADB_DONE === "1";
const installed = (home) => Boolean(fake()) || Boolean(pretend) || fs.existsSync(exe(home));

// Tests only: a pretend phone, (args) => { ok, out }. Its waits are not waited.
let pretend = null;
const pretendPhone = (answer) => { pretend = typeof answer === "function" ? answer : null; };
function run(home, args, ms = 15000) {
  if (pretend) return Promise.resolve({ ok: true, out: "", ...pretend(args) });
  if (fake()) { fs.appendFileSync(fake(), `${args.join(" ")}\n`); return Promise.resolve({ ok: true, out: args[0] === "devices" ? "List of devices attached\nFAKE123\tdevice\n" : "Starting: Intent" }); }
  return new Promise((resolve) => {
    execFile(exe(home), args, { timeout: ms, windowsHide: true }, (error, stdout, stderr) => resolve({ ok: !error, out: `${stdout || ""}${stderr || ""}` }));
  });
}
async function setup(home) {
  if (installed(home)) return { ok: true };
  let bytes;
  try {
    const response = await fetch(TOOLS_URL, { signal: AbortSignal.timeout(180000) });
    if (!response.ok) return { ok: false, error: `Google's download site answered ${response.status}. Try again later.` };
    bytes = Buffer.from(await response.arrayBuffer());
  } catch { return { ok: false, error: "The download failed. Check the Internet connection and try again." }; }
  const zip = path.join(home, "platform-tools.zip");
  fs.writeFileSync(zip, bytes);
  const unzip = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "Expand-Archive -LiteralPath $env:CMCG_ZIP -DestinationPath $env:CMCG_OUT -Force"], { env: { ...process.env, CMCG_ZIP: zip, CMCG_OUT: home }, windowsHide: true, timeout: 120000 });
  fs.rmSync(zip, { force: true });
  return unzip.status === 0 && installed(home) ? { ok: true } : { ok: false, error: "The phone tool could not be unpacked." };
}
// phone: "ready" | "unauthorized" (answer the question on the phone) | "none" | "several"
async function status(home) {
  if (!installed(home)) return { installed: false, phone: "none" };
  const result = await run(home, ["devices"]);
  const rows = result.out.split(/\r?\n/).map((line) => line.trim().split(/\s+/)).filter((parts) => parts.length === 2 && parts[0] !== "List");
  const ready = rows.filter((parts) => parts[1] === "device");
  if (ready.length > 1) return { installed: true, phone: "several" };
  if (ready.length === 1) return { installed: true, phone: "ready" };
  return { installed: true, phone: rows.some((parts) => parts[1] === "unauthorized") ? "unauthorized" : "none" };
}
// The watcher's look (every few seconds): the same answer, without a line in the pretend phone's log.
// A file "<pretend log>.unplugged" plays a phone that was unplugged.
async function phone(home) {
  if (pretend || fake()) return { installed: true, phone: fake() && fs.existsSync(`${fake()}.unplugged`) ? "none" : "ready" };
  return status(home);
}
// « Reconnecter » : the phone tool is restarted (it sometimes keeps a dead link after the cable was pulled), then a look.
async function reconnect(home) {
  if (pretend || fake()) return phone(home);
  if (!installed(home)) return { installed: false, phone: "none" };
  await run(home, ["kill-server"], 10000);
  await run(home, ["start-server"], 20000);
  let found = await status(home);
  // The phone takes a moment to come back after the restart.
  for (let tries = 0; tries < 4 && found.phone === "none"; tries += 1) { await new Promise((resolve) => setTimeout(resolve, 1000)); found = await status(home); }
  return found;
}
// Moroccan numbers as the phone dials them: 0612345678 -> +212612345678.
function international(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (/^0[5-7]\d{8}$/.test(digits)) return `212${digits.slice(1)}`;
  return digits.replace(/^00/, "");
}
const WHY = {
  none: "Téléphone non détecté : branchez le câble USB et déverrouillez le téléphone.",
  unauthorized: "Sur le téléphone, acceptez « Autoriser le débogage USB » (cochez « Toujours autoriser »).",
  several: "Plusieurs téléphones sont branchés : n'en laissez qu'un.",
};
let stayAwakeAsked = false;
// The phone answers, is awake and shows no lock screen: { ok } or { ok: false, message }.
async function ready(home) {
  const state = await status(home);
  if (!state.installed) return { ok: false, message: "L'outil du téléphone n'est pas installé : ⚙ > Calls through the phone." };
  if (state.phone !== "ready") return { ok: false, message: WHY[state.phone] };
  // One look tells whether it sleeps or shows its lock screen: an awake, unlocked phone is not touched.
  const look = async () => (await run(home, ["shell", "dumpsys power | grep mWakefulness=; dumpsys window | grep -E 'mCurrentFocus=|isStatusBarKeyguard=|mDreamingLockscreen=|mShowingLockscreen='"])).out;
  const locked = (seen) => /isStatusBarKeyguard=true|mDreamingLockscreen=true|mShowingLockscreen=true|mCurrentFocus=Window\{[^}]*StatusBar\}/.test(seen);
  if (!stayAwakeAsked) {
    // Once: the screen stays on while the phone is on the cable (Developer options > Stay awake).
    // Some phones refuse this from a PC; they are not asked again.
    stayAwakeAsked = true;
    await run(home, ["shell", "settings", "put", "global", "stay_on_while_plugged_in", "3"]);
  }
  if (!fake()) { const seen = await look(); if (/mWakefulness=Awake/.test(seen) && !locked(seen)) return { ok: true }; }
  // A sleeping phone: wake it and lift a lock screen that has no code. With a code,
  // only the agent can unlock it.
  await run(home, ["shell", "input", "keyevent", "KEYCODE_WAKEUP"]);
  await run(home, ["shell", "wm", "dismiss-keyguard"]);
  let stuck = !fake() && locked(await look());
  for (let wait = 0; stuck && wait < 3; wait += 1) { await new Promise((resolve) => setTimeout(resolve, 700)); stuck = locked(await look()); } // the lock screen takes a moment to leave
  return stuck ? { ok: false, message: "Le téléphone est verrouillé : déverrouillez-le, puis recliquez." } : { ok: true };
}
async function act(home, phone, args) {
  const number = international(phone);
  if (number.length < 8 || number.length > 15) return { ok: false, message: "Numéro invalide." };
  const up = await ready(home);
  if (!up.ok) return up;
  const result = await run(home, args(number));
  return result.ok && !/error|exception/i.test(result.out) ? { ok: true } : { ok: false, message: "Le téléphone a refusé la commande. Déverrouillez-le et réessayez." };
}
// A call already running on the phone: "sim", WhatsApp's package, or "". A second call is
// never launched over it (the phone would put the first one on hold).
async function callRunning(home) {
  if (fake()) return "";
  const out = (await run(home, ["shell", "dumpsys telephony.registry | grep mCallState=; dumpsys activity services com.whatsapp; dumpsys activity services com.whatsapp.w4b"])).out;
  return /mCallState=[12]/.test(out) ? "sim" : callService(out);
}
const BUSY = "Un appel est déjà en cours sur le téléphone : raccrochez-le d'abord.";
async function dial(home, phone) {
  if (await callRunning(home)) return { ok: false, message: BUSY };
  return act(home, phone, (number) => ["shell", "am", "start", "-a", "android.intent.action.CALL", "-d", `tel:+${number}`]);
}
// The discussion alone, on the phone's screen: nothing is touched, typed or sent.
async function openChat(home, phone) {
  return act(home, phone, (number) => ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `https://wa.me/${number}`]);
}
// WhatsApp: the chat opens on the phone, then the app reads what is on the phone's
// screen (uiautomator) and touches WhatsApp's voice-call button, like a finger would.
// Any doubt (button not found), nothing is touched and the agent taps it herself.
// What sits in the conversation itself (old calls, positions, messages): never a button.
const CHAT = /bubble|conversation_row|message|call_log|thumb/i;
const VOICE = /voice call|appel vocal|appel audio|llamada de voz|مكالمة صوتية|اتصال صوتي/i;
const CALL = /^(call|appel|appeler|llamar|اتصال|مكالمة)$/i;
function nodesOf(xml) {
  return [...String(xml).matchAll(/<node\b[^>]*>/g)].map((match) => {
    const attr = (name) => (match[0].match(new RegExp(` ${name}="([^"]*)"`)) || [])[1] || "";
    const box = attr("bounds").match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    return { text: attr("text"), desc: attr("content-desc"), id: attr("resource-id"), pkg: attr("package"), x: box ? Math.round((Number(box[1]) + Number(box[3])) / 2) : -1, y: box ? Math.round((Number(box[2]) + Number(box[4])) / 2) : -1, top: box ? Number(box[2]) : -1, bottom: box ? Number(box[4]) : -1 };
  }).filter((node) => node.x >= 0);
}
// What to touch next on a WhatsApp screen: { node, final } or null.
function callTarget(xml) {
  // Old calls in the conversation are also labelled « Voice call »: those bubbles are not buttons.
  // Nor is the strip of a call already running, with its red button.
  const nodes = nodesOf(xml).filter((node) => (/whatsapp/i.test(node.pkg) || node.id.startsWith("android:id/")) && !CHAT.test(node.id)
    && !/end_call|incall/i.test(node.id) && !BACK_TO_CALL.test(node.desc) && !BACK_TO_CALL.test(node.text));
  const confirm = nodes.find((node) => node.id === "android:id/button1" && CALL.test(node.text.trim()));
  if (confirm) return { node: confirm, final: true };
  const voice = nodes.find((node) => VOICE.test(node.desc) || VOICE.test(node.text) || /voice_call|audio_call/i.test(node.id));
  if (voice) return { node: voice, final: true };
  const menu = nodes.find((node) => CALL.test(node.desc.trim()) || /(^|[/_])call(_btn|_button)?$/i.test(node.id));
  return menu ? { node: menu, final: false } : null;
}
const sleep = (ms) => (pretend ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms)));
// Where the two buttons were at the last call that rang: the next call touches them
// straight away (reading the screen takes seconds), then checks that it rings.
let known = null;
async function openWhatsApp(home, phone) {
  if (await callRunning(home)) return { ok: false, called: false, message: BUSY };
  const opened = await act(home, phone, (number) => ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `https://wa.me/${number}`]);
  if (!opened.ok || fake()) return { ...opened, called: false };
  const screen = async () => (await run(home, ["exec-out", "uiautomator", "dump", "/dev/tty"], 12000)).out;
  const tap = (node) => run(home, ["shell", "input", "tap", String(node.x), String(node.y)]);
  const ringing = (xml) => /end_call_button/.test(xml);
  if (known) {
    const spots = known;
    known = null; // kept only if this call rings too
    let chat = false;
    await sleep(1200); // WhatsApp passes through another screen before the chat is really there
    for (let look = 0; look < 8 && !chat; look += 1) { await sleep(300); chat = /mCurrentFocus=[^\n]*whatsapp[^\n]*Conversation\}/i.test((await run(home, ["shell", "dumpsys", "window"])).out); }
    if (chat) {
      await sleep(500);
      await tap(spots.call);
      if (spots.voice) { await sleep(800); await tap(spots.voice); }
      for (let look = 0; look < 3; look += 1) {
        await sleep(500);
        if (ringing(await screen())) { known = spots; return { ok: true, called: true }; }
      }
    }
  }
  const spots = { call: null, voice: null };
  for (let round = 0; round < 7; round += 1) {
    await sleep(round ? 600 : 1200);
    let xml = await screen();
    if (ringing(xml)) return { ok: true, called: true };
    let target = callTarget(xml);
    if (!target) continue; // the chat is still opening
    await tap(target.node);
    spots.call = target.node;
    spots.voice = null;
    if (!target.final) { // the « Call » button opened its small menu: Voice call
      await sleep(700);
      xml = await screen();
      target = callTarget(xml);
      if (!target || !target.final) continue;
      await tap(target.node);
      spots.voice = target.node;
    }
    // Believe it only when WhatsApp's call screen is there. Some versions first ask
    // « Start voice call? »: answer it, once.
    let answered = false;
    for (let look = 0; look < 5; look += 1) {
      await sleep(700);
      xml = await screen();
      if (ringing(xml)) { known = spots; return { ok: true, called: true }; }
      const again = callTarget(xml);
      if (!answered && again && again.node.id === "android:id/button1") { await tap(again.node); answered = true; }
    }
    return { ok: true, called: false };
  }
  return { ok: true, called: false };
}
// The phone's own position, sent like a finger would: the paperclip, « Location »,
// then « Send your current location ». What to touch next: { node, step } or null.
const ATTACH = /^(attach|joindre|pièce jointe|adjuntar|إرفاق)$/i;
const PLACE = /^(location|localisation|position|ubicación|الموقع)$/i;
const HERE = /send your current location|envoyer (votre|ma) (localisation|position) actuelle|enviar (tu|mi) ubicación actual|إرسال موقعك الحالي/i;
const keyOf = (node) => `${node.id}|${node.text}|${node.desc}`;
function locationTarget(xml, seen = null) {
  const nodes = nodesOf(xml).filter((node) => /whatsapp/i.test(node.pkg));
  const here = nodes.find((node) => /send_current_location/i.test(node.id) || HERE.test(node.text) || HERE.test(node.desc));
  if (here) return { node: here, step: "send" };
  // A position already sent in the conversation carries the same word « Location »:
  // by its name, only an entry that appeared with the list of attachments counts.
  const place = nodes.find((node) => /pickfiletype_location|attach_location/i.test(node.id))
    || nodes.find((node) => seen && !CHAT.test(node.id) && !seen.has(keyOf(node)) && (PLACE.test(node.text.trim()) || PLACE.test(node.desc.trim())));
  if (place) return { node: place, step: "place" };
  const clip = nodes.find((node) => /input_attach_button/.test(node.id) || (!CHAT.test(node.id) && ATTACH.test(node.desc.trim())));
  return clip ? { node: clip, step: "attach" } : null;
}
// Android asks something (may WhatsApp use the position, the microphone; switch the GPS on): the agent's answer, not the app's.
const asks = (nodes) => nodes.some((node) => /permissioncontroller|packageinstaller|com\.google\.android\.gms/.test(node.pkg));
const QUESTION = "Le téléphone pose une question (autorisation ou GPS) : répondez sur le téléphone, puis recommencez.";
// A button touched where it was last time (reading the screen takes seconds) needs the
// same screen: WhatsApp's conversation in front, and no keyboard pushing its bar up.
async function chatInFront(home) {
  let chat = false;
  await sleep(1200); // WhatsApp passes through another screen before the chat is really there
  for (let look = 0; look < 8 && !chat; look += 1) { await sleep(300); chat = /mCurrentFocus=[^\n]*whatsapp[^\n]*Conversation\}/i.test((await run(home, ["shell", "dumpsys", "window"])).out); }
  return chat && !/mInputShown=true/.test((await run(home, ["shell", "dumpsys", "input_method"])).out);
}
const BY_HAND = "Sur le téléphone : trombone, « Localisation », puis « Envoyer votre localisation actuelle ».";
async function sendLocation(home, phone) {
  // A voice message being recorded holds WhatsApp's bar: the paperclip is not there.
  if (!fake() && recordingIn((await run(home, ["shell", "dumpsys", "audio"])).out)) return { ok: true, sent: false, message: VOICE_FIRST };
  const opened = await act(home, phone, (number) => ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `https://wa.me/${number}`]);
  if (!opened.ok || fake()) return { ...opened, sent: opened.ok && fakeDone() };
  const screen = async () => (await run(home, ["exec-out", "uiautomator", "dump", "/dev/tty"], 12000)).out;
  const tap = (node) => run(home, ["shell", "input", "tap", String(node.x), String(node.y)]);
  const focus = async () => ((await run(home, ["shell", "dumpsys", "window"])).out.match(/mCurrentFocus=[^\n]*/) || [""])[0];
  const inChat = (window) => /whatsapp[^\n]*Conversation\}/i.test(window);
  // The screen is read at each step: a button touched from memory could be another one
  // (a voice message in pause puts « Resume » where the paperclip was).
  let seen = null;
  let opening = false; // the paperclip was just touched: its list gets one more look before another touch (a second touch closes it)
  let waited = 0;
  for (let round = 0; round < 10; round += 1) {
    await sleep(round ? 600 : 1500);
    const xml = await screen();
    const nodes = nodesOf(xml);
    if (asks(nodes)) return { ok: true, sent: false, message: QUESTION };
    if (voiceControls(xml).state === "paused") return { ok: true, sent: false, message: VOICE_FIRST };
    const target = locationTarget(xml, seen);
    if (!target) continue; // the chat or the map is still opening
    if (target.step === "attach" && opening) { opening = false; continue; }
    if (target.step !== "send") {
      seen = new Set(nodes.map(keyOf));
      opening = target.step === "attach";
      await tap(target.node);
      continue;
    }
    // The map is there. The phone needs a moment to find where it is (« Accurate to … »).
    const found = nodes.some((node) => /accurate|précis|exact|\d\s?(m|meters|mètres|metros)\b/i.test(node.text));
    if (!found && waited < 3) { waited += 1; continue; }
    const before = await focus();
    await tap(target.node);
    // Believed only when WhatsApp closed its map and came back to the conversation.
    for (let look = 0; look < 10; look += 1) {
      await sleep(500);
      let closed;
      if (inChat(before)) { const now = locationTarget(await screen()); closed = !now || now.step !== "send"; } else closed = inChat(await focus());
      if (closed) return { ok: true, sent: true };
    }
    return { ok: true, sent: false, message: "Le téléphone n'a pas encore trouvé sa position (GPS). Réessayez dans un instant." };
  }
  return { ok: true, sent: false, message: `La localisation n'est pas partie toute seule. ${BY_HAND}` };
}
// Ends the call in progress: the phone's own key for a SIM call, WhatsApp's red button
// for a WhatsApp call. With no call, nothing is pressed (that key would lock the phone).
const BACK_TO_CALL = /return to call|retour à l'appel|revenir à l'appel|appel en cours|ongoing (voice |video )?call|whatsapp (voice|video) call|appel (vocal|vidéo) whatsapp|volver a la llamada|العودة إلى المكالمة/i;
const END = /^(leave call|end call|hang up|quitter l'appel|terminer l'appel|raccrocher|finalizar llamada|salir de la llamada|colgar|إنهاء المكالمة|مغادرة المكالمة)$/i;
const ours = (node) => /whatsapp/i.test(node.pkg) && !CHAT.test(node.id);
// The red button: on WhatsApp's call screen, or on the strip it shows above its other screens during a call.
function endCallTarget(xml) {
  return nodesOf(xml).find((node) => ours(node) && (/end_call_(button|btn)/.test(node.id) || END.test(node.desc.trim()))) || null;
}
// That strip itself: touching it brings the call screen back.
function callStrip(xml) {
  return nodesOf(xml).find((node) => ours(node)
    && (/incall_ban|call_notification|ongoing_call|return_to_call|voip_banner/i.test(node.id) || BACK_TO_CALL.test(node.text) || BACK_TO_CALL.test(node.desc))) || null;
}
// WhatsApp keeps a service running for as long as one of its calls lasts: its package, or "".
function callService(list) {
  const match = String(list).match(/^\s*\* ServiceRecord\{[^}]*?(com\.whatsapp[\w.]*)\/[\w.]*(?:Voice|Voip)\w*Service\}/mi);
  return match ? match[1] : "";
}
async function hangUp(home) {
  const screen = async () => (await run(home, ["exec-out", "uiautomator", "dump", "/dev/tty"], 12000)).out;
  const tap = (node) => run(home, ["shell", "input", "tap", String(node.x), String(node.y)]);
  const state = await status(home);
  if (!state.installed || state.phone !== "ready") return { ok: false, message: WHY[state.phone] || WHY.none };
  // A normal (SIM) call: the phone's own key, whatever its screen shows.
  const running = await callRunning(home);
  if (fake() || running === "sim") { await run(home, ["shell", "input", "keyevent", "KEYCODE_ENDCALL"]); return { ok: true, call: "sim" }; }
  // A WhatsApp call: its red button. Its call screen stays above a sleeping, locked
  // screen: wake it, look, and only then lift the lock screen to look behind it.
  const app = running;
  await run(home, ["shell", "input", "keyevent", "KEYCODE_WAKEUP"]);
  await sleep(400);
  let xml = await screen();
  let end = endCallTarget(xml);
  if (!end && !callStrip(xml)) { await run(home, ["shell", "wm", "dismiss-keyguard"]); await sleep(700); xml = await screen(); end = endCallTarget(xml); }
  if (!end && !callStrip(xml) && app) {
    // The call goes on behind another screen: WhatsApp comes back to the front, as when
    // its icon is touched, with its strip.
    await run(home, ["shell", "monkey", "-p", app, "-c", "android.intent.category.LAUNCHER", "1"]);
    await sleep(1500);
    xml = await screen();
    end = endCallTarget(xml);
  }
  if (!end) {
    // A strip without a red button: it brings the call screen back.
    const strip = callStrip(xml);
    if (strip) { await tap(strip); await sleep(900); xml = await screen(); end = endCallTarget(xml); }
  }
  if (!end) return { ok: false, message: app ? "L'appel WhatsApp n'a pas pu être raccroché d'ici : raccrochez sur le téléphone." : "Aucun appel en cours sur le téléphone." };
  await tap(end);
  // Said only once the call is really over, when the phone can tell.
  for (let wait = 0; app && wait < 4; wait += 1) { await sleep(500); if (!(await callRunning(home))) return { ok: true, call: "whatsapp" }; }
  return app ? { ok: false, message: "L'appel n'a pas été raccroché : raccrochez sur le téléphone." } : { ok: true, call: "whatsapp" };
}
// A voice message recorded by the phone and driven from the laptop.
// While it records, WhatsApp's screen moves all the time and cannot be read: the phone's
// own journal of what records tells that it runs, and the three buttons are touched where
// they are known to be (send where the microphone was, pause in the middle, delete
// opposite). Paused, the screen is still and is read again.
const MIC = /^(voice message|message vocal|mensaje de voz|رسالة صوتية)(,|$)/i;
const PAUSE = /^(pause|mettre en pause|pausar|pausa|إيقاف مؤقت)/i;
const RESUME = /^(resume|reprendre|reanudar|continuar|استئناف)/i;
const SEND = /^(send|envoyer|enviar|إرسال)$/i;
const DROP = /^(discard|delete|cancel|supprimer|annuler|eliminar|descartar|cancelar|حذف|إلغاء|تجاهل)/i;
function voiceControls(xml) {
  // A voice message of the conversation (its « Play », its « Voice message, 0 seconds ») is not the recording.
  const nodes = nodesOf(xml).filter((node) => /whatsapp/i.test(node.pkg) && !CHAT.test(node.id) && !/control_btn|audio|seekbar/.test(node.id));
  const by = (id, label) => (id ? nodes.find((node) => id.test(node.id)) : null) || (label ? nodes.find((node) => label.test(node.desc.trim()) || label.test(node.text.trim())) : null) || null;
  // One button pauses and resumes: its label says which.
  const toggle = by(/voice_note_draft_stop_btn|voice_note_pause|voice_note_resume/, null);
  const paused = toggle ? !(PAUSE.test(toggle.text.trim()) || PAUSE.test(toggle.desc.trim())) : false;
  const found = {
    mic: by(/voice_note_btn$/, MIC),
    pause: toggle && !paused ? toggle : toggle ? null : by(null, PAUSE),
    resume: toggle && paused ? toggle : toggle ? null : by(null, RESUME),
    send: by(/draft_send|voice_note_send/, null),
    drop: by(/voice_note_cancel_btn|voice_note_delete/, null),
  };
  if (!found.send && (found.pause || found.resume)) found.send = by(null, SEND);
  if (!found.drop && (found.pause || found.resume)) found.drop = by(null, DROP);
  found.state = found.pause ? "recording" : found.resume ? "paused" : found.send && found.drop && !found.mic ? "recording" : "none";
  return found;
}
// The phone's journal (dumpsys audio): « rec start … pack:com.whatsapp » until « rec stop ».
// A WhatsApp call uses the microphone too (src:VOICE_COMMUNICATION): that is no voice message.
function recordingIn(journal) {
  const lines = String(journal || "").split(/\r?\n/).filter((line) => /\brec (start|stop)\b.*pack:\S*whatsapp/i.test(line) && !/src:VOICE_COMMUNICATION/i.test(line));
  return lines.length > 0 && /\brec start\b/.test(lines[lines.length - 1]);
}
const NO_VOICE = "Aucun enregistrement en cours sur le téléphone.";
const VOICE_FIRST = "Un message vocal est en cours dans WhatsApp : envoyez-le ou supprimez-le d'abord.";
const ON_PHONE = "Touchez ce bouton sur le téléphone.";
let micSpot = null; // where the microphone was the last time a recording started
let voiceSpot = null; // where the microphone was, and the width of the screen, for the recording in progress
// action: start | pause | resume | send | cancel. Answers { ok, state: recording | paused | sent | none, message }.
async function voice(home, phone, action) {
  const screen = async () => (await run(home, ["exec-out", "uiautomator", "dump", "/dev/tty"], 12000)).out;
  const at = (x, y) => run(home, ["shell", "input", "tap", String(Math.round(x)), String(Math.round(y))]);
  const recording = async () => recordingIn((await run(home, ["shell", "dumpsys", "audio"])).out);
  if (action === "start") {
    // WhatsApp records no voice message during a call.
    if (await callRunning(home)) return { ok: true, state: "none", message: "Un appel est en cours : raccrochez avant d'enregistrer un vocal." };
    const opened = await act(home, phone, (number) => ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `https://wa.me/${number}`]);
    if (!opened.ok || fake()) return { ...opened, state: opened.ok && fakeDone() ? "recording" : "none" };
    if (await recording()) return { ok: true, state: "recording", message: "Le téléphone enregistre déjà un message vocal : terminez-le d'abord." };
    const touch = (kind, x, y) => run(home, ["shell", "input", "motionevent", kind, String(Math.round(x)), String(Math.round(y))]);
    // Held, slid up to the padlock, then far to the left, then released. Locked, the
    // recording goes on by itself and ignores the slide. Not locked, sliding left is
    // WhatsApp's « cancel »: either way nothing is sent by this gesture.
    const hold = async ({ x, y }) => {
      const down = await touch("DOWN", x, y);
      if (!down.ok || /unknown command|error/i.test(down.out)) return false;
      await sleep(700);
      const top = Math.max(120, y - 560);
      for (let step = 1; step <= 2; step += 1) { await touch("MOVE", x, y + ((top - y) * step) / 2); await sleep(100); }
      await touch("MOVE", 60, top);
      await sleep(100);
      await touch("UP", 60, top);
      await sleep(900);
      return true;
    };
    if (micSpot && await chatInFront(home)) {
      voiceSpot = micSpot;
      if (await hold(micSpot) && await recording()) return { ok: true, state: "recording" };
      voiceSpot = null; // not this time: the screen is read
    }
    for (let round = 0; round < 6; round += 1) {
      await sleep(round ? 600 : 1500);
      const xml = await screen();
      const nodes = nodesOf(xml);
      if (asks(nodes)) return { ok: true, state: "none", message: QUESTION };
      const now = voiceControls(xml);
      if (now.state === "paused") return { ok: true, state: "paused", message: "Un message vocal en pause attend déjà dans cette discussion : reprenez-le, envoyez-le ou supprimez-le." };
      if (!now.mic) continue; // the chat is still opening
      const { x, y } = now.mic;
      const size = ((await run(home, ["shell", "wm", "size"])).out.match(/(\d+)x\d+\s*$/) || [])[1];
      const width = Number(size) > x ? Number(size) : x + 67;
      if (!await hold({ x, y })) {
        return { ok: true, state: "none", message: "Ce téléphone ne laisse pas le PC maintenir le micro : lancez le vocal sur le téléphone (maintenez le micro et glissez vers le cadenas), puis utilisez Pause et Envoyer ici." };
      }
      voiceSpot = { x, y, width };
      if (await recording()) { micSpot = voiceSpot; return { ok: true, state: "recording" }; }
      voiceSpot = null;
      return { ok: true, state: "none", message: "L'enregistrement n'a pas démarré (rien n'a été envoyé) : réessayez, ou maintenez le micro sur le téléphone et glissez vers le cadenas." };
    }
    return { ok: true, state: "none", message: "Le micro de WhatsApp n'a pas été trouvé sur le téléphone." };
  }
  // The rest acts on the recording that is on the phone: nothing is opened again (that would lose it).
  const up = await ready(home);
  if (!up.ok || fake()) return { ...up, state: (up.ok && fakeDone() && { pause: "paused", resume: "recording", send: "sent" }[action]) || "none" };
  if (await recording()) {
    if (action === "resume") return { ok: true, state: "recording" };
    if (!voiceSpot) return { ok: true, state: "recording", message: `Le téléphone enregistre, mais ce PC ne sait plus où sont ses boutons. ${ON_PHONE}` };
    const spot = voiceSpot;
    if (action === "pause") await at(spot.width / 2, spot.y);
    else if (action === "send") await at(spot.x, spot.y);
    else if (action === "cancel") await at(spot.width - spot.x, spot.y);
    else return { ok: true, state: "recording" };
    await sleep(900);
    if (await recording()) return { ok: true, state: "recording", message: `Le téléphone enregistre toujours. ${ON_PHONE}` };
    if (action === "pause") return { ok: true, state: "paused" }; // the middle button only pauses, and the phone stopped recording
    const after = voiceControls(await screen());
    if (after.state !== "none" || !after.mic) return { ok: true, state: after.state === "none" ? "paused" : after.state, message: action === "send" ? "Le message vocal n'est pas parti : touchez « envoyer » sur le téléphone." : "L'enregistrement est toujours là : supprimez-le sur le téléphone." };
    voiceSpot = null;
    return { ok: true, state: action === "send" ? "sent" : "none" };
  }
  const now = voiceControls(await screen());
  if (now.state !== "paused") { voiceSpot = null; return { ok: true, state: "none", message: NO_VOICE }; }
  if (action === "pause") return { ok: true, state: "paused" };
  const button = action === "resume" ? now.resume : action === "send" ? now.send : action === "cancel" ? now.drop : null;
  if (!button) return { ok: true, state: "paused", message: ON_PHONE };
  await at(button.x, button.y);
  await sleep(900);
  if (action === "resume") {
    if (await recording()) { if (now.send && now.drop) voiceSpot = { x: now.send.x, y: now.send.y, width: now.send.x + now.drop.x }; return { ok: true, state: "recording" }; }
    return { ok: true, state: "paused", message: `L'enregistrement n'a pas repris. ${ON_PHONE}` };
  }
  const after = voiceControls(await screen());
  if (after.state !== "none" || !after.mic) return { ok: true, state: "paused", message: action === "send" ? "Le message vocal n'est pas parti : touchez « envoyer » sur le téléphone." : "L'enregistrement est toujours là : supprimez-le sur le téléphone." };
  voiceSpot = null;
  return { ok: true, state: action === "send" ? "sent" : "none" };
}

// ---- A message through the phone: its text, then files that live on the laptop ----------
// The text is put in the chat by WhatsApp's own link (wa.me/…?text=), then « Send » is
// touched. Before that touch the app must know that what waits in the chat is this text
// and nothing else: either the phone's screen shows it back (plain text does), or, for a
// text the screen does not show back (emoji, Arabic…), the chat was seen EMPTY a moment
// before the link wrote in it. A draft the agent left in the chat is never sent.
// A file is copied to the phone over the cable (its own folder, kept out of the gallery)
// and WhatsApp is asked to share THAT file to THAT chat: nothing is ever picked in the
// phone's gallery. WhatsApp then shows who will receive it; the app touches « Send » only
// when it is this chat alone, and says « sent » only when the conversation has changed.
const PHONE_DIR = "/sdcard/CMCG-Agent";
const MIME = {
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", "3gp": "video/3gpp", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
  pdf: "application/pdf", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", opus: "audio/ogg", wav: "audio/x-wav", aac: "audio/aac",
};
// What the phone's screen dump holds is written for XML: back to plain text.
const unxml = (text) => String(text || "").replace(/&#x([0-9a-f]+);/gi, (all, code) => String.fromCodePoint(parseInt(code, 16))).replace(/&#(\d+);/g, (all, code) => String.fromCodePoint(Number(code)))
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
// Two texts are the same when their letters and digits are (the dump loses some spaces and emoji).
const letters = (text) => unxml(text).normalize("NFC").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
// A text that the phone's screen shows back as it is (seen on a real phone): Latin letters,
// digits, spaces, line breaks and usual punctuation. Anything else is sent the careful way.
const plainText = (text) => /^[\p{Script=Latin}\p{M}\p{N}\s!-\/:-@\[-_{-~«»’‘“”…–—€°]*$/u.test(String(text || ""));
// The end of a conversation, as the names of what is drawn there (and the hours under the
// messages): it changes when a message is added, not when a tick turns blue.
function chatTail(xml, last = 60) {
  const nodes = nodesOf(xml).filter((node) => /whatsapp/i.test(node.pkg));
  const entry = nodes.find((node) => /[:/]entry$/.test(node.id));
  const head = nodes.find((node) => /[:/]conversation_contact_name$/.test(node.id));
  if (!entry || !head) return null;
  const inside = nodes.filter((node) => node.top >= head.bottom && node.bottom <= entry.top + 4 && node.id);
  return inside.slice(-last).map((node) => `${node.id.replace(/^.*[:/]/, "")}${/[:/]date$/.test(node.id) ? `=${node.text}` : ""}`).join("|");
}
// Has the conversation a new end? Read from the bottom, where a new message comes: the
// keyboard changes how many messages are shown above, not the last ones. A screen whose
// last messages all look the same (several photos in a row) cannot say: false, and the
// agent is told to look at the phone.
function newEnd(before, after) {
  if (before === null || after === null || !after) return false;
  const was = before ? before.split("|") : [];
  const now = after.split("|");
  const size = Math.min(was.length, now.length);
  return !size || was.slice(-size).join("|") !== now.slice(-size).join("|");
}
// WhatsApp's conversation: { title, entry, send, mic } (whichever are on screen).
function chatBar(xml) {
  const nodes = nodesOf(xml).filter((node) => /whatsapp/i.test(node.pkg));
  const by = (id) => nodes.find((node) => new RegExp(`[:/]${id}$`).test(node.id)) || null;
  return { title: by("conversation_contact_name"), entry: by("entry"), send: by("send"), mic: by("voice_note_btn") };
}
// WhatsApp's screens when a file is shared: its Send button, and who is selected (the names
// written on that button's row, and « 1 selected »). null when it is another screen.
const SELECTED = /(\d+)\s*(?:selected|sélectionné|destinataire|seleccionad|destinatario)|(?:تم تحديد|محدد)\s*(\d+)/i;
function shareTarget(xml) {
  const nodes = nodesOf(xml).filter((node) => /whatsapp/i.test(node.pkg));
  const send = nodes.find((node) => /[:/]send$/.test(node.id)) || nodes.find((node) => SEND.test(node.desc.trim()));
  if (!send || nodes.some((node) => /[:/](entry|conversation_contact_name)$/.test(node.id))) return null; // the conversation itself has a Send button too
  const counts = nodes.map((node) => `${node.text} ${node.desc}`.match(SELECTED)).filter(Boolean).map((match) => Number(match[1] || match[2]));
  const recipients = nodes.filter((node) => node !== send && Math.abs(node.y - send.y) <= 45 && node.x < send.x && node.text.trim() && !SELECTED.test(node.text)).map((node) => unxml(node.text).trim());
  return { send, count: counts.length ? Math.max(...counts) : null, recipients: [...new Set(recipients)] };
}
// Is the chat WhatsApp is about to send to the one that the number's own link opened?
function sameChat(share, title, number) {
  if (!share || share.recipients.length !== 1 || (share.count !== null && share.count !== 1)) return false;
  const shown = share.recipients[0];
  if (title && letters(shown) === letters(title)) return true;
  const digits = shown.replace(/\D/g, "");
  return digits.length >= 8 && /^[\d\s+().-]+$/.test(shown) && String(number).endsWith(digits.replace(/^0+/, "").slice(-9));
}
const remoteName = (file) => {
  const base = path.basename(file).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(-80) || "fichier";
  return `${PHONE_DIR}/${require("crypto").createHash("sha1").update(path.resolve(file).toLowerCase()).digest("hex").slice(0, 8)}/${base}`;
};
// text: the message (may be ""); files: full paths on this PC. Answers
// { ok, sent, text, textSeen, files, filesSeen, stage, message } like the send through WhatsApp on the PC.
const DRAFT = "Un texte est déjà écrit dans cette discussion sur le téléphone : envoyez-le ou effacez-le, puis recommencez. Rien n'a été envoyé.";
const NOT_PLACED = "Le texte n'a pas pu être placé tel quel dans WhatsApp : rien n'a été envoyé. Regardez la discussion sur le téléphone.";
const NO_CHAT = "WhatsApp n'a pas ouvert la discussion sur le téléphone (numéro absent de WhatsApp ?) : rien n'a été envoyé.";
async function sendMessage(home, phone, { text = "", files = [] } = {}) {
  const body = String(text || "").trim();
  const list = (Array.isArray(files) ? files : []).filter(Boolean);
  const number = international(phone);
  if (!body && !list.length) return { ok: false, sent: false, message: "Rien à envoyer." };
  const unknown = list.find((file) => !MIME[path.extname(file).slice(1).toLowerCase()]);
  if (unknown) return { ok: false, sent: false, message: `« ${path.basename(unknown)} » : ce type de fichier ne peut pas partir par le téléphone.` };
  const bare = `https://wa.me/${number}`;
  const link = `${bare}${body ? `?text=${encodeURIComponent(body).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}` : ""}`;
  if (link.length > 24000) return { ok: false, sent: false, message: "Message trop long pour partir par le téléphone." };
  if (!fake() && recordingIn((await run(home, ["shell", "dumpsys", "audio"])).out)) return { ok: true, sent: false, message: VOICE_FIRST };
  // The careful way (a text the screen does not show back): the chat alone first, to see it empty.
  const careful = Boolean(body) && (!plainText(body) || !letters(body)); // (a text without a letter or a digit cannot be recognised either)
  // The link is quoted for the phone's own command line (it holds nothing but letters, digits and %).
  const open = (url) => ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `'${url}'`];
  const opened = await act(home, phone, () => open(careful ? bare : link));
  if (!opened.ok || fake()) {
    const done = opened.ok && fakeDone();
    if (done) for (const file of list) await run(home, ["push", file, remoteName(file)]);
    return { ...opened, sent: done, text: Boolean(body) && done, textSeen: Boolean(body) && done, files: done ? list.length : 0, filesSeen: done && list.length > 0 };
  }
  const screen = async () => (await run(home, ["exec-out", "uiautomator", "dump", "/dev/tty"], 12000)).out;
  const tap = (node) => run(home, ["shell", "input", "tap", String(node.x), String(node.y)]);
  const focus = async () => ((await run(home, ["shell", "dumpsys", "window"])).out.match(/mCurrentFocus=[^\n]*/) || [""])[0];
  const result = { ok: true, sent: false, text: false, textSeen: false, files: 0, filesSeen: false };
  // The conversation once it is there: { bar, xml }, { asks: true } when Android asks something, or null.
  const conversation = async (rounds, ready) => {
    for (let round = 0; round < rounds; round += 1) {
      await sleep(round ? 700 : 1500);
      const xml = await screen();
      if (asks(nodesOf(xml))) return { asks: true };
      const bar = chatBar(xml);
      if (bar.title && bar.entry && ready(bar)) return { bar, xml };
    }
    return null;
  };
  // 1. The conversation: its name (to recognise it later), and the text.
  let title = "";
  let tail = null; // the end of the conversation before a file is shared to it
  let seenEmpty = false;
  if (careful) {
    const first = await conversation(9, (bar) => Boolean(bar.send || bar.mic));
    if (first?.asks) return { ...result, message: QUESTION };
    if (!first) return { ...result, message: NO_CHAT };
    if (first.bar.send || !first.bar.mic) return { ...result, stage: "draft", message: DRAFT };
    title = unxml(first.bar.title.text).trim();
    seenEmpty = true;
    const again = await run(home, open(link));
    if (!again.ok || /error|exception/i.test(again.out)) return { ...result, message: "Le téléphone a refusé la commande. Déverrouillez-le et réessayez." };
  }
  if (body) {
    // « Send » is there once the text is in the field. It is this text when the screen shows it
    // back; a field that shows nothing back is believed only in a chat seen empty just before.
    const placed = (bar) => Boolean(bar.send) && (letters(bar.entry.text) === letters(body) || (seenEmpty && !letters(bar.entry.text)));
    const there = await conversation(careful ? 7 : 6, placed);
    if (there?.asks) return { ...result, message: QUESTION };
    if (!there) return { ...result, stage: "text", message: title || !careful ? NOT_PLACED : NO_CHAT };
    const name = unxml(there.bar.title.text).trim();
    if (title && letters(name) !== letters(title)) return { ...result, stage: "text", message: NOT_PLACED };
    title = name;
    await tap(there.bar.send);
    // Gone when the field is empty again: WhatsApp shows its microphone in place of « Send ».
    for (let look = 0; look < 5 && !result.textSeen; look += 1) {
      await sleep(700);
      const xml = await screen();
      const bar = chatBar(xml);
      result.textSeen = Boolean(bar.mic && !bar.send);
      if (result.textSeen) tail = chatTail(xml);
    }
    if (!result.textSeen) return { ...result, stage: "enter", message: "Le texte est écrit dans WhatsApp mais n'est pas parti : touchez « envoyer » sur le téléphone." };
    result.sent = true;
    result.text = true;
  } else {
    const there = await conversation(9, () => true);
    if (there?.asks) return { ...result, message: QUESTION };
    if (!there) return { ...result, message: NO_CHAT };
    title = unxml(there.bar.title.text).trim();
    tail = chatTail(there.xml);
  }
  if (!title) return { ...result, message: NO_CHAT };
  if (!list.length) return result;
  // 2. Each file: copied once to the phone, then shared to this chat only.
  const app = ((await focus()).match(/(com\.whatsapp[\w.]*)\//) || [])[1] || "com.whatsapp";
  await run(home, ["shell", `mkdir -p ${PHONE_DIR} && touch ${PHONE_DIR}/.nomedia`]);
  const left = (name, why) => ({ ...result, stage: "files", message: `${result.files ? `${result.files} fichier(s) parti(s), mais pas` : result.text ? "Le texte est parti, mais pas" : "Pas envoyé :"} « ${name} » : ${why}` });
  for (const file of list) {
    const name = path.basename(file);
    let local = null;
    try { local = fs.statSync(file); } catch { /* said below */ }
    if (!local || !local.isFile()) return left(name, "fichier introuvable sur ce PC.");
    const remote = remoteName(file);
    const there = (await run(home, ["shell", `stat -c '%s %Y' '${remote}' 2>/dev/null`])).out.trim();
    if (there !== `${local.size} ${Math.floor(local.mtimeMs / 1000)}`) {
      await run(home, ["shell", `mkdir -p '${path.posix.dirname(remote)}'`]);
      const pushed = await run(home, ["push", file, remote], 60000 + Math.ceil(local.size / 1048576) * 4000);
      const copied = Number(((await run(home, ["shell", `stat -c '%s' '${remote}' 2>/dev/null`])).out.match(/^\d+/) || [])[0]);
      if (!pushed.ok || copied !== local.size) return left(name, "la copie vers le téléphone a échoué (câble ? place sur le téléphone ?).");
    }
    const shared = await run(home, ["shell", "am", "start", "-a", "android.intent.action.SEND", "-t", MIME[path.extname(file).slice(1).toLowerCase()],
      "--eu", "android.intent.extra.STREAM", `'file://${remote}'`, "--es", "jid", `${number}@s.whatsapp.net`, "-p", app]);
    if (!shared.ok || /error|exception/i.test(shared.out)) return left(name, "WhatsApp a refusé le fichier.");
    // WhatsApp shows who receives it, once or twice (the list, then the preview), each with « Send ».
    let touched = 0;
    let lastScreen = "";
    let arrived = false;
    let back = 0; // looks at the conversation, after « Send », that did not show the file
    for (let look = 0; look < 16 && !arrived && back < 4; look += 1) {
      await sleep(look ? 800 : 1500);
      const where = await focus();
      const xml = await screen();
      if (asks(nodesOf(xml))) return { ...result, stage: "files", message: QUESTION };
      const share = shareTarget(xml);
      if (!share) {
        // Back in the conversation after « Send »: the file is in the chat when its end has
        // changed. The same end as before: WhatsApp came back without it.
        const bar = chatBar(xml);
        if (touched && bar.title && letters(bar.title.text) === letters(title)) {
          const now = chatTail(xml);
          if (newEnd(tail, now)) { arrived = true; tail = now; } else back += 1;
        }
        continue;
      }
      if (!sameChat(share, title, number)) {
        // Not this chat alone: nothing is touched but « back », and nothing leaves.
        await run(home, ["shell", "input", "keyevent", "KEYCODE_BACK"]);
        await sleep(500);
        await run(home, ["shell", "input", "keyevent", "KEYCODE_BACK"]);
        return left(name, "WhatsApp n'a pas proposé cette discussion seule. Rien n'est parti pour ce fichier : envoyez-le depuis le téléphone.");
      }
      if (where === lastScreen || touched >= 3) continue; // « Send » was touched on this screen: it is closing
      await tap(share.send);
      touched += 1;
      lastScreen = where;
    }
    if (!arrived) return left(name, back ? "WhatsApp est revenu à la discussion sans que le fichier y apparaisse. Regardez sur le téléphone : s'il manque, envoyez-le de là." : "WhatsApp n'est pas revenu à la discussion : vérifiez sur le téléphone s'il est parti.");
    result.sent = true;
    result.files += 1;
    result.filesSeen = true;
  }
  return result;
}

// ---- Calls that come in --------------------------------------------------------------------
// What the phone says, read only. A normal call rings while its telephony says « 1 », with the
// caller's number. A WhatsApp call rings while WhatsApp shows its call notification with its
// two buttons (refuse, answer); its title is the caller as WhatsApp names him: the name saved
// in the phone, or his number. The same notification with one button is a call that runs.
const RING_ASK = "dumpsys telephony.registry | grep -E 'mCallState=|mCallIncomingNumber=' | head -8; echo ==; dumpsys notification --noredact | grep -E 'NotificationRecord\\(|android\\.title='; echo ==; dumpsys activity services com.whatsapp | grep ServiceRecord; dumpsys activity services com.whatsapp.w4b | grep ServiceRecord";
const MARKS = /[‎‏‪-‮⁦-⁩]/g; // WhatsApp wraps a number in writing-direction marks
// { state: "ringing" | "talking" | "", kind: "sim" | "whatsapp" | "", number (digits), title, app }
function incomingOf(out) {
  const [phone = "", notes = "", services = ""] = String(out || "").split(/^==\s*$/m);
  const none = { state: "", kind: "", number: "", title: "", app: "" };
  // One state per SIM card; the number of a finished call stays written under it.
  for (const slot of phone.matchAll(/mCallState=(\d)\s+mCallIncomingNumber=(\S*)/g)) {
    if (slot[1] === "1") return { ...none, state: "ringing", kind: "sim", number: slot[2].replace(/\D/g, "") };
  }
  if (/mCallState=1/.test(phone)) return { ...none, state: "ringing", kind: "sim" };
  if (/mCallState=2/.test(phone)) return { ...none, state: "talking", kind: "sim" };
  const lines = notes.split(/\r?\n/);
  let running = "";
  for (let at = 0; at < lines.length; at += 1) {
    const record = lines[at].match(/NotificationRecord\(.*?pkg=(com\.whatsapp[\w.]*) .*channel=voip_notification/);
    if (!record) continue;
    const buttons = Number((lines[at].match(/ actions=(\d+)/) || [])[1] || 0);
    if (buttons < 2) { running = record[1]; continue; }
    let title = "";
    for (let next = at + 1; next < lines.length && !/NotificationRecord\(/.test(lines[next]); next += 1) {
      const found = lines[next].match(/android\.title=\w+ \((.*)\)\s*$/);
      if (found) { title = found[1].replace(MARKS, "").trim(); break; }
    }
    return { ...none, state: "ringing", kind: "whatsapp", title, app: record[1] };
  }
  const app = running || callService(services);
  return app ? { ...none, state: "talking", kind: "whatsapp", app } : none;
}
// off: no phone answers (not plugged in, or its tool is not installed): nothing can be said.
async function incoming(home) {
  if (fake()) { let out = ""; try { out = fs.readFileSync(`${fake()}.ring`, "utf8"); } catch { /* nothing rings */ } return incomingOf(out); }
  if (!pretend && !installed(home)) return { ...incomingOf(""), off: true };
  // (the phone answered when its two separators are there: the last search finding nothing is not a failure)
  const result = await run(home, ["shell", RING_ASK], 8000);
  return result.out.split(/^==\s*$/m).length === 3 ? incomingOf(result.out) : { ...incomingOf(""), off: true };
}
// The last call in the phone's own list: whom she called when she dialled on the phone itself.
// Read once, after such a call; the number is only compared with those of the prospects.
const CALLS_ASK = "date +%s; content query --uri 'content://call_log/calls?limit=1' --projection number:type:date:duration --sort 'date DESC' 2>/dev/null | head -n 1";
const CALL_KINDS = { 1: "in", 2: "out", 3: "missed", 5: "refused" };
// { number, kind, agoMs (since it was made, on the phone's own clock), seconds } or null: the phone does not say.
function lastCallOf(out) {
  const text = String(out || "");
  const now = Number((text.match(/^(\d{9,11})\s*$/m) || [])[1]) * 1000;
  const row = (text.match(/^Row: 0 (.*)$/m) || [])[1] || "";
  const field = (name) => (row.match(new RegExp(`(?:^|, )${name}=([^,]*)`)) || [])[1] || "";
  const at = Number(field("date"));
  if (!now || !at || !field("number")) return null;
  return { number: field("number").replace(/[^\d+]/g, ""), kind: CALL_KINDS[field("type")] || "", agoMs: Math.max(0, now - at), seconds: Number(field("duration")) || 0 };
}
async function lastCall(home) {
  if (fake()) { try { return lastCallOf(fs.readFileSync(`${fake()}.calls`, "utf8")); } catch { return null; } }
  if (!pretend && !installed(home)) return null;
  return lastCallOf((await run(home, ["shell", CALLS_ASK], 8000)).out);
}
// The two buttons of a WhatsApp call that rings: on its own screen, or on the strip the phone
// shows above another screen. « Répondre » is also the button of a message's notification:
// it is touched only beside a « Refuser », which only a call has.
const ANSWER = /^(answer|accept|répondre|accepter|décrocher|responder|contestar|aceptar|رد|إجابة|قبول)$/i;
const DECLINE = /^(decline|reject|refuser|rejeter|rechazar|رفض)$/i;
function ringTarget(xml, accept) {
  const nodes = nodesOf(xml);
  const own = accept ? /accept_incoming_call|answer_call|accept_call|call_accept/i : /decline_incoming_call|decline_call|reject_call|call_decline/i;
  const onScreen = nodes.find((node) => /whatsapp/i.test(node.pkg) && own.test(node.id));
  if (onScreen) return onScreen;
  const said = (word) => (node) => word.test(node.text.trim()) || word.test(node.desc.trim());
  const refuse = nodes.filter(said(DECLINE));
  const answer = nodes.filter(said(ANSWER));
  const pair = (accept ? answer : refuse).find((node) => (accept ? refuse : answer).some((other) => Math.abs(other.y - node.y) < 120));
  return pair || null;
}
const ON_PHONE_RING = "Le téléphone n'a pas obéi : répondez sur le téléphone.";
// Answers (accept) or refuses the call that rings. Said done only when the phone says the call
// no longer rings. kind: "sim" | "whatsapp".
async function ringAct(home, kind, accept) {
  const state = await status(home);
  if (!state.installed || state.phone !== "ready") return { ok: false, message: WHY[state.phone] || WHY.none };
  const key = (name) => run(home, ["shell", "input", "keyevent", name]);
  if (fake()) { await key(accept ? "KEYCODE_CALL" : "KEYCODE_ENDCALL"); return { ok: true }; }
  // Still ringing after that? "" (the call is gone), "talking", or "ringing".
  const after = async (looks = 5) => { let now = { state: "ringing" }; for (let look = 0; look < looks && now.state === "ringing"; look += 1) { await sleep(400); now = await incoming(home); } return now.state; };
  const told = (now) => (now === "ringing" ? { ok: false, message: ON_PHONE_RING } : accept && now !== "talking" ? { ok: false, message: "L'appel s'est arrêté avant d'être décroché." } : { ok: true });
  if (kind === "sim") { await key(accept ? "KEYCODE_CALL" : "KEYCODE_ENDCALL"); return told(await after()); }
  // WhatsApp: its button, as a finger would. Its ringing screen stays above a locked screen.
  await key("KEYCODE_WAKEUP");
  await sleep(300);
  const xml = (await run(home, ["exec-out", "uiautomator", "dump", "/dev/tty"], 12000)).out;
  const target = ringTarget(xml, accept);
  let now = "ringing";
  if (target) {
    await run(home, ["shell", "input", "tap", String(target.x), String(target.y)]);
    now = await after(3);
    // On its full screen the button is slid upwards, not touched.
    if (now === "ringing") { await run(home, ["shell", "input", "swipe", String(target.x), String(target.y), String(target.x), String(Math.max(80, target.y - 700)), "250"]); now = await after(4); }
  }
  // The screen could not be read (it moves while it rings): the key a headset would press.
  if (now === "ringing") { await key(accept ? "KEYCODE_HEADSETHOOK" : "KEYCODE_ENDCALL"); now = await after(4); }
  return told(now);
}
const answerCall = (home, kind) => ringAct(home, kind, true);
const declineCall = (home, kind) => ringAct(home, kind, false);

// One thing at a time on the phone: a hang-up asked while a call is being started waits its turn.
let line = Promise.resolve();
const inTurn = (work) => (...args) => { const mine = line.then(() => work(...args)); line = mine.catch(() => {}); return mine; };

module.exports = { lastCall, lastCallOf, setup, status, phone, reconnect: inTurn(reconnect), dial: inTurn(dial), openWhatsApp: inTurn(openWhatsApp), openChat: inTurn(openChat), sendLocation: inTurn(sendLocation), hangUp: inTurn(hangUp), voice: inTurn(voice), sendMessage: inTurn(sendMessage), chatBar, chatTail, newEnd, plainText, pretendPhone, shareTarget, sameChat, international, installed, callTarget, locationTarget, callStrip, endCallTarget, callService, callRunning, voiceControls, recordingIn, incoming, incomingOf, ringTarget, answerCall: inTurn(answerCall), declineCall: inTurn(declineCall) };
