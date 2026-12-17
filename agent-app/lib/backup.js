"use strict";
// Backups outside the app, and putting prospects back.
// - Every hour the day's files are rewritten in Documents\CMCG Agent - Sauvegardes
//   (inside OneDrive when Documents is synced there): a .json that "Importer une
//   sauvegarde" reads back, and a .csv that opens in Excel. 60 days are kept.
// - merge() puts prospects back from such a file or from the CRM's copy. It never
//   deletes anything: what is missing is added, what is here is replaced only by a
//   newer version of itself.
const fs = require("fs");
const path = require("path");
const os = require("os");

const FOLDER = "CMCG Agent - Sauvegardes";
const KEEP_DAYS = 60;

function exportDir(env = process.env) {
  if (env.CMCG_AGENT_EXPORT_DIR) return env.CMCG_AGENT_EXPORT_DIR;
  const candidates = [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial]
    .filter(Boolean).map((root) => path.join(root, "Documents"));
  candidates.push(path.join(env.USERPROFILE || os.homedir(), "Documents"));
  const documents = candidates.find((dir) => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } }) || candidates[candidates.length - 1];
  return path.join(documents, FOLDER);
}

// The full backup (what « Importer une sauvegarde » reads), without password hashes.
function backupOf(state) {
  return { ...state, accounts: (state.accounts || []).map(({ salt, hash, ...account }) => account) };
}

function writeAtomic(file, text) {
  const temp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, file);
}

// Writes the day's .json and .csv, then removes the files older than KEEP_DAYS.
function writeDaily(state, { dir, day, csv }) {
  fs.mkdirSync(dir, { recursive: true });
  const json = path.join(dir, `cmcg-agent-${day}.json`);
  const sheet = path.join(dir, `cmcg-agent-prospects-${day}.csv`);
  writeAtomic(json, JSON.stringify({ ...backupOf(state), exportedAt: new Date().toISOString() }, null, 1));
  writeAtomic(sheet, csv);
  const days = new Set();
  fs.readdirSync(dir).forEach((name) => { const match = name.match(/^cmcg-agent-(?:prospects-)?(\d{4}-\d{2}-\d{2})\.(?:json|csv)$/); if (match) days.add(match[1]); });
  const old = [...days].sort().reverse().slice(KEEP_DAYS);
  old.forEach((oldDay) => ["json", "csv"].forEach((ext) => {
    const name = ext === "json" ? `cmcg-agent-${oldDay}.json` : `cmcg-agent-prospects-${oldDay}.csv`;
    try { fs.unlinkSync(path.join(dir, name)); } catch {}
  }));
  return { json, csv: sheet };
}

// A laptop backup ({crmLeads, deskTasks, deskAppointments}) or the CRM's answer
// ({leads, tasks, appointments}).
function rowsOf(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const leads = Array.isArray(data.crmLeads) ? data.crmLeads : Array.isArray(data.leads) ? data.leads : null;
  if (!leads) return null;
  const tasks = Array.isArray(data.deskTasks) ? data.deskTasks : Array.isArray(data.tasks) ? data.tasks : [];
  const appointments = Array.isArray(data.deskAppointments) ? data.deskAppointments : Array.isArray(data.appointments) ? data.appointments : [];
  return { leads, tasks, appointments };
}

const ID_RE = /^[\w-]{3,80}$/;
const plain = (value) => value && typeof value === "object" && !Array.isArray(value);
const stamp = (row) => String(row.updatedAt || row.createdAt || "");
// The CRM's marks on its copies: not part of the prospect.
function clean(row) {
  const copy = { ...row };
  ["origin", "laptopId", "syncedAt"].forEach((key) => delete copy[key]);
  return copy;
}

function merge(state, data) {
  const rows = rowsOf(data);
  if (!rows) { const error = new Error("Ce fichier n'est pas une sauvegarde CMCG Agent."); error.status = 400; throw error; }
  ["crmLeads", "deskTasks", "deskAppointments"].forEach((key) => { if (!Array.isArray(state[key])) state[key] = []; });
  const out = { leads: { added: 0, updated: 0, kept: 0 }, tasks: { added: 0, updated: 0, kept: 0 }, appointments: { added: 0, updated: 0, kept: 0 }, skipped: 0 };
  const removed = new Set((state.deskRemoved || []).map((item) => item?.id));
  const position = new Map(state.crmLeads.map((lead, index) => [lead.id, index]));
  rows.leads.forEach((raw) => {
    if (!plain(raw) || !ID_RE.test(String(raw.id || "")) || !/^\d{6,15}$/.test(String(raw.phone || "")) || removed.has(raw.id)) { out.skipped += 1; return; }
    const lead = { ...clean(raw), desk: true, demo: false };
    const index = position.get(lead.id);
    if (index === undefined) { position.set(lead.id, state.crmLeads.push(lead) - 1); out.leads.added += 1; return; }
    const here = state.crmLeads[index];
    if (stamp(lead) > stamp(here)) {
      state.crmLeads[index] = { ...lead, rev: Math.max(Number(here.rev) || 0, Number(lead.rev) || 0) + 1 };
      out.leads.updated += 1;
    } else out.leads.kept += 1;
  });
  const upsert = (list, incoming, counts) => {
    const at = new Map(list.map((row, index) => [row.id, index]));
    incoming.forEach((raw) => {
      if (!plain(raw) || !ID_RE.test(String(raw.id || "")) || !position.has(raw.leadId)) { out.skipped += 1; return; }
      const row = clean(raw);
      const index = at.get(row.id);
      if (index === undefined) { at.set(row.id, list.push(row) - 1); counts.added += 1; }
      else if (stamp(row) > stamp(list[index])) { list[index] = row; counts.updated += 1; }
      else counts.kept += 1;
    });
  };
  upsert(state.deskTasks, rows.tasks, out.tasks);
  // The agents' own quick messages (only in the PC's backups, not in the CRM).
  // The course list chosen on the lost PC, when this one has not chosen its own yet.
  if (Array.isArray(data.meta?.courses) && !Array.isArray(state.meta?.courses)) {
    const courses = data.meta.courses.filter((name) => typeof name === "string" && name.trim()).map((name) => name.trim().slice(0, 60)).slice(0, 40);
    if (courses.length) { state.meta = state.meta || {}; state.meta.courses = courses; }
  }
  if (Array.isArray(data.meta?.levels) && !Array.isArray(state.meta?.levels)) {
    const levels = data.meta.levels.filter((name) => typeof name === "string" && name.trim()).map((name) => name.trim().slice(0, 60)).slice(0, 40);
    if (levels.length) { state.meta = state.meta || {}; state.meta.levels = levels; }
  }
  if (Array.isArray(data.meta?.statuses) && !Array.isArray(state.meta?.statuses)) { state.meta = state.meta || {}; state.meta.statuses = data.meta.statuses.slice(0, 30); }
  if (Array.isArray(data.quickMessages)) {
    if (!Array.isArray(state.quickMessages)) state.quickMessages = [];
    const known = new Set(state.quickMessages.map((item) => item.id));
    data.quickMessages.forEach((item) => { if (plain(item) && /^qm_[a-f0-9]{12}$/.test(String(item.id || "")) && !known.has(item.id)) { state.quickMessages.push(item); known.add(item.id); } });
  }
  // The order each agent gave her messages, when this PC has none for her yet.
  if (plain(data.quickOrder)) {
    if (!plain(state.quickOrder)) state.quickOrder = {};
    Object.keys(data.quickOrder).forEach((agent) => {
      const ids = data.quickOrder[agent];
      if (agent === "__proto__" || !ID_RE.test(agent) || !Array.isArray(ids) || Array.isArray(state.quickOrder[agent])) return;
      state.quickOrder[agent] = [...new Set(ids.filter((id) => typeof id === "string" && /^[\w-]{1,80}$/.test(id)))].slice(0, 200);
    });
  }
  upsert(state.deskAppointments, rows.appointments, out.appointments);
  return out;
}

module.exports = { FOLDER, KEEP_DAYS, exportDir, backupOf, writeDaily, rowsOf, merge };
