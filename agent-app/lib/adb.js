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
const installed = (home) => Boolean(fake()) || fs.existsSync(exe(home));

function run(home, args, ms = 15000) {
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
async function act(home, phone, args) {
  const number = international(phone);
  if (number.length < 8 || number.length > 15) return { ok: false, message: "Numéro invalide." };
  const state = await status(home);
  if (!state.installed) return { ok: false, message: "L'outil du téléphone n'est pas installé : ⚙ > Calls through the phone." };
  if (state.phone !== "ready") return { ok: false, message: WHY[state.phone] };
  // A sleeping phone: wake it and lift a lock screen that has no code. With a code,
  // only the agent can unlock it.
  // The screen stays on while the phone is on the cable (Developer options > Stay awake):
  // a phone that locks itself in the middle cannot be driven.
  await run(home, ["shell", "settings", "put", "global", "stay_on_while_plugged_in", "3"]);
  await run(home, ["shell", "input", "keyevent", "KEYCODE_WAKEUP"]);
  await run(home, ["shell", "wm", "dismiss-keyguard"]);
  const locked = async () => /isStatusBarKeyguard=true|mDreamingLockscreen=true|mShowingLockscreen=true|mCurrentFocus=Window\{[^}]*StatusBar\}/.test((await run(home, ["shell", "dumpsys", "window"])).out);
  let stuck = !fake() && await locked();
  for (let wait = 0; stuck && wait < 3; wait += 1) { await new Promise((resolve) => setTimeout(resolve, 700)); stuck = await locked(); } // the lock screen takes a moment to leave
  if (stuck) return { ok: false, message: "Le téléphone est verrouillé : déverrouillez-le, puis recliquez." };
  const result = await run(home, args(number));
  return result.ok && !/error|exception/i.test(result.out) ? { ok: true } : { ok: false, message: "Le téléphone a refusé la commande. Déverrouillez-le et réessayez." };
}
const dial = (home, phone) => act(home, phone, (number) => ["shell", "am", "start", "-a", "android.intent.action.CALL", "-d", `tel:+${number}`]);
// WhatsApp: the chat opens on the phone, then the app reads what is on the phone's
// screen (uiautomator) and touches WhatsApp's voice-call button, like a finger would.
// Any doubt (button not found), nothing is touched and the agent taps it herself.
const VOICE = /voice call|appel vocal|appel audio|llamada de voz|مكالمة صوتية|اتصال صوتي/i;
const CALL = /^(call|appel|appeler|llamar|اتصال|مكالمة)$/i;
function nodesOf(xml) {
  return [...String(xml).matchAll(/<node\b[^>]*>/g)].map((match) => {
    const attr = (name) => (match[0].match(new RegExp(` ${name}="([^"]*)"`)) || [])[1] || "";
    const box = attr("bounds").match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    return { text: attr("text"), desc: attr("content-desc"), id: attr("resource-id"), pkg: attr("package"), x: box ? Math.round((Number(box[1]) + Number(box[3])) / 2) : -1, y: box ? Math.round((Number(box[2]) + Number(box[4])) / 2) : -1 };
  }).filter((node) => node.x >= 0);
}
// What to touch next on a WhatsApp screen: { node, final } or null.
function callTarget(xml) {
  // Old calls in the conversation are also labelled « Voice call »: those bubbles are not buttons.
  const nodes = nodesOf(xml).filter((node) => (/whatsapp/i.test(node.pkg) || node.id.startsWith("android:id/")) && !/bubble|conversation_row|message|call_log/i.test(node.id));
  const confirm = nodes.find((node) => node.id === "android:id/button1" && CALL.test(node.text.trim()));
  if (confirm) return { node: confirm, final: true };
  const voice = nodes.find((node) => VOICE.test(node.desc) || VOICE.test(node.text) || /voice_call|audio_call/i.test(node.id));
  if (voice) return { node: voice, final: true };
  const menu = nodes.find((node) => CALL.test(node.desc.trim()) || /(^|[/_])call(_btn|_button)?$/i.test(node.id));
  return menu ? { node: menu, final: false } : null;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Where the two buttons were at the last call that rang: the next call touches them
// straight away (reading the screen takes seconds), then checks that it rings.
let known = null;
async function openWhatsApp(home, phone) {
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
// Ends the call in progress: WhatsApp's red button when its call screen is up, the
// phone's own key for a SIM call. With no call, nothing is pressed (that key would lock the phone).
async function hangUp(home) {
  const xml = (await run(home, ["exec-out", "uiautomator", "dump", "/dev/tty"], 12000)).out;
  const end = nodesOf(xml).find((node) => /end_call_button/.test(node.id));
  if (end) { await run(home, ["shell", "input", "tap", String(end.x), String(end.y)]); return { ok: true }; }
  const phone = await run(home, ["shell", "dumpsys", "telephony.registry"]);
  if (fake() || /mCallState=[12]/.test(phone.out)) { await run(home, ["shell", "input", "keyevent", "KEYCODE_ENDCALL"]); return { ok: true }; }
  return { ok: false };
}

module.exports = { setup, status, dial, openWhatsApp, hangUp, international, installed, callTarget };
