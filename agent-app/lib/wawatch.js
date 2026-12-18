"use strict";
// WhatsApp Desktop, followed (wawatch.ps1): which prospect the agent has just written to, called or
// opened there, or on her phone, whose messages and calls WhatsApp Desktop shows too. That prospect
// comes to the top of the list, so that the status is changed without looking for anybody.
// This file reads what the script says (conversations, open one) and says what changed; server.js
// matches it with the prospects. What concerns nobody of the list is neither kept nor written anywhere.
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const Capture = require("./capture");

const MINUTE = 60 * 1000;
const PACE = Number(process.env.CMCG_AGENT_FOLLOW_PACE) || 1; // (the tests do not wait that long)
const READ_MS = 4 * 1000 * PACE;     // no unread mark any more: for that long, before the app believes it
const MISSED_MS = 15 * 1000 * PACE;  // an unread message the notifications did not bring: after that long
const OPEN_MS = 4 * 1000 * PACE;     // a conversation she stays on, not one she passes
const AGAIN_MS = 55 * 1000 * PACE;   // still on it: said again, so that « il y a … » stays true
const minuteOf = (ms) => Math.floor(ms / MINUTE) * MINUTE;

// ---------- What the script says ----------
const plain = (text) => String(text ?? "").replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").replace(/[\u00a0\u202f]/g, " ")
  .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660)).replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
// An emoji of a name is a picture of the page: its description begins with it.
const emojiOf = (text) => (String(text).match(/^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u200d\ufe0f\u20e3]|\p{Emoji_Modifier})+/u) || [""])[0];
const item = ([kind, text, x, y, w, h]) => ({ kind, text: plain(text), x, y, w, h, cx: x + w / 2, cy: y + h / 2 });
const words = (items) => items.map((one) => (one.kind === "I" ? emojiOf(one.text) : one.text)).join("").replace(/\s+/g, " ").trim();
const sameLine = (a, b) => Math.abs(a.cy - b.cy) <= Math.max(a.h, b.h) * 0.45;
const within = (one, box) => one.cx >= box.x - 2 && one.cx <= box.x + box.w + 2 && one.cy >= box.y - 2 && one.cy <= box.y + box.h + 2;

// "16:19", "4:19 PM", "٤:١٩ م" -> today at that minute, on the clock of this PC (WhatsApp shows that
// one). Any other word (« Hier », a day, a date): not today, 0.
function todayAt(label, nowMs) {
  const match = plain(label).trim().match(/^(\d{1,2})\s?[:.h]\s?(\d{2})(?:\s*([ap])\.?\s?m\.?|\s*([صم]))?$/i);
  if (!match) return 0;
  let hours = Number(match[1]);
  const half = (match[3] || { "ص": "a", "م": "p" }[match[4]] || "").toLowerCase();
  if (hours > 23 || Number(match[2]) > 59 || (half && (hours < 1 || hours > 12))) return 0;
  if (half) hours = (hours % 12) + (half === "p" ? 12 : 0);
  const day = new Date(nowMs);
  const at = day.setHours(hours, Number(match[2]), 0, 0);
  return at > nowMs + 5 * MINUTE ? 0 : at; // later than now: not a time of today
}
// One conversation of the list: its name (or number), its time, its unread messages, its first words.
function parseRow(row, nowMs) {
  const items = (Array.isArray(row?.n) ? row.n : []).map(item);
  const texts = items.filter((one) => one.kind === "T" || (one.kind === "I" && emojiOf(one.text)));
  if (!texts.length) return null;
  // The name and the time are in the same cell, the time last.
  const cell = items.find((one) => one.kind === "D" && texts.filter((text) => text.kind === "T" && within(text, one)).length >= 2);
  const title = cell ? texts.filter((one) => within(one, cell)) : [];
  let time = title.filter((one) => one.kind === "T").pop();
  if (!time) { // no such cell: the time is the first text that reads as one, the name is on its line
    time = texts.find((one) => one.kind === "T" && Capture.timeLabelToIso(one.text, nowMs));
    if (!time) return null;
    title.push(...texts.filter((one) => one !== time && sameLine(one, time)), time);
  }
  const name = words(title.filter((one) => one !== time)).slice(0, 80);
  if (!name) return null;
  // Under them, in the same column (the initials drawn in place of a picture are beside it).
  const from = Math.min(...title.map((one) => one.x)), to = Math.max(...title.map((one) => one.x + one.w));
  const others = texts.filter((one) => !title.includes(one) && one.cy > time.cy && one.cx >= from - 2 && one.cx <= to + 2);
  // The number of unread messages is under the time; the first words are on the other side.
  const badge = others.find((one) => one.kind === "T" && /^\d{1,3}\+?$/.test(one.text.trim()) && Math.abs(one.cx - time.cx) <= Math.max(time.w, 60));
  const phone = Capture.phoneTitle(name)?.phone || "";
  return { name: phone ? "" : name, phone, time: time.text.trim(), at: todayAt(time.text, nowMs), unread: badge ? parseInt(badge.text, 10) || 0 : 0, text: words(others.filter((one) => one !== badge)).slice(0, 200) };
}
// The open conversation: the first line after the large button of the top (which opens her card).
function parseTop(list) {
  const items = (Array.isArray(list) ? list : []).map(item);
  const large = items.findIndex((one) => one.kind === "B" && one.w >= 4 * Math.max(one.h, 1));
  if (large < 0) return null;
  const after = items.slice(large + 1);
  const stop = after.findIndex((one) => one.kind === "B");
  const texts = (stop < 0 ? after : after.slice(0, stop)).filter((one) => one.kind === "T" || (one.kind === "I" && emojiOf(one.text)));
  if (!texts.length) return null;
  const name = words(texts.filter((one) => sameLine(one, texts[0]))).slice(0, 80);
  const phone = Capture.phoneTitle(name)?.phone || "";
  return name ? { name: phone ? "" : name, phone } : null;
}
function parse(look, nowMs = Date.now()) {
  return {
    state: String(look?.s || ""), front: Number(look?.f) === 1, idle: Number(look?.i) || 0,
    open: parseTop(look?.h), rows: (Array.isArray(look?.r) ? look.r : []).map((row) => parseRow(row, nowMs)).filter(Boolean),
  };
}

// ---------- What changed ----------
// rows: the list of WhatsApp. known(row): { id, last, unreadSince } for a prospect of the app (the time of the
// last exchange it knows, and of her last unread message, 0 when none), or null.
// memory: a Map of the caller, kept from one look to the next.
// Gives [{ what, id, at, text }]:
//   exchange  a message or a call later than anything the app knows, with nothing left unread
//   missed    unread messages the notifications of Windows did not bring
//   read      what she wrote was read in WhatsApp (here or on the phone)
// The list shows minutes: in the minute of the last known exchange, nothing is new.
function changes(rows, known, memory, nowMs = Date.now()) {
  const out = [];
  for (const row of rows) {
    if (!row.at) continue;
    const lead = known(row);
    if (!lead) continue;
    let seen = memory.get(lead.id);
    if (!seen || seen.at !== row.at || seen.unread !== row.unread) { seen = { at: row.at, unread: row.unread, since: nowMs }; memory.set(lead.id, seen); }
    const held = nowMs - seen.since;
    const at = Math.min(nowMs, row.at + MINUTE - 1000);
    if (row.at > minuteOf(lead.last)) {
      if (!row.unread) out.push({ what: "exchange", id: lead.id, at });
      else if (held >= MISSED_MS) out.push({ what: "missed", id: lead.id, at, text: row.text });
    } else if (!row.unread && lead.unreadSince && row.at >= minuteOf(lead.unreadSince) && held >= READ_MS) out.push({ what: "read", id: lead.id, at });
  }
  return out;
}

// ---------- The script, kept running ----------
// onLook(look): each line it says. It is started again when it ends, less and less often while it keeps ending.
// Tests: CMCG_AGENT_FAKE_WAWATCH=<file> holds what the script would say last.
function follow({ onLook, log = () => {}, script = path.join(__dirname, "..", "wawatch.ps1"), env = process.env } = {}) {
  let child = null, timer = null, stopped = false, wait = 5000, startedAt = 0, said = "";
  const look = (text) => { let value = null; try { value = JSON.parse(text); } catch { /* half a line */ } if (value && !stopped) onLook(value); };
  const fake = env.CMCG_AGENT_FAKE_WAWATCH;
  if (fake) {
    timer = setInterval(() => { let text = ""; try { text = fs.readFileSync(fake, "utf8").trim(); } catch { /* nothing yet */ } if (text && text !== said) { said = text; look(text); } }, 40);
    timer.unref();
    return { stop() { stopped = true; clearInterval(timer); }, running: () => !stopped };
  }
  if (process.platform !== "win32") return { stop() {}, running: () => false };
  const again = () => {
    child = null;
    if (stopped) return;
    if (Date.now() - startedAt > 10 * MINUTE) wait = 5000;
    log(`whatsapp: the reader ended, started again in ${Math.round(wait / 1000)} s`);
    timer = setTimeout(start, wait); timer.unref();
    wait = Math.min(wait * 2, 10 * MINUTE);
  };
  function start() {
    startedAt = Date.now();
    let out = "";
    try { child = spawn("powershell.exe", ["-NoProfile", "-NoLogo", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", script], { env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] }); } catch { again(); return; }
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { out += chunk; for (let end = out.indexOf("\n"); end >= 0; end = out.indexOf("\n")) { const line = out.slice(0, end).trim(); out = out.slice(end + 1); if (line) look(line); } });
    child.stdin.on("error", () => { /* it is gone */ });
    let over = false;
    const gone = () => { if (!over) { over = true; again(); } };
    child.on("error", gone);
    child.on("exit", gone);
  }
  start();
  return {
    stop() { stopped = true; clearTimeout(timer); if (child) { try { child.stdin.end(); child.kill(); } catch { /* gone */ } } },
    running: () => Boolean(child),
  };
}

module.exports = { follow, parse, parseRow, parseTop, todayAt, changes, PACE, READ_MS, MISSED_MS, OPEN_MS, AGAIN_MS };
