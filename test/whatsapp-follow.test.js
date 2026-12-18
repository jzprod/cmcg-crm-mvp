"use strict";
// WhatsApp Desktop, followed (agent-app/lib/wawatch.js): what a look at its list says, and what it
// changes for the prospects. No real WhatsApp here. The looks have the shape the script gives
// (wawatch.ps1), read on a page built like WhatsApp's own.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const WaWatch = require("../agent-app/lib/wawatch");
const Adb = require("../agent-app/lib/adb");
const Desk = require("../desk");

const MINUTE = 60 * 1000;
const NOW = new Date(2026, 11, 18, 16, 20, 30).getTime(); // on the clock of this PC, as WhatsApp shows it
// One conversation as the script says it. Initials: the round picture's, in place of a photo.
function row({ name, time, text = "", unread = 0, y = 289, initials = "", mirrored = false, parts = null }) {
  const at = (x, w) => (mirrored ? 850 - x - w : x);
  const line = parts || [["T", name, 206]];
  const n = [];
  if (initials) n.push(["T", initials, at(149, 21), y + 40, 21, 28]);
  n.push(["D", `${name} ${time}`, at(206, 500), y + 25, 500, 28]);
  line.forEach(([kind, word, x]) => n.push([kind, word, at(x, 50), y + 25, 50, 28]));
  n.push(["T", time, at(655, 51), y + 25, 51, 28]);
  if (text) n.push(["T", text, at(206, 400), y + 53, 400, 28]);
  if (unread) n.push(["D", `${unread} messages non lus`, at(675, 31), y + 53, 31, 30], ["G", `${unread} messages non lus`, at(675, 31), y + 53, 31, 30], ["T", String(unread), at(684, 13), y + 53, 13, 28]);
  return { y, h: 108, n };
}
const clock = (ms) => `${String(new Date(ms).getHours()).padStart(2, "0")}:${String(new Date(ms).getMinutes()).padStart(2, "0")}`;

test("WhatsApp's list: names, numbers, times and unread messages, in any language and on either side", () => {
  const read = (what) => WaWatch.parseRow(row(what), NOW);
  assert.deepEqual(read({ name: "Hiba El Amrani", time: "16:19", text: "Salam, une place ?", unread: 2, initials: "HI" }),
    { name: "Hiba El Amrani", phone: "", time: "16:19", at: new Date(2026, 11, 18, 16, 19).getTime(), unread: 2, text: "Salam, une place ?" });
  const number = read({ name: "+212 6 12-34-00-06", time: "16:17", text: "D'accord merci" });
  assert.deepEqual([number.name, number.phone, number.unread], ["", "212612340006", 0], "an unsaved contact: its number");
  // A name with an emoji: the page has a picture there, with a description.
  assert.equal(read({ name: "x", time: "16:11", parts: [["T", "Karim ", 206], ["I", "😊. To get missing image descriptions, open the context menu.", 265], ["T", " Compta", 317]] }).name, "Karim 😊 Compta");
  // The message is a number: it is not the unread mark, which is under the time.
  assert.deepEqual([read({ name: "Nadia", time: "16:00", text: "2" }).unread, read({ name: "Nadia", time: "16:00", text: "2" }).text], [0, "2"]);
  // WhatsApp in Arabic: everything is on the other side, the digits may be Arabic ones.
  const arabic = read({ name: "أمينة", time: "٤:١٩ م", text: "شكرا", unread: 1, initials: "أ", mirrored: true });
  assert.deepEqual([arabic.name, arabic.at, arabic.unread, arabic.text], ["أمينة", new Date(2026, 11, 18, 16, 19).getTime(), 1, "شكرا"]);
  // Not today: no hour is known. Later than now: not today either.
  for (const label of ["Hier", "lundi", "12/12/2026", "Yesterday", "23:59", "أمس"]) assert.equal(read({ name: "Nadia", time: label }).at, 0, label);
  assert.deepEqual(["4:19 PM", "12:05 AM", "7h05", "25:10", "13:00 PM", ""].map((label) => (WaWatch.todayAt(label, NOW) ? clock(WaWatch.todayAt(label, NOW)) : 0)), ["16:19", "00:05", "07:05", 0, 0, 0]);
  // Nothing to read, or anything else in the list: no conversation.
  assert.deepEqual([WaWatch.parseRow({ n: [] }, NOW), WaWatch.parseRow({ n: [["T", "Archivées", 10, 10, 80, 20]] }, NOW), WaWatch.parseRow(null, NOW)], [null, null, null]);
  assert.deepEqual(WaWatch.parse({ s: "none", f: 0, i: 3, h: [], r: [] }, NOW), { state: "none", front: false, idle: 3, open: null, rows: [] });
});

test("WhatsApp's open conversation: the name at its top, never the line under it nor the buttons", () => {
  const top = (parts) => [["T", "KA", 789, 109, 27, 28], ["B", "Détails du profil Karim", 765, 86, 1051, 74], ...parts, ["T", "en ligne", 861, 123, 75, 28], ["B", "Appel vidéo", 1815, 58, 38, 33], ["B", "Rechercher", 1815, 123, 39, 33]];
  assert.deepEqual(WaWatch.parseTop(top([["T", "Karim ", 861, 95, 60, 28], ["I", "😊", 920, 95, 54, 28], ["T", " Compta", 973, 95, 80, 28]])), { name: "Karim 😊 Compta", phone: "" });
  assert.deepEqual(WaWatch.parseTop(top([["T", "+212 6 12-34-00-06", 861, 95, 190, 28]])), { name: "", phone: "212612340006" });
  // (with the « back » button of a narrow window before it)
  assert.deepEqual(WaWatch.parseTop([["B", "Retour", 700, 90, 40, 40], ...top([["T", "Hiba", 861, 95, 60, 28]])]), { name: "Hiba", phone: "" });
  assert.deepEqual([WaWatch.parseTop([]), WaWatch.parseTop([["B", "Menu", 1, 1, 30, 30]]), WaWatch.parseTop(undefined)], [null, null, null]);
});

test("What a look changes: a later minute is an exchange, an unread one waits for the notification, a read one is no longer counted", () => {
  const memory = new Map();
  const leads = { "212612340001": { id: "a", last: NOW - 3 * 24 * 60 * MINUTE, unreadSince: 0 } };
  const known = (one) => leads[one.phone] || null;
  const seen = (time, unread = 0, phone = "212612340001", text = "") => ({ phone, name: "", at: WaWatch.todayAt(time, NOW), unread, text });
  const look = (rows, after = 0) => WaWatch.changes(rows, known, memory, NOW + after);
  // Written to from WhatsApp, or from the phone, at 16:19: an exchange, at the end of that minute at most.
  assert.deepEqual(look([seen("16:19")]), [{ what: "exchange", id: "a", at: new Date(2026, 11, 18, 16, 19, 59).getTime() }]);
  assert.deepEqual(look([seen("16:20")]), [{ what: "exchange", id: "a", at: NOW }], "in the minute that runs: now, never later");
  // The app knows of it: nothing more, whatever comes back at each look. Nor for an older one, nobody's, or one of another day.
  leads["212612340001"].last = new Date(2026, 11, 18, 16, 20, 2).getTime();
  assert.deepEqual(look([seen("16:20"), seen("16:20"), seen("09:05"), seen("16:20", 3, "212600000000"), { phone: "212612340001", at: 0, unread: 0 }]), []);
  // Her message, unread: the notification brings it within seconds. If it does not, the list does.
  memory.clear();
  leads["212612340001"].last = NOW - 60 * MINUTE;
  const hers = [seen("16:20", 2, "212612340001", "Salam")];
  assert.deepEqual([look(hers), look(hers, WaWatch.MISSED_MS - 1)], [[], []]);
  assert.deepEqual(look(hers, WaWatch.MISSED_MS).map((one) => [one.what, one.id, one.text]), [["missed", "a", "Salam"]]);
  Object.assign(leads["212612340001"], { last: NOW, unreadSince: NOW });
  assert.deepEqual(look(hers, WaWatch.MISSED_MS + 5000), [], "it came meanwhile");
  // She reads it in WhatsApp, or on her phone: the mark goes, and after a few seconds so does the count.
  const read = [seen("16:20")];
  assert.deepEqual([look(read, 60000), look(read, 60000 + WaWatch.READ_MS - 1)], [[], []]);
  assert.deepEqual(look(read, 60000 + WaWatch.READ_MS).map((one) => one.what), ["read"]);
  // A message of 16:20 counted by the app, and a list that still shows 16:05: it is late, nothing was read.
  memory.clear();
  assert.deepEqual([look([seen("16:05")]), look([seen("16:05")], 60000)], [[], []]);
});

test("The last exchange: what was done in WhatsApp itself comes first, says nothing in the history, and answers her message", () => {
  const me = { role: "sales", agentId: "ag", by: "Souad" };
  const state = Desk.normalizeDesk({ agents: [{ id: "ag", name: "Souad", active: true }], crmLeads: [], settings: {} });
  const { lead } = Desk.createProspect(state, { phone: "0612340001", name: "Hiba" }, me);
  const iso = (ms) => new Date(ms).toISOString();
  const start = Date.parse(lead.createdAt), rev = lead.rev, history = lead.history.length;
  Desk.noteMessage(lead, { at: iso(start + MINUTE), message: "Salam" }, start + MINUTE);
  assert.equal(lead.inbox.count, 1);
  assert.equal(Desk.noteChat(lead, { at: iso(start + 2 * MINUTE), exchange: true }, start + 3 * MINUTE), true);
  assert.deepEqual([Desk.lastExchange(lead), lead.inbox, lead.rev, lead.history.length], [{ at: iso(start + 2 * MINUTE), kind: "wa" }, undefined, rev, history]);
  assert.equal(Desk.noteChat(lead, { at: iso(start + MINUTE), exchange: true }, start + 3 * MINUTE), false, "an older look changes nothing");
  // A message that arrives late, written before that exchange: seen already, not counted as unread.
  Desk.noteMessage(lead, { at: iso(start + 2 * MINUTE - 1000), message: "Vous êtes là ?" }, start + 3 * MINUTE);
  assert.equal(lead.inbox, undefined);
  // A normal call made on the phone itself: a call without a result, like the one started from the app.
  Desk.noteMessage(lead, { at: iso(start + 5 * MINUTE), message: "Oui" }, start + 5 * MINUTE);
  Desk.logTap(state, lead, "dialled", me);
  const last = lead.history[lead.history.length - 1];
  assert.deepEqual([last.type, last.channel, last.via, lead.inbox?.count, lead.status], ["tap", "call", "dialled", 1, "new"], "a normal call does not show her message");
});

test("The phone's own list of calls: the last one, whom it was to, and how long ago on the phone's clock", () => {
  const out = "1797610800\r\nRow: 0 number=+212 612-340001, type=2, date=1797610740000, duration=33\r\n";
  assert.deepEqual(Adb.lastCallOf(out), { number: "+212612340001", kind: "out", agoMs: 60000, seconds: 33 });
  assert.deepEqual(["1", "3", "5", "7"].map((type) => Adb.lastCallOf(out.replace("type=2", `type=${type}`)).kind), ["in", "missed", "refused", ""]);
  for (const nothing of ["", "1797610800\n", "1797610800\nNo result found.\n", "Error while accessing provider:call_log\njava.lang.SecurityException", "1797610800\nRow: 0 number=NULL, type=, date=, duration=\n"]) assert.equal(Adb.lastCallOf(nothing), null);
});

test("The script that looks at WhatsApp only reads: nothing that clicks, types, sends, opens, moves or photographs", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "agent-app", "wawatch.ps1"), "utf8");
  assert.doesNotMatch(script, /[^\x00-\x7f]/, "plain ASCII: Windows PowerShell reads it the same on every PC");
  assert.doesNotMatch(script, /mouse_event|SendInput|keybd_event|SetCursorPos|SetForegroundWindow|ShowWindow|PrintWindow|CopyFromScreen|InvokePattern|ValuePattern|SetFocus|SendKeys|Start-Process|Set-Clipboard|whatsapp:\/\/|Out-File|Set-Content|WriteAll/i);
  assert.deepEqual([...script.matchAll(/SendMessageTimeout\(web, (0x[0-9A-F]+)/g)].map((match) => match[1]), ["0x003D"], "one question to the window: WM_GETOBJECT, as a screen reader's");
});
