"use strict";
// « Appel en cours »: the small window that stays over every program while a call runs
// (callbar.ps1), with one red button: a click, or Space, hangs up.
// Space hangs up whatever program is in front, except while she is typing in one (the key
// then types its space, and the window shows it); in the app's own window the page does it.
// where "phone": the call is on the phone (USB cable); the app hangs it up, the window asks.
// where "pc": the call is in WhatsApp on this PC; the window itself finds WhatsApp's call
// window, touches its red button, and says when the call is over.
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const ARM_MS = 2500; // Space has just started this call: a second press must not cut it
const clean = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

function viewOf({ where, kind, name, sinceSec = 0 }) {
  return {
    theme: "live", where: where === "pc" ? "pc" : "phone",
    title: kind === "whatsapp" ? "Appel WhatsApp en cours" : "Appel en cours", name: clean(name, 60),
    hang: "Raccrocher", key: "Espace", hanging: "On raccroche…", failed: "Pas raccroché : réessayez, ou raccrochez à la main",
    sinceSec: Math.max(0, Math.round(sinceSec)), armMs: ARM_MS, appTitle: "CMCG Agent",
  };
}

// Opens the window. onSay(word): "hang:space" | "hang:click" (phone), "hung" | "failed" | "over"
// (pc), "hide" (its cross), "gone" (the window is no longer there).
// Returns { tell(word), close() }: tell("hang") | tell("failed").
// Tests: CMCG_AGENT_FAKE_ALERT=<file> writes the view and what it is told in <file>; what
// <file>.live says is her answer (read while the window is "open").
function open(view, onSay, { script = path.join(__dirname, "..", "callbar.ps1"), env = process.env } = {}) {
  let done = false;
  const say = (word) => { if (!done && word) onSay(word); };
  const fake = env.CMCG_AGENT_FAKE_ALERT;
  if (fake) {
    fs.appendFileSync(fake, `${JSON.stringify(view)}\n`);
    const look = setInterval(() => {
      let word = "";
      try { word = fs.readFileSync(`${fake}.live`, "utf8").trim(); fs.rmSync(`${fake}.live`, { force: true }); } catch { /* nothing said */ }
      say(word);
    }, 40);
    look.unref();
    return { tell: (word) => fs.appendFileSync(fake, `${JSON.stringify({ theme: "live-told", word })}\n`), close: () => { done = true; clearInterval(look); } };
  }
  if (process.platform !== "win32") return { tell() {}, close() {} };
  let child;
  try {
    child = spawn("powershell.exe", ["-NoProfile", "-NoLogo", "-ExecutionPolicy", "Bypass", "-STA", "-WindowStyle", "Hidden", "-File", script], {
      env: { ...env, CMCG_CALLBAR: Buffer.from(JSON.stringify(view), "utf8").toString("base64") }, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    });
  } catch { setImmediate(() => say("gone")); return { tell() {}, close() {} }; }
  let out = "";
  child.stdout.on("data", (chunk) => {
    out += chunk;
    for (let end = out.indexOf("\n"); end >= 0; end = out.indexOf("\n")) { const word = out.slice(0, end).trim(); out = out.slice(end + 1); say(word); }
  });
  child.stdin.on("error", () => { /* the window is gone */ });
  child.on("error", () => say("gone"));
  child.on("exit", () => say("gone"));
  return {
    tell: (word) => { try { child.stdin.write(`${word}\n`); } catch { /* gone */ } },
    close: () => { done = true; try { child.kill(); } catch { /* gone */ } },
  };
}

module.exports = { open, viewOf, ARM_MS };
