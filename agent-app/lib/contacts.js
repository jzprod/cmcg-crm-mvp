// Phone contacts file (.vcf from the phone, or a CSV from Google Contacts / Outlook):
// used only to find the number of contacts that WhatsApp shows by their saved name.
// Read in memory on this PC; only the numbers of the names asked for are returned,
// nothing of the file is kept.
"use strict";

// "Saïda B. 🌸" -> "saida b": accents, emojis and punctuation do not count.
function foldName(text) {
  return String(text || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[…]|\.{3,}$/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Moroccan mobiles first (06 / 07 / +212 6 / +212 7), then any other number.
function phoneRank(raw) {
  const digits = String(raw || "").replace(/[^\d+]/g, "");
  if (/^(?:\+?212|00212)[67]\d{8}$/.test(digits) || /^0[67]\d{8}$/.test(digits)) return 0;
  return digits.replace(/\D/g, "").length >= 9 ? 1 : 9;
}
function bestPhone(list) {
  const phones = [...new Set(list.map((item) => String(item || "").trim()).filter(Boolean))];
  phones.sort((a, b) => phoneRank(a) - phoneRank(b));
  return phones.length && phoneRank(phones[0]) < 9 ? phones[0] : "";
}

function parseVcf(text) {
  // Folded lines (RFC 6350): a line starting with a space continues the previous one.
  const lines = String(text).replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const out = [];
  let card = null;
  const value = (line) => line.slice(line.indexOf(":") + 1).trim();
  const decodeQp = (line, raw) => (/QUOTED-PRINTABLE/i.test(line.slice(0, line.indexOf(":")))
    ? decodeURIComponent(raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, "%$1").replace(/%(?![0-9A-F]{2})/gi, "%25"))
    : raw);
  for (const line of lines) {
    const head = line.slice(0, line.indexOf(":")).toUpperCase();
    if (/^BEGIN:VCARD/i.test(line)) card = { names: [], phones: [] };
    else if (/^END:VCARD/i.test(line)) { if (card) out.push(card); card = null; }
    else if (!card) continue;
    else if (/^(?:ITEM\d+\.)?FN\b/.test(head)) { try { card.names.unshift(decodeQp(line, value(line))); } catch { card.names.unshift(value(line)); } }
    else if (/^(?:ITEM\d+\.)?N\b/.test(head)) {
      let raw = value(line);
      try { raw = decodeQp(line, raw); } catch {}
      const [family = "", given = "", middle = ""] = raw.split(";");
      const full = [given, middle, family].filter(Boolean).join(" ").trim();
      if (full) card.names.push(full);
    } else if (/^(?:ITEM\d+\.)?TEL\b/.test(head)) card.phones.push(value(line).replace(/^tel:/i, ""));
  }
  return out.map((item) => ({ name: item.names[0] || "", phone: bestPhone(item.phones) })).filter((item) => item.name && item.phone);
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const src = String(text).replace(/^﻿/, "");
  const sep = (src.split("\n")[0].match(/;/g) || []).length > (src.split("\n")[0].match(/,/g) || []).length ? ";" : ",";
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((item) => item.some((value) => value.trim()));
}
function parseCsv(text) {
  const rows = parseCsvRows(text);
  if (rows.length < 2) return [];
  const head = rows[0].map((item) => item.trim().toLowerCase());
  const col = (...names) => head.findIndex((item) => names.includes(item));
  const nameCol = col("name", "nom", "display name", "full name", "nom complet");
  const first = col("first name", "given name", "prénom", "prenom");
  const middle = col("middle name", "additional name", "deuxième prénom");
  const last = col("last name", "family name", "nom de famille");
  const phoneCols = head.map((item, index) => (/(phone|téléphone|telephone|mobile|portable|gsm)/.test(item) && !/(type|label|libellé)/.test(item) ? index : -1)).filter((index) => index >= 0);
  if (!phoneCols.length) return [];
  return rows.slice(1).map((row) => {
    const cell = (index) => (index >= 0 ? String(row[index] || "").trim() : "");
    const name = cell(nameCol) || [cell(first), cell(middle), cell(last)].filter(Boolean).join(" ");
    // Google puts several numbers in one cell: "+212 6… ::: 06…".
    const phones = phoneCols.flatMap((index) => cell(index).split(/\s*:::\s*|\s*;\s*/));
    return { name, phone: bestPhone(phones) };
  }).filter((item) => item.name && item.phone);
}

function parseContacts(text) {
  const src = String(text || "");
  return /BEGIN:VCARD/i.test(src) ? parseVcf(src) : parseCsv(src);
}

// Names read on the WhatsApp screen -> numbers. Exact name first; a name cut by
// WhatsApp ("Fatima Zahra Ben…") matches the one contact that starts with it.
// Two contacts with the same name: not guessed.
function matchNames(contacts, names) {
  const byName = new Map();
  contacts.forEach((item) => {
    const key = foldName(item.name);
    if (!key) return;
    if (!byName.has(key)) byName.set(key, new Set());
    byName.get(key).add(item.phone);
  });
  const keys = [...byName.keys()];
  const matches = {};
  const ambiguous = [];
  const missing = [];
  [...new Set(names.map((item) => String(item || "").trim()).filter(Boolean))].forEach((name) => {
    const key = foldName(name);
    let phones = byName.get(key);
    if (!phones && key.length >= 4) {
      const starts = keys.filter((item) => item.startsWith(key));
      if (starts.length === 1) phones = byName.get(starts[0]);
      else if (starts.length > 1) { ambiguous.push(name); return; }
    }
    if (!phones) { missing.push(name); return; }
    if (phones.size > 1) { ambiguous.push(name); return; }
    matches[name] = [...phones][0];
  });
  return { matches, ambiguous, missing };
}

module.exports = { foldName, parseVcf, parseCsv, parseContacts, matchNames };
