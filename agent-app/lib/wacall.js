"use strict";
// One-click WhatsApp call: wacall.ps1 opens the chat in the WhatsApp app, checks on
// screen that it is this prospect, then clicks WhatsApp's own voice-call icon. When
// it cannot be sure, it does not click and says why; the agent clicks the icon.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const SCRIPT = path.join(__dirname, "..", "wacall.ps1");
const REASONS = {
  "no-app": "L'application WhatsApp n'est pas installée sur ce PC (le lien whatsapp:// ne s'ouvre pas).",
  "not-found": "WhatsApp n'a pas répondu à temps (il démarrait ?) : quand la discussion est ouverte, cliquez sur l'icône d'appel.",
  focus: "WhatsApp n'est pas passé au premier plan : cliquez vous-même sur l'icône d'appel.",
  "not-verified": "WhatsApp affichait déjà cette discussion (contact enregistré sous un autre nom) ou n'a pas ouvert le numéro : vérifiez le contact, puis cliquez vous-même sur l'icône d'appel.",
  layout: "La discussion est ouverte, mais l'icône d'appel n'a pas été reconnue : cliquez-la vous-même.",
  busy: "WhatsApp n'était pas prêt : cliquez vous-même sur l'icône d'appel.",
  covered: "Une fenêtre couvrait l'icône d'appel : cliquez-la vous-même.",
  phone: "Numéro invalide.",
};
const fail = (status, message) => Object.assign(new Error(message), { status });
let running = false;

// Arguments reach PowerShell as they are: digits only for the number, and a name
// that can never look like a parameter (no leading "-").
const cleanName = (name) => String(name || "").replace(/[^\p{L}\p{N} '.]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);

// known: the chat name learned for this prospect on an earlier call (a contact saved
// under another name). dryRun: everything but the click.
function callWhatsApp({ phone, name, known = "", dryRun = false }) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return Promise.reject(fail(400, REASONS.phone));
  if (running) return Promise.reject(fail(409, "Un appel WhatsApp est déjà en cours de lancement."));
  // Tests: no WhatsApp, no click; the number is written to this file instead.
  if (process.env.CMCG_AGENT_FAKE_WACALL) {
    if (dryRun) return Promise.resolve({ called: false, reason: "dry-run", verified: "number", chat: "", message: "Test : aucun clic." });
    fs.appendFileSync(process.env.CMCG_AGENT_FAKE_WACALL, `${digits}\n`);
    return Promise.resolve({ called: true, verified: "number", callWindow: true, chat: "", message: "" });
  }
  if (process.platform !== "win32") return Promise.reject(fail(400, "L'appel en un clic fonctionne sous Windows."));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-call-"));
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Phone", digits, "-OutDir", dir];
  const label = cleanName(name);
  if (label) args.push("-Name", label);
  const knownName = cleanName(known);
  if (knownName) args.push("-Known", knownName);
  if (dryRun || process.env.CMCG_AGENT_WACALL_DRYRUN === "1") args.push("-DryRun"); // everything but the click
  running = true;
  return new Promise((resolve) => {
    execFile("powershell.exe", args, { timeout: 25000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      running = false;
      fs.rm(dir, { recursive: true, force: true }, () => {});
      let result = null;
      try { result = JSON.parse(String(stdout || "").trim().split(/\r?\n/).pop()); } catch { /* below */ }
      if (!result) return resolve({ called: false, reason: "error", message: "L'appel automatique n'a pas fonctionné : cliquez vous-même sur l'icône d'appel." });
      const chat = cleanName(result.chat);
      if (result.dryRun) return resolve({ called: false, reason: "dry-run", verified: result.verified || "", confirmed: result.confirmed === true, chat, point: result.point, stable: result.stable === true, message: "Test : icône trouvée, aucun clic (mode essai)." });
      resolve({
        called: result.called === true,
        verified: result.verified || "",
        callWindow: result.callWindow === true,
        chat,
        reason: result.reason || "",
        message: result.called ? "" : REASONS[result.reason] || "L'appel automatique n'a pas fonctionné : cliquez vous-même sur l'icône d'appel.",
      });
    });
  });
}

// The RDV confirmation: same checks as the call, then the app pastes the text and the
// files in the chat and presses Enter itself. Answers { sent, text, files, filesSeen }.
function sendWhatsApp({ phone, name, known = "", text = "", files = [], dryRun = false }) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return Promise.reject(fail(400, REASONS.phone));
  const body = String(text || "").trim();
  if (!body && !files.length) return Promise.reject(fail(400, "Rien à envoyer."));
  if (body.length > 4000) return Promise.reject(fail(400, "Message trop long."));
  if (running) return Promise.reject(fail(409, "Un envoi WhatsApp est déjà en cours."));
  // Tests: no WhatsApp, no key; what would be sent is written to this file instead.
  if (process.env.CMCG_AGENT_FAKE_WASEND) {
    if (dryRun) return Promise.resolve({ sent: false, reason: "dry-run", chat: "", message: "Test : aucun envoi." });
    fs.appendFileSync(process.env.CMCG_AGENT_FAKE_WASEND, `${JSON.stringify({ phone: digits, text: body, files: files.map((file) => path.basename(file)) })}\n`);
    return Promise.resolve({ sent: true, verified: "number", text: Boolean(body), textSeen: Boolean(body), files: files.length, filesSeen: files.length > 0, chat: "", message: "" });
  }
  if (process.platform !== "win32") return Promise.reject(fail(400, "L'envoi automatique fonctionne sous Windows."));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-send-"));
  const args = ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Phone", digits, "-OutDir", dir, "-Send"];
  if (body) { fs.writeFileSync(path.join(dir, "text.txt"), body, "utf8"); args.push("-TextFile", path.join(dir, "text.txt")); }
  if (files.length) { fs.writeFileSync(path.join(dir, "files.txt"), files.join("\r\n"), "utf8"); args.push("-FilesFile", path.join(dir, "files.txt")); }
  const label = cleanName(name);
  if (label) args.push("-Name", label);
  const knownName = cleanName(known);
  if (knownName) args.push("-Known", knownName);
  if (dryRun) args.push("-DryRun");
  running = true;
  return new Promise((resolve) => {
    execFile("powershell.exe", args, { timeout: 80000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      running = false;
      fs.rm(dir, { recursive: true, force: true }, () => {});
      let result = null;
      try { result = JSON.parse(String(stdout || "").trim().split(/\r?\n/).pop()); } catch { /* below */ }
      if (!result) return resolve({ sent: false, reason: "error", chat: "", message: "L'envoi automatique n'a pas fonctionné." });
      const chat = cleanName(result.chat);
      if (result.dryRun) return resolve({ sent: false, reason: "dry-run", verified: result.verified || "", confirmed: result.confirmed === true, chat, message: "Test : discussion vérifiée, rien n'est envoyé." });
      // Stopped half-way because another window came in front: say exactly what is left to do.
      const stage = result.reason === "focus" ? String(result.stage || "") : "";
      const textGone = result.text === true;
      const halfWay = stage === "enter" ? "Le texte est écrit dans WhatsApp mais pas envoyé (une autre fenêtre est passée devant) : appuyez sur Entrée dans WhatsApp, puis envoyez les fichiers."
        : stage === "send-files" ? `${textGone ? "Le texte est parti ; les" : "Les"} fichiers attendent dans WhatsApp (aperçu ouvert) : appuyez sur Entrée dans WhatsApp.`
        : stage === "files" && textGone ? "Le texte est parti, pas les fichiers (une autre fenêtre est passée devant WhatsApp). Ils sont copiés : dans WhatsApp, Ctrl + V, puis Entrée."
        : "";
      resolve({
        sent: result.sent === true,
        verified: result.verified || "",
        text: result.text === true,
        textSeen: result.textSeen === true,
        files: Number(result.files) || 0,
        filesSeen: result.preview === true && result.back === true,
        chat,
        reason: result.reason || "",
        // Where it stopped and which program was in front: for the app's log only.
        stage: String(result.stage || ""),
        front: String(result.front || "").replace(/[^\w .-]/g, "").slice(0, 40),
        regained: Number(result.regained) || 0,
        message: halfWay || (result.sent ? "" : SEND_REASONS[result.reason] || "L'envoi automatique n'a pas pu se faire."),
      });
    });
  });
}
// The ad's "Ref:" of a prospect whose message came while the PC was off: same checks
// as the call, then the open chat is read on screen (Windows OCR). Nothing is clicked
// or typed. Answers { read, verified, lines, chat } (the lines are not kept).
function readChat({ phone, name, known = "" }) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return Promise.reject(fail(400, REASONS.phone));
  if (running) return Promise.reject(fail(409, "WhatsApp est déjà utilisé par l'application (appel ou envoi en cours) : réessayez dans un instant."));
  // Tests: no WhatsApp; the lines of the chat come from this file.
  if (process.env.CMCG_AGENT_FAKE_WAREAD) {
    const file = process.env.CMCG_AGENT_FAKE_WAREAD;
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean) : [];
    return Promise.resolve({ read: true, verified: "number", lines, chat: "", reason: "", message: "" });
  }
  if (process.platform !== "win32") return Promise.reject(fail(400, "La lecture de WhatsApp fonctionne sous Windows."));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-read-"));
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Phone", digits, "-OutDir", dir, "-Read"];
  const label = cleanName(name);
  if (label) args.push("-Name", label);
  const knownName = cleanName(known);
  if (knownName) args.push("-Known", knownName);
  running = true;
  return new Promise((resolve) => {
    execFile("powershell.exe", args, { timeout: 40000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      running = false;
      fs.rm(dir, { recursive: true, force: true }, () => {});
      let result = null;
      try { result = JSON.parse(String(stdout || "").trim().split(/\r?\n/).pop()); } catch { /* below */ }
      if (!result) return resolve({ read: false, reason: "error", lines: [], chat: "", message: "La lecture de WhatsApp n'a pas fonctionné : réessayez." });
      const read = result.read === true;
      const lines = Array.isArray(result.lines) ? result.lines : typeof result.lines === "string" ? [result.lines] : [];
      resolve({
        read,
        verified: result.verified || "",
        lines: read ? lines.map((line) => String(line).slice(0, 500)).slice(0, 300) : [],
        chat: read ? cleanName(result.chat) : "",
        reason: result.reason || "",
        message: read ? "" : READ_REASONS[result.reason] || "La lecture de WhatsApp n'a pas fonctionné : réessayez.",
      });
    });
  });
}
const READ_REASONS = {
  ...REASONS,
  "not-found": "WhatsApp n'a pas répondu à temps (il démarrait ?) : réessayez.",
  focus: "WhatsApp n'est pas passé au premier plan : réessayez.",
  "not-verified": "La discussion de ce prospect n'a pas pu être vérifiée à l'écran (contact enregistré sous un autre nom ?) : aucun code lu.",
  layout: "La discussion est ouverte, mais l'écran de WhatsApp n'a pas été reconnu : réessayez.",
  busy: "WhatsApp n'était pas prêt : réessayez.",
};
const SEND_REASONS = {
  ...REASONS,
  focus: "Une autre fenêtre est passée devant WhatsApp : rien n'a été envoyé.",
  "not-verified": "Le bon contact n'a pas pu être vérifié dans WhatsApp : rien n'a été envoyé.",
  layout: "L'écran de WhatsApp n'a pas été reconnu : rien n'a été envoyé.",
  busy: "WhatsApp n'était pas prêt : rien n'a été envoyé.",
  "not-found": "WhatsApp n'a pas répondu à temps : rien n'a été envoyé.",
};

module.exports = { callWhatsApp, sendWhatsApp, readChat, cleanName, REASONS };
