"use strict";
// The centre's media folder on this PC ("CMCG Médias" in Documents by default):
// location photos, access video, brochure… The app lists whatever is in it, so
// adding a file is just dropping it there (or sharing the folder through Google
// Drive / OneDrive so every laptop has the same files). One click puts files on
// the Windows clipboard and opens the prospect's chat: the agent pastes them
// (Ctrl+V) and presses Send herself. Nothing is sent automatically.
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile, execFileSync } = require("child_process");

const TYPES = {
  mp4: "video", mov: "video", m4v: "video", "3gp": "video", jpg: "image", jpeg: "image", png: "image", webp: "image", pdf: "doc",
  mp3: "audio", m4a: "audio", ogg: "audio", opus: "audio", wav: "audio", aac: "audio", // a recorded voice message
};
const MAX_LISTED = 40;
const MAX_BYTES = 100 * 1024 * 1024; // about WhatsApp's own limit for videos
const FOLDER_NAME = "CMCG Médias";

class MediaError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function extOf(name) {
  const ext = path.extname(String(name || "")).slice(1).toLowerCase();
  return Object.prototype.hasOwnProperty.call(TYPES, ext) ? ext : "";
}
const idOf = (name) => `m_${crypto.createHash("sha1").update(String(name).toLowerCase()).digest("hex").slice(0, 10)}`;

// Documents (also when Windows moved it to OneDrive), then "CMCG Médias".
function defaultFolder() {
  if (process.env.CMCG_AGENT_MEDIA_DIR) return process.env.CMCG_AGENT_MEDIA_DIR;
  let documents = "";
  if (process.platform === "win32") {
    try {
      documents = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[Environment]::GetFolderPath('MyDocuments')"], { timeout: 8000, windowsHide: true, encoding: "utf8" }).trim();
    } catch { /* fall back below */ }
  }
  return path.join(documents || path.join(os.homedir(), "Documents"), FOLDER_NAME);
}

function ensureFolder(dir) {
  const folder = path.resolve(String(dir || ""));
  if (!path.isAbsolute(String(dir || ""))) throw new MediaError(400, "Indiquez le chemin complet du dossier (ex. C:\\Users\\…\\CMCG Médias).");
  try { fs.mkdirSync(folder, { recursive: true }); } catch { throw new MediaError(400, "Ce dossier ne peut pas être créé ou ouvert."); }
  if (!fs.statSync(folder).isDirectory()) throw new MediaError(400, "Ce chemin n'est pas un dossier.");
  return folder;
}

// The files of the folder (not its sub-folders), in name order.
function list(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((entry) => entry.isFile() && extOf(entry.name) && !entry.name.startsWith("~$"))
    .map((entry) => {
      let size = 0;
      try { size = fs.statSync(path.join(dir, entry.name)).size; } catch { /* removed meanwhile */ }
      const ext = extOf(entry.name);
      return { id: idOf(entry.name), name: entry.name, label: path.basename(entry.name, path.extname(entry.name)).replace(/[_]+/g, " ").trim(), kind: TYPES[ext], ext, size, tooBig: size > MAX_BYTES };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "fr", { sensitivity: "base" }))
    .slice(0, MAX_LISTED);
}
// Only names read from the folder are used, never a path sent by the page.
function resolve(dir, ids) {
  const files = list(dir);
  return (Array.isArray(ids) ? ids : [ids]).slice(0, 10).map((id) => {
    const item = files.find((file) => file.id === id);
    if (!item) throw new MediaError(404, "Fichier introuvable dans le dossier des médias.");
    return { ...item, path: path.join(dir, item.name) };
  });
}

const safeName = (name) => String(name || "").replace(/[\u0000-\u001f\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

// Copies an uploaded file (raw body) into the folder, keeping its name.
function addFromRequest(dir, req, { name }) {
  const ext = extOf(name);
  if (!ext) return Promise.reject(new MediaError(400, "Type de fichier non accepté : vidéo (mp4, mov), image (jpg, png) ou PDF."));
  const declared = Number(req.headers["content-length"] || 0);
  if (declared > MAX_BYTES) return Promise.reject(new MediaError(413, "Fichier trop lourd (100 Mo maximum)."));
  const stem = safeName(path.basename(String(name), path.extname(String(name)))) || "fichier";
  let fileName = `${stem}.${ext}`;
  for (let index = 2; fs.existsSync(path.join(dir, fileName)) && index < 100; index += 1) fileName = `${stem} (${index}).${ext}`;
  const target = path.join(dir, fileName);
  const partial = `${target}.part`;
  return new Promise((resolvePromise, reject) => {
    const out = fs.createWriteStream(partial);
    let size = 0;
    let failed = null;
    const fail = (error) => {
      if (failed) return;
      failed = error;
      out.destroy();
      req.unpipe(out);
      fs.rm(partial, { force: true }, () => reject(error));
    };
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BYTES) { fail(new MediaError(413, "Fichier trop lourd (100 Mo maximum).")); req.resume(); }
    });
    req.on("error", fail);
    out.on("error", fail);
    out.on("finish", () => {
      if (failed) return;
      if (!size) { fs.rm(partial, { force: true }, () => reject(new MediaError(400, "Fichier vide."))); return; }
      fs.renameSync(partial, target);
      resolvePromise(list(dir).find((item) => item.name === fileName));
    });
    req.pipe(out);
  });
}

function remove(dir, id) {
  const [item] = resolve(dir, [id]);
  fs.rmSync(item.path, { force: true });
  return item;
}

// Windows clipboard as files (like Copy in the Explorer). The paths go through
// an environment variable, never into the command text ("|" cannot be in a path).
function toClipboard(dir, ids) {
  let items;
  try { items = resolve(dir, ids); } catch (error) { return Promise.reject(error); }
  if (!items.length) return Promise.reject(new MediaError(400, "Aucun fichier choisi."));
  const big = items.find((item) => item.tooBig);
  if (big) return Promise.reject(new MediaError(413, `« ${big.name} » dépasse 100 Mo : WhatsApp le refusera.`));
  const paths = items.map((item) => item.path);
  if (process.env.CMCG_AGENT_FAKE_CLIPBOARD) {
    fs.writeFileSync(process.env.CMCG_AGENT_FAKE_CLIPBOARD, paths.join("\n"));
    return Promise.resolve(items.map(({ path: _path, ...item }) => item));
  }
  if (process.platform !== "win32") return Promise.reject(new MediaError(501, "Copie de fichiers disponible sous Windows."));
  return new Promise((resolvePromise, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", "Set-Clipboard -LiteralPath ($env:CMCG_FILES -split '\\|')"],
      { env: { ...process.env, CMCG_FILES: paths.join("|") }, timeout: 15000, windowsHide: true }, (error) => {
        if (error) return reject(new MediaError(500, "Les fichiers n'ont pas pu être copiés : réessayez."));
        resolvePromise(items.map(({ path: _path, ...item }) => item));
      });
  });
}

// ---- The location video -------------------------------------------------------------
// One video file of this PC, linked once by its full path (⚙ > Location video). The
// message component « Vidéo de localisation » sends that file through WhatsApp on this
// PC: nothing is picked in the phone's gallery, and the page never names a path to send.
const VIDEO_EXTS = Object.keys(TYPES).filter((ext) => TYPES[ext] === "video");
// The path typed or chosen in ⚙ (settings page, in English): the full path kept, "" to unlink.
function linkVideo(file) {
  const raw = String(file || "").trim().replace(/^"+|"+$/g, "").trim(); // « Copy as path » adds quotes
  if (!raw) return "";
  if (!path.isAbsolute(raw)) throw new MediaError(400, "Give the full path of the video (e.g. C:\\Users\\…\\Videos\\acces-centre.mp4).");
  const full = path.resolve(raw);
  let stat = null;
  try { stat = fs.statSync(full); } catch { /* refused below */ }
  if (!stat || !stat.isFile()) throw new MediaError(400, "This file does not exist on this PC.");
  if (TYPES[extOf(full)] !== "video") throw new MediaError(400, `Not a video file: choose a ${VIDEO_EXTS.join(", ")} file.`);
  if (stat.size > MAX_BYTES) throw new MediaError(413, "This video is larger than 100 MB: WhatsApp would refuse it.");
  return full;
}
// What the screens show: null when nothing is linked.
function videoInfo(file) {
  if (!file) return null;
  let size = 0;
  let missing = false;
  try { const stat = fs.statSync(file); if (stat.isFile()) size = stat.size; else missing = true; } catch { missing = true; }
  return { path: file, name: path.basename(file), size, missing, tooBig: size > MAX_BYTES };
}
// At the moment of sending (agents' screens, in French): the file, or why it cannot leave.
function videoToSend(file) {
  const info = videoInfo(file);
  if (!info) throw new MediaError(409, "La vidéo de localisation n'est reliée à aucun fichier sur ce PC : ⚙ > Location video. Rien n'a été envoyé.");
  if (info.missing) throw new MediaError(409, `La vidéo de localisation est introuvable sur ce PC (« ${info.name} » déplacé ou supprimé) : ⚙ > Location video. Rien n'a été envoyé.`);
  if (info.tooBig) throw new MediaError(413, `« ${info.name} » dépasse 100 Mo : WhatsApp le refusera. Rien n'a été envoyé.`);
  return info;
}
// Windows' own « Open » window, on this PC's screen: the chosen path, or "" when closed.
// An invisible window kept on top owns it, so it does not open behind the browser.
const PICKER = [
  "Add-Type -AssemblyName System.Windows.Forms",
  "[System.Windows.Forms.Application]::EnableVisualStyles()",
  "$owner = New-Object System.Windows.Forms.Form",
  "$owner.TopMost = $true; $owner.ShowInTaskbar = $false; $owner.FormBorderStyle = 'None'; $owner.Opacity = 0; $owner.Width = 1; $owner.Height = 1; $owner.StartPosition = 'CenterScreen'",
  "$owner.Show(); $owner.Activate()",
  "$dialog = New-Object System.Windows.Forms.OpenFileDialog",
  "$dialog.Title = $env:CMCG_PICK_TITLE",
  "$dialog.Filter = $env:CMCG_PICK_FILTER",
  "if ($env:CMCG_PICK_DIR -and (Test-Path -LiteralPath $env:CMCG_PICK_DIR)) { $dialog.InitialDirectory = $env:CMCG_PICK_DIR }",
  "$answer = $dialog.ShowDialog($owner)",
  "$owner.Close()",
  "if ($answer -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::Out.Write($dialog.FileName) }",
].join("; ");
let picking = false;
function pickFile({ startDir = "", title = "CMCG Agent", label = "Files", exts = [] } = {}) {
  if (process.env.CMCG_AGENT_FAKE_PICK !== undefined) return Promise.resolve(process.env.CMCG_AGENT_FAKE_PICK); // tests: the path "chosen"
  if (process.platform !== "win32") return Promise.reject(new MediaError(501, "The file window works on Windows: paste the path instead."));
  if (picking) return Promise.reject(new MediaError(409, "The file window is already open on this PC (look behind the other windows)."));
  picking = true;
  const pattern = exts.map((ext) => `*.${ext}`).join(";");
  return new Promise((resolvePromise, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-STA", "-Command", PICKER],
      { env: { ...process.env, CMCG_PICK_DIR: String(startDir || ""), CMCG_PICK_TITLE: title, CMCG_PICK_FILTER: `${label} (${pattern})|${pattern}` }, timeout: 300000, windowsHide: true, encoding: "utf8" }, (error, stdout) => {
        picking = false;
        if (error) return reject(new MediaError(500, "The file window could not be opened: paste the path instead."));
        resolvePromise(String(stdout || "").trim());
      });
  });
}
const pickVideo = (startDir) => pickFile({ startDir, title: "CMCG Agent - choose the location video", label: "Videos", exts: VIDEO_EXTS });

function openFolder(dir) {
  if (process.env.CMCG_AGENT_FAKE_CLIPBOARD || process.platform !== "win32") return;
  execFile("explorer.exe", [dir], { windowsHide: false }, () => {}); // explorer exits with 1 even on success
}

module.exports = { TYPES, MAX_BYTES, FOLDER_NAME, MediaError, extOf, defaultFolder, ensureFolder, list, resolve, addFromRequest, remove, toClipboard, openFolder, VIDEO_EXTS, linkVideo, videoInfo, videoToSend, pickFile, pickVideo };
