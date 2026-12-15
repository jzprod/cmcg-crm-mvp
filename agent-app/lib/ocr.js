"use strict";
// Screenshot -> text with the OCR engine built into Windows (Windows.Media.Ocr),
// through PowerShell. Runs on the laptop: the image never leaves it and is deleted
// right after reading.
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");

const SCRIPT = path.join(__dirname, "..", "ocr.ps1");
const MAX_BYTES = 12 * 1024 * 1024;

function decodeImage(dataUrl) {
  const match = String(dataUrl || "").match(/^data:image\/(png|jpeg|jpg|bmp|gif);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) throw new Error("Image invalide : collez une capture d'écran (PNG ou JPEG).");
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length > MAX_BYTES) throw new Error("Image trop grande (12 Mo maximum).");
  return { bytes, ext: match[1] === "jpeg" ? "jpg" : match[1] };
}

// Reads an image file already on this PC (the caller deletes it).
function runOcrFile(file, { lang = "" } = {}) {
  if (process.platform !== "win32") return Promise.reject(new Error("La lecture des captures fonctionne sous Windows."));
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Path", file];
  if (lang) args.push("-Lang", lang);
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", args, { timeout: 30000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error && !stdout) return reject(new Error("Lecture de la capture impossible (OCR Windows)."));
      try {
        const result = JSON.parse(String(stdout).trim().split(/\r?\n/).pop());
        if (result.error === "no-ocr-language") return reject(new Error("Aucune langue OCR installée dans Windows (Paramètres > Heure et langue)."));
        resolve({ width: result.width, height: result.height, lang: result.lang, lines: Array.isArray(result.lines) ? result.lines : result.lines ? [result.lines] : [] });
      } catch { reject(new Error("Lecture de la capture impossible (réponse OCR illisible).")); }
    });
  });
}

function runOcr(dataUrl, options = {}) {
  if (process.platform !== "win32") return Promise.reject(new Error("La lecture des captures fonctionne sous Windows."));
  const { bytes, ext } = decodeImage(dataUrl);
  const file = path.join(os.tmpdir(), `cmcg-ocr-${crypto.randomBytes(6).toString("hex")}.${ext}`);
  fs.writeFileSync(file, bytes);
  return runOcrFile(file, options).finally(() => fs.rm(file, { force: true }, () => {}));
}

module.exports = { runOcr, runOcrFile, decodeImage };
