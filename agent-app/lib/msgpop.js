"use strict";
// « Un ancien prospect vous a réécrit »: a small window in the corner of the screen (msgpop.ps1).
//
// WhatsApp says that a message has come; this window says who it is in her list: the status,
// the formation, how long since the last exchange. « Répondre » opens the conversation in
// WhatsApp on this PC, « Appeler » calls, a click on the name opens the status in the app.
// Only for somebody who comes back (a quiet day, an old discussion, an answer to the intro),
// never for each message of a conversation under way. It never takes the keyboard; left
// alone it goes away, and the prospect stays on top of the list with her message.
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const SHOW_SEC = 25;             // it leaves by itself after that
const KEEP_MS = 20 * 60 * 1000;  // she was busy all that time: her list says it, no window any more
const RETRY_MS = 6 * 1000;       // she is on a call or in a window: look again
const GAP_MS = 1200;             // between two windows
const clean = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

const sinceLabel = (ms) => {
  const hours = Math.round(ms / 3600000);
  if (!Number.isFinite(ms) || ms <= 0) return "";
  return hours < 48 ? `dernier échange il y a ${Math.max(1, hours)} h` : `dernier échange il y a ${Math.round(hours / 24)} j`;
};
// info: { name, phone (as displayed), number (digits, for the link), status (its label), formation,
// message, intro (she answers the intro), quietMs (since the last exchange), usb, open }; more: others waiting.
function viewOf(info, { test = false, more = 0, sound = "" } = {}) {
  const name = clean(info.name, 60);
  const phone = clean(info.phone, 30);
  const said = clean(info.message, 180);
  const digits = (String(info.number || "").match(/^\+?\d+/) || [""])[0].replace(/\D/g, "");
  const number = digits.length >= 6 && digits.length <= 15 ? digits : ""; // none: a WhatsApp name only
  return {
    theme: "message",
    badge: test ? "ESSAI : RIEN NE PART" : info.intro ? "A RÉPONDU À VOTRE INTRO" : "VOUS A RÉÉCRIT SUR WHATSAPP",
    name: name || phone || "WhatsApp",
    sub: [name ? phone : "", clean(info.status, 40), clean(info.formation, 40), info.intro ? "" : sinceLabel(info.quietMs)].filter(Boolean).join(" · "),
    quote: said ? `« ${said} »` : "",
    reply: number ? "Répondre" : "Ouvrir WhatsApp", call: number ? "Appeler" : "", more: more > 0 ? `+ ${more} autre${more > 1 ? "s" : ""}` : "",
    chat: number ? `whatsapp://send?phone=${number}` : "whatsapp://",
    test, sec: SHOW_SEC, sound: sound || "", front: info.usb === true, appTitle: "CMCG Agent", open: info.open || "",
  };
}

// Shows the window; its answer: "reply" | "call" | "open" | "later" | "timeout" | "no-app" | "error".
// Tests: CMCG_AGENT_FAKE_ALERT=<file> writes what would be shown in <file> and answers what
// <file>.message says ("timeout" without it).
function showWindow(view, { script = path.join(__dirname, "..", "msgpop.ps1"), env = process.env } = {}) {
  const fake = env.CMCG_AGENT_FAKE_ALERT;
  if (fake) {
    fs.appendFileSync(fake, `${JSON.stringify(view)}\n`);
    let answer = "timeout";
    try { answer = fs.readFileSync(`${fake}.message`, "utf8").trim() || "timeout"; } catch { /* no answer file */ }
    return Promise.resolve(answer);
  }
  if (process.platform !== "win32") return Promise.resolve("error");
  return new Promise((resolve) => {
    let out = "";
    let child;
    const finish = (word) => { clearTimeout(guard); resolve(word || "error"); };
    // The window closes itself (the mouse resting on it makes it wait): this is for one that would not.
    const guard = setTimeout(() => { try { child.kill(); } catch { /* gone */ } finish("timeout"); }, 5 * 60 * 1000);
    if (guard.unref) guard.unref();
    try {
      child = spawn("powershell.exe", ["-NoProfile", "-NoLogo", "-ExecutionPolicy", "Bypass", "-STA", "-WindowStyle", "Hidden", "-File", script], {
        env: { ...env, CMCG_MSGPOP: Buffer.from(JSON.stringify(view), "utf8").toString("base64") }, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
      });
    } catch { finish("error"); return; }
    child.stdout.on("data", (chunk) => { out += chunk; if (out.includes("\n")) finish(out.slice(0, out.indexOf("\n")).trim()); });
    child.on("error", () => finish("error"));
    child.on("exit", () => finish(out.trim().split(/\r?\n/)[0]));
  });
}

// wanted(lead): her message is still unread; describe(lead, note) -> info for viewOf; busy() -> "" or why
// she cannot be interrupted now; act(lead, answer) does what she answered.
// note: what the caller knows of that message (intro, quietMs), given back to describe().
function create({ leadOf, wanted, describe, busy, act, enabled = () => true, sound = () => "", show = showWindow, log = () => {}, now = Date.now,
  later = (fn, ms) => { const timer = setTimeout(fn, ms); if (timer.unref) timer.unref(); return timer; }, cancel = clearTimeout } = {}) {
  const queue = []; // { leadId, note, until }
  let showing = false;
  let timer = null;
  const plan = (ms) => { if (timer) cancel(timer); timer = later(() => { timer = null; pump().catch((error) => log(`message window: ${error.message}`)); }, ms); };
  const kept = (item) => enabled() && item.until > now() && wanted(leadOf(item.leadId));

  function offer(leadId, note = {}) {
    if (!enabled() || !leadId || !wanted(leadOf(leadId))) return false;
    const at = queue.findIndex((item) => item.leadId === leadId);
    if (at >= 0) queue.splice(at, 1);
    queue.push({ leadId, note, until: now() + KEEP_MS });
    if (!showing) plan(0);
    return true;
  }
  async function pump() {
    if (showing) return;
    for (let i = queue.length - 1; i >= 0; i -= 1) if (!kept(queue[i])) queue.splice(i, 1);
    if (!queue.length) return;
    showing = true;
    try {
      if (await busy()) { plan(RETRY_MS); return; }
      const item = queue.pop(); // the last one to write first: she has her phone in hand now
      const lead = leadOf(item.leadId);
      let answer = "error";
      try { answer = String(await show(viewOf(describe(lead, item.note), { more: queue.length, sound: sound() })) || "error"); } catch (error) { log(`message window: failed (${error.message})`); }
      log(`message window: ${answer}`);
      const still = leadOf(item.leadId);
      if (still && ["reply", "call", "open", "no-app"].includes(answer)) { try { await act(still, answer); } catch (error) { log(`message window: ${error.message}`); } }
      if (queue.length) plan(GAP_MS);
    } finally { showing = false; }
  }
  // ⚙ : the window as it will look; nothing is opened and nothing is written, whatever is answered.
  async function test(info) {
    if (showing) return "busy";
    showing = true;
    try { return String(await show(viewOf(info, { test: true, sound: sound() })) || "error"); } catch { return "error"; }
    finally { showing = false; if (queue.length) plan(GAP_MS); }
  }
  return { offer, pump, test, status: () => ({ waiting: queue.length, showing }) };
}

module.exports = { create, viewOf, showWindow, sinceLabel, SHOW_SEC, KEEP_MS };
