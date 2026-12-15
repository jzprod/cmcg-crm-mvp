"use strict";
// Local storage on the agent's laptop (%LOCALAPPDATA%\CMCG-Agent). Prospects never
// leave this folder. Writes are atomic (temp file + rename) and backups are kept:
// one per hour for 48 hours and one per day for 30 days.
const fs = require("fs");
const path = require("path");

function homeDir() {
  if (process.env.CMCG_AGENT_HOME) return process.env.CMCG_AGENT_HOME;
  const base = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || process.env.HOME || ".", "AppData", "Local");
  return path.join(base, "CMCG-Agent");
}

function createStore(dir = homeDir()) {
  const dataDir = path.join(dir, "data");
  const backupDir = path.join(dir, "backups");
  const dataFile = path.join(dataDir, "agent-data.json");
  const configFile = path.join(dir, "config.json");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });

  const readJson = (file, fallback) => {
    try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) {
      if (error.code === "ENOENT") return fallback;
      // A damaged file is kept aside, never overwritten silently.
      const aside = `${file}.damaged-${Date.now()}`;
      try { fs.copyFileSync(file, aside); } catch {}
      throw new Error(`Fichier illisible (${path.basename(file)}), copie gardée : ${path.basename(aside)}`);
    }
  };
  const writeJson = (file, value) => {
    const temp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(temp, JSON.stringify(value));
    fs.renameSync(temp, file);
  };
  const stamp = (date) => date.toISOString().replace(/[:.]/g, "-");

  function backup(nowMs = Date.now()) {
    if (!fs.existsSync(dataFile)) return;
    const now = new Date(nowMs);
    const hourly = path.join(backupDir, `hour-${stamp(now).slice(0, 13)}.json`);
    const daily = path.join(backupDir, `day-${stamp(now).slice(0, 10)}.json`);
    if (!fs.existsSync(hourly)) fs.copyFileSync(dataFile, hourly);
    if (!fs.existsSync(daily)) fs.copyFileSync(dataFile, daily);
    const files = fs.readdirSync(backupDir).sort().reverse();
    files.filter((name) => name.startsWith("hour-")).slice(48).forEach((name) => fs.rmSync(path.join(backupDir, name), { force: true }));
    files.filter((name) => name.startsWith("day-")).slice(30).forEach((name) => fs.rmSync(path.join(backupDir, name), { force: true }));
  }

  return {
    dir, dataFile, backupDir,
    readData: () => readJson(dataFile, null),
    writeData(state) { backup(); writeJson(dataFile, state); },
    readConfig: () => readJson(configFile, {}),
    writeConfig: (config) => writeJson(configFile, config),
    backup,
  };
}

module.exports = { createStore, homeDir };
