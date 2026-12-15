"use strict";
// Built-in WhatsApp capture: grabs the WhatsApp window (app, or WhatsApp Web in
// a browser) through capture.ps1, even when it is behind other windows or
// minimized. The images stay in a temporary folder on this PC; call cleanup()
// once they are read.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const SCRIPT = path.join(__dirname, "..", "capture.ps1");

// The chat-list frame the agent drew once, in window pixels. The crop always runs
// to the bottom of the window, so only left, top and right matter.
function cleanArea(input) {
  const value = (key) => Math.round(Number(input?.[key]));
  const area = { left: value("left"), top: value("top"), right: value("right"), width: value("width"), height: value("height") };
  if (!Object.values(area).every(Number.isFinite)) return null;
  if (area.width < 200 || area.height < 200 || area.width > 12000 || area.height > 12000) return null;
  if (area.left < 0 || area.top < 0 || area.right > area.width || area.right - area.left < 120 || area.top > area.height - 120) return null;
  return area;
}

// OCR positions of an image read at scale x2 brought back to window pixels, so
// the chat-list reading keeps its usual distances.
function scaleOcr(ocr, scale) {
  const factor = Number(scale) > 1 ? Number(scale) : 1;
  if (factor === 1) return ocr;
  const down = (number) => Math.round(Number(number || 0) / factor);
  return {
    ...ocr,
    width: down(ocr.width), height: down(ocr.height),
    lines: (ocr.lines || []).map((line) => ({ ...line, x: down(line.x), y: down(line.y), w: down(line.w), h: down(line.h) })),
  };
}

const ERRORS = {
  "not-found": "WhatsApp n'est pas ouvert sur ce PC : ouvrez l'application WhatsApp (elle peut rester derrière), puis recommencez.",
  blank: "WhatsApp est ouvert mais son image est vide : affichez WhatsApp une seconde à l'écran, puis recommencez. Sinon : Windows + Maj + S puis Ctrl + V ici.",
};

function captureWindow({ area = null, full = false } = {}) {
  if (process.platform !== "win32") return Promise.reject(new Error("La capture de WhatsApp fonctionne sous Windows."));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-shot-"));
  const cleanup = () => fs.rm(dir, { recursive: true, force: true }, () => {});
  // CMCG_AGENT_CAPTURE_MATCH: tests use a fake window with its own title, never the agent's WhatsApp.
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-OutDir", dir,
    "-Match", process.env.CMCG_AGENT_CAPTURE_MATCH || "WhatsApp", "-Exclude", "CMCG Agent"];
  if (area) args.push("-Left", String(area.left), "-Top", String(area.top), "-Right", String(area.right));
  if (full || !area) args.push("-Full");
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", args, { timeout: 25000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      let result = null;
      try { result = JSON.parse(String(stdout).trim().split(/\r?\n/).pop()); } catch { /* reported below */ }
      if (!result) { cleanup(); return reject(new Error(`Capture de WhatsApp impossible${error ? ` (${error.killed ? "délai dépassé" : "PowerShell"})` : ""}. Utilisez Windows + Maj + S puis Ctrl + V ici.`)); }
      if (result.error) { cleanup(); return reject(new Error(ERRORS[result.error] || "Capture de WhatsApp impossible.")); }
      resolve({ ...result, cleanup });
    });
  });
}

const dataUrl = (file) => `data:image/png;base64,${fs.readFileSync(file).toString("base64")}`;

module.exports = { captureWindow, cleanArea, scaleOcr, dataUrl };
