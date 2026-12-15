"use strict";
// Reading WhatsApp without the API: phone numbers, ad tracking codes, Windows
// notification payloads and WhatsApp chat-list screenshots (OCR lines).
// Pure functions: no file, network or clock access except through arguments.
const Desk = require("../../desk");

// ---------- Phone numbers ----------
// OCR confuses a few letters and digits inside numbers: fix them only in tokens
// that already look like a phone number.
const OCR_DIGIT = { O: "0", o: "0", D: "0", Q: "0", I: "1", l: "1", "|": "1", "!": "1", i: "1", S: "5", s: "5", B: "8", Z: "2", z: "2", G: "6", b: "6", g: "9", q: "9" };
const PHONE_CHUNK_RE = /(?:\+|00)?[\dOoDQIl|!iSsBZzGbgq][\dOoDQIl|!iSsBZzGbgq\s().\-‑]{6,22}[\dOoDQIl|!iSsBZzGbgq]/g;

function fixOcrDigits(text) {
  return String(text).replace(PHONE_CHUNK_RE, (chunk) => {
    // The end of a word before the number ("Tel 06…") or a short word after it
    // ("06… ou 07…") is not part of it.
    const head = (chunk.match(/^[^\d\s().\-‑+]{1,3}\s+/) || [""])[0];
    const tail = (chunk.slice(head.length).match(/\s+[^\d\s().\-‑+]{1,3}$/) || [""])[0];
    const core = chunk.slice(head.length, chunk.length - tail.length);
    const digits = (core.match(/\d/g) || []).length;
    const letters = core.replace(/[\d\s().\-‑+]/g, "").length;
    // Mostly digits (a real number with one or two misread characters).
    if (digits >= 7 && letters <= 2) return head + core.replace(/[OoDQIl|!iSsBZzGbgq]/g, (char) => OCR_DIGIT[char] || char) + tail;
    return chunk;
  });
}
// Every phone-looking chunk in a text, normalised the same way as the Desk.
function phonesIn(text, { ocr = false } = {}) {
  const source = ocr ? fixOcrDigits(text) : String(text || "");
  const found = [];
  for (const match of source.matchAll(/(?:\+|00)?\d[\d\s().\-‑]{6,20}\d/g)) {
    const raw = match[0].trim();
    const digits = raw.replace(/\D/g, "");
    if (digits.length < 9 || digits.length > 15) continue;
    const check = Desk.phoneCheck(raw);
    if (check.error) continue;
    if (!found.some((item) => item.phone === check.phone)) found.push({ raw, phone: check.phone, warning: check.warning || "" });
  }
  return found;
}
// A title made only of a phone number (an unsaved contact in WhatsApp).
function phoneTitle(text, { ocr = false } = {}) {
  const source = (ocr ? fixOcrDigits(text) : String(text || "")).replace(/[‎‏‪-‮]/g, "").trim();
  const withoutName = source.replace(/\s*[(~].*$/, "").trim(); // "+212 6… (~Sara)" or "+212 6… ~Sara"
  if (!/^[+\d][\d\s().\-‑]+$/.test(withoutName)) return null;
  return phonesIn(withoutName)[0] || null;
}

// ---------- Ad tracking codes (A7, B3, …) ----------
const CODE_TOKEN_RE = /(?:^|[^A-Z0-9])([A-Z0-9]{2,4})(?=$|[^A-Z0-9])/g;
const TO_LETTER = { 0: ["O"], 1: ["I", "L"], 2: ["Z"], 5: ["S"], 6: ["G"], 8: ["B"] };
const TO_DIGIT = { O: "0", I: "1", L: "1", Z: "2", S: "5", G: "6", B: "8" };
function variants(token) {
  let out = [""];
  for (const char of token) {
    const options = new Set([char, ...(TO_LETTER[char] || []), ...(TO_DIGIT[char] ? [TO_DIGIT[char]] : [])]);
    out = out.flatMap((prefix) => [...options].map((option) => prefix + option));
    if (out.length > 200) break;
  }
  return out;
}
const knownSet = (codes) => (codes instanceof Set ? codes : new Set((codes || []).map((item) => String(item.code || item).toUpperCase())));

// "Ref: A7" (or "Réf : A7", "REF:A7"…), the reference written in the ad's welcome
// message: the first word after it is the ad's code, known by the CRM or not. Read on
// a screenshot, the colon may come out as a semicolon, and a look-alike of a known
// code (8/B, 0/O…) is taken when exactly one matches. A word cut by the preview
// ("Ref: A…") is not a code unless it is a known one.
const REF_RE = /(?:^|[^\p{L}\p{N}])r[ée]f(?:[ée]rence)?\s*[:：;]\s*([a-z0-9]{2,12})(?![\p{L}\p{N}])/iu;
function refCode(text, codes, { ocr = false } = {}) {
  const source = String(text || "");
  const match = source.match(REF_RE);
  if (!match) return "";
  const word = match[1].toUpperCase();
  const known = knownSet(codes);
  if (known.has(word)) return word;
  if (/^\s*(?:…|\.{2,})/.test(source.slice(match.index + match[0].length))) return "";
  if (ocr && word.length <= 4) {
    const hits = [...new Set(variants(word).filter((option) => known.has(option)))];
    if (hits.length === 1) return hits[0];
  }
  return word;
}

// The ad code of a message: its "Ref:" first. Otherwise the first known code: exact
// match anywhere; with OCR, look-alike characters (8/B, 0/O, 1/I, 5/S…) are tried
// only in the first words, where the pre-filled message puts the code, and only when
// exactly one known code matches.
function extractCode(text, codes, { ocr = false } = {}) {
  const known = knownSet(codes);
  const ref = refCode(text, known, { ocr });
  if (ref) return ref;
  if (!known.size) return "";
  const upper = String(text || "").toUpperCase().replace(/[’']/g, " ");
  const tokens = [...upper.matchAll(CODE_TOKEN_RE)].map((match) => match[1]);
  const exact = tokens.find((token) => known.has(token) && /[A-Z]/.test(token) && /\d/.test(token));
  if (exact) return exact;
  if (!ocr) return "";
  const early = upper.split(/\s+/).slice(0, 6).join(" ");
  for (const token of [...early.matchAll(CODE_TOKEN_RE)].map((match) => match[1])) {
    if (!/\d/.test(token) || token.length > 3) continue;
    const hits = [...new Set(variants(token).filter((option) => known.has(option)))];
    if (hits.length === 1) return hits[0];
  }
  return "";
}

// ---------- Windows notifications (toast XML) ----------
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (text) => String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, code) => {
  if (code[0] === "#") { const value = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10); return Number.isFinite(value) ? String.fromCodePoint(value) : all; }
  return ENTITIES[code.toLowerCase()] ?? all;
});
function parseToast(xml) {
  const text = String(xml || "");
  const texts = [];
  let attribution = "";
  for (const match of text.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const value = decode(match[2].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).trim();
    if (/placement\s*=\s*"attribution"/i.test(match[1])) attribution = value;
    else if (value) texts.push(value);
  }
  const launch = decode((text.match(/<toast\b[^>]*\blaunch\s*=\s*"([^"]*)"/i) || [])[1] || "");
  return { texts, attribution, launch };
}
const BROWSER_APP_RE = /msedge|chrome|brave|firefox|opera/i;
// WhatsApp Desktop has its own app id. WhatsApp Web shows through the browser: the
// toast's site label (attribution) or its launch link names web.whatsapp.com.
// A mere mention of the site inside another site's message does not count.
function isWhatsappToast(app, xml) {
  if (/whatsapp/i.test(String(app || ""))) return true;
  if (!BROWSER_APP_RE.test(String(app || ""))) return false;
  const { attribution, launch } = parseToast(xml);
  return /(^|\/\/|\.)web\.whatsapp\.com\b/i.test(attribution) || /^https?:\/\/web\.whatsapp\.com\b/i.test(launch);
}
// One incoming WhatsApp message from a notification, or null (not WhatsApp, a
// group, a summary such as "3 nouveaux messages"…). phone is null for a saved
// contact (the title is the contact's name).
function whatsappFromToast(app, xml) {
  if (!isWhatsappToast(app, xml)) return null;
  const { texts, attribution, launch } = parseToast(xml);
  if (!texts.length) return null;
  const title = texts[0];
  const body = texts.slice(1).join(" ").trim();
  const whole = `${launch} ${xml}`;
  if (/@g\.us/.test(whole)) return null; // group chat
  const jid = (whole.match(/(\d{8,15})@(?:s\.whatsapp\.net|c\.us)/) || [])[1] || "";
  const fromTitle = phoneTitle(title);
  const phone = fromTitle?.phone || (jid ? Desk.phoneCheck(jid).phone || null : null);
  if (!phone && /^\d+\s+(nouveaux|new|messages?)/i.test(title)) return null;
  return { phone: phone || null, title: phone ? "" : title.slice(0, 80), body: body.slice(0, 500), browser: Boolean(attribution) || BROWSER_APP_RE.test(String(app || "")) };
}

// ---------- WhatsApp chat list (OCR of a screenshot) ----------
const TIME_RE = /^(?:\d{1,2}\s?[:.h]\s?\d{2}|\d{3,4}|hier|yesterday|aujourd'?hui|today|lun\.?|mar\.?|mer\.?|jeu\.?|ven\.?|sam\.?|dim\.?|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|mon|tue|wed|thu|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}\/\d{1,2}\/\d{2,4})$/i;
const UI_WORDS = new Set(["discussions", "chats", "rechercher", "search", "toutes", "all", "non lues", "unread", "favoris", "favorites", "groupes", "groups", "archivées", "archived", "whatsapp", "whatsapp business", "nouvelle discussion", "new chat", "statut", "status", "communautés", "communities", "appels", "calls", "listes", "lists"]);
const WEEKDAYS = { dim: 0, sun: 0, dimanche: 0, sunday: 0, lun: 1, mon: 1, lundi: 1, monday: 1, mar: 2, tue: 2, mardi: 2, tuesday: 2, mer: 3, wed: 3, mercredi: 3, wednesday: 3, jeu: 4, thu: 4, jeudi: 4, thursday: 4, ven: 5, fri: 5, vendredi: 5, friday: 5, sam: 6, sat: 6, samedi: 6, saturday: 6 };

// "11:42" / "1142" / "Hier" / "lun." / "08/12/2026" -> { receivedAt (UTC ISO), approx }.
function timeLabelToIso(label, nowMs) {
  const text = String(label || "").trim().toLowerCase().replace(/\.$/, "");
  const today = Desk.casaDay(nowMs);
  const at = (day, hhmm) => Desk.casaToUtc(`${day}T${hhmm}`);
  let match = text.match(/^(\d{1,2})\s?[:.h]\s?(\d{2})$/) || text.match(/^(\d{1,2})(\d{2})$/);
  if (match) {
    const hh = Number(match[1]), mm = Number(match[2]);
    if (hh > 23 || mm > 59) return null;
    const hhmm = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    let iso = at(today, hhmm);
    if (iso && Date.parse(iso) > nowMs + 5 * 60 * 1000) iso = at(Desk.addDays(today, -1), hhmm);
    return iso ? { receivedAt: iso, approx: false } : null;
  }
  if (/^(hier|yesterday)$/.test(text)) return { receivedAt: at(Desk.addDays(today, -1), "12:00"), approx: true };
  if (/^(aujourd'?hui|today)$/.test(text)) return { receivedAt: new Date(nowMs).toISOString(), approx: true };
  if (text in WEEKDAYS) {
    const current = new Date(`${today}T12:00:00Z`).getUTCDay();
    let back = (current - WEEKDAYS[text] + 7) % 7;
    if (back === 0) back = 7;
    return { receivedAt: at(Desk.addDays(today, -back), "12:00"), approx: true };
  }
  match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (match) {
    const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
    const day = `${year}-${String(match[2]).padStart(2, "0")}-${String(match[1]).padStart(2, "0")}`;
    const iso = at(day, "12:00");
    return iso && Date.parse(iso) <= nowMs ? { receivedAt: iso, approx: true } : null;
  }
  return null;
}

// Turns OCR lines of a chat-list screenshot into one candidate per chat:
// title (phone number or saved name) + the preview line under it + its time.
function parseChatList(ocr, codes, nowMs = Date.now()) {
  const width = Number(ocr?.width) || 1000;
  const lines = (Array.isArray(ocr?.lines) ? ocr.lines : [])
    .map((line) => ({ text: String(line.text || "").trim(), x: Number(line.x) || 0, y: Number(line.y) || 0, w: Number(line.w) || 0, h: Math.max(8, Number(line.h) || 12) }))
    .filter((line) => line.text);
  const isTime = (line) => TIME_RE.test(line.text) && line.x > width * 0.5;
  const times = lines.filter(isTime);
  const rows = lines.filter((line) => !isTime(line)).sort((a, b) => a.y - b.y || a.x - b.x);
  const timeOnRow = (line) => times.find((time) => time.x > line.x + line.w * 0.5 && Math.abs((time.y + time.h / 2) - (line.y + line.h / 2)) <= Math.max(line.h, time.h) * 0.9);
  const candidates = [];
  for (let index = 0; index < rows.length; index += 1) {
    const line = rows[index];
    const time = timeOnRow(line);
    const phone = phoneTitle(line.text, { ocr: true });
    if (!time && !phone) continue;
    if (!phone && UI_WORDS.has(line.text.toLowerCase().replace(/\s+\d+$/, ""))) continue;
    // The preview is the next line, just below and aligned with the title.
    let preview = "";
    const next = rows[index + 1];
    if (next && next.y > line.y && next.y - line.y < Math.max(line.h, 12) * 3.2 && Math.abs(next.x - line.x) < 40 && !timeOnRow(next) && !phoneTitle(next.text, { ocr: true })) {
      preview = next.text.replace(/\s+[O0-9]{1,3}$/, ""); // drop the unread badge read as text
      index += 1;
    }
    const when = time ? timeLabelToIso(time.text, nowMs) : null;
    candidates.push({
      phone: phone?.phone || null,
      raw: phone?.raw || "",
      warning: phone?.warning || "",
      name: phone ? "" : line.text.slice(0, 80),
      preview: preview.slice(0, 300),
      timeLabel: time?.text || "",
      receivedAt: when?.receivedAt || "",
      receivedApprox: when ? when.approx : true,
      code: extractCode(preview, codes, { ocr: true }),
    });
  }
  // Overlapping screenshots: one candidate per number or name.
  const seen = new Set();
  return candidates.filter((item) => {
    const key = item.phone || `name:${item.name.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

module.exports = { fixOcrDigits, phonesIn, phoneTitle, refCode, extractCode, parseToast, isWhatsappToast, whatsappFromToast, timeLabelToIso, parseChatList };
