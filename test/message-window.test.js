"use strict";
// « Vous a réécrit sur WhatsApp » (agent-app/lib/msgpop.js): what the small window says, when
// it comes, and what each answer does. No real window, no real WhatsApp here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const MsgPop = require("../agent-app/lib/msgpop");

const HOUR = 3600 * 1000;
// A pretend PC: its clock, its timers, its prospects, the window (answers are queued).
function bench({ answers = [], busy = [] } = {}) {
  const b = { clock: Date.parse("2026-12-18T10:00:00Z"), timers: [], shown: [], done: [], logs: [], on: true, answers: [...answers], busy: [...busy], leads: new Map() };
  b.lead = (id, extra = {}) => { const lead = { id, name: id, phone: "06 12 34 56 78", number: "212612345678", status: "Intéressé", unread: true, message: "Bonjour", ...extra }; b.leads.set(id, lead); return lead; };
  b.engine = MsgPop.create({
    enabled: () => b.on, leadOf: (id) => b.leads.get(id) || null, wanted: (lead) => Boolean(lead && lead.unread), describe: (lead, note) => ({ ...lead, ...note }),
    busy: async () => b.busy.shift() || "", act: async (lead, answer) => { b.done.push([lead.id, answer]); lead.unread = false; },
    show: async (view) => { b.shown.push(view); const next = b.answers.shift() || "timeout"; return typeof next === "function" ? next(view) : next; },
    log: (text) => b.logs.push(text), now: () => b.clock, later: (fn, ms) => { const timer = { fn, at: b.clock + ms }; b.timers.push(timer); return timer; }, cancel: (timer) => { b.timers = b.timers.filter((item) => item !== timer); },
  });
  b.settle = async () => { for (let i = 0; i < 12; i += 1) await null; };
  b.wait = async (ms) => {
    const end = b.clock + ms;
    for (;;) {
      const due = b.timers.filter((timer) => timer.at <= end).sort((x, y) => x.at - y.at)[0];
      if (!due) break;
      b.timers = b.timers.filter((timer) => timer !== due);
      b.clock = Math.max(b.clock, due.at);
      due.fn();
      await b.settle();
    }
    b.clock = end;
  };
  return b;
}

test("Message window: who writes, her status, how long it was quiet, her words; the link is hers and nothing else", () => {
  const view = MsgPop.viewOf({ name: "Hiba", phone: "06 12 34 56 78", number: "212612345678", status: "Intéressé", formation: "RH", message: "Bonjour,\nvous avez\tencore une place ?", quietMs: 12 * 24 * HOUR });
  assert.deepEqual([view.badge, view.name, view.sub, view.quote], ["VOUS A RÉÉCRIT SUR WHATSAPP", "Hiba", "06 12 34 56 78 · Intéressé · RH · dernier échange il y a 12 j", "« Bonjour, vous avez encore une place ? »"]);
  assert.deepEqual([view.reply, view.call, view.chat, view.more], ["Répondre", "Appeler", "whatsapp://send?phone=212612345678", ""]);
  // An answer to the intro: said so, without « dernier échange » (it was a moment ago).
  const intro = MsgPop.viewOf({ name: "", phone: "06 12 34 56 78", number: "212612345678", status: "Nouveau", intro: true, quietMs: HOUR }, { more: 2 });
  assert.deepEqual([intro.badge, intro.name, intro.sub, intro.more], ["A RÉPONDU À VOTRE INTRO", "06 12 34 56 78", "Nouveau", "+ 2 autres"]);
  // No number (a WhatsApp name only): WhatsApp alone can be opened, and there is nobody to call.
  const nameOnly = MsgPop.viewOf({ name: "Lina", phone: "", number: "", status: "Nouveau" });
  assert.deepEqual([nameOnly.chat, nameOnly.reply, nameOnly.call], ["whatsapp://", "Ouvrir WhatsApp", ""]);
  // Whatever comes in, only a number reaches the link.
  assert.equal(MsgPop.viewOf({ name: "x", number: '212612345678&text=oui" & calc' }).chat, "whatsapp://send?phone=212612345678");
  assert.equal(MsgPop.viewOf({ name: "x", number: "12" }).chat, "whatsapp://");
  assert.equal(MsgPop.viewOf({ name: "Prospect d'essai", number: "" }, { test: true }).badge, "ESSAI : RIEN NE PART");
});

test("Message window: one at a time, the last to write first; it waits while she is busy, and leaves once the message was read", async () => {
  const b = bench({ answers: ["timeout", "reply"], busy: ["call running", "call running"] });
  b.lead("a"); b.lead("b"); b.lead("c");
  assert.deepEqual(["a", "b", "a"].map((id) => b.engine.offer(id, { quietMs: 48 * HOUR })), [true, true, true]);
  assert.equal(b.engine.offer("nobody"), false);
  await b.wait(1000);
  assert.equal(b.shown.length, 0, "she is on a call");
  await b.wait(13 * 1000);
  assert.deepEqual(b.shown.map((view) => [view.name, view.more]), [["a", "+ 1 autre"], ["b", ""]], "« a » wrote last: she has her phone in hand");
  assert.match(b.shown[0].sub, /dernier échange il y a 2 j/);
  assert.deepEqual(b.done, [["b", "reply"]], "left alone, the window does nothing");
  // Read in the app while she was busy: no window. Too old: no window either.
  b.busy.push("a window of the app");
  b.engine.offer("c");
  await b.wait(1000);
  b.leads.get("c").unread = false;
  await b.wait(60 * 1000);
  assert.equal(b.shown.length, 2);
  b.lead("d");
  b.busy.push(...Array(400).fill("call running"));
  b.engine.offer("d");
  await b.wait(MsgPop.KEEP_MS + 60 * 1000);
  assert.deepEqual([b.shown.length, b.engine.status()], [2, { waiting: 0, showing: false }]);
  // Switched off.
  b.busy.length = 0;
  b.on = false;
  assert.equal(b.engine.offer("d"), false);
});

test("Message window: each answer, a window that cannot be shown, and the test of the settings", async () => {
  for (const [answer, done] of [["reply", true], ["call", true], ["open", true], ["no-app", true], ["later", false], ["timeout", false], ["error", false]]) {
    const b = bench({ answers: [answer] });
    b.lead("a");
    b.engine.offer("a");
    await b.wait(1000);
    assert.deepEqual(b.done, done ? [["a", answer]] : [], answer);
    await b.wait(30 * 60 * 1000);
    assert.equal(b.shown.length, 1, `${answer}: once is enough`);
  }
  const b = bench({ answers: [() => { throw new Error("no window"); }, "reply"] });
  b.lead("a");
  b.engine.offer("a");
  await b.wait(1000);
  assert.deepEqual([b.done, b.logs.some((line) => /failed/.test(line))], [[], true]);
  assert.equal(await b.engine.test({ name: "Prospect d'essai" }), "reply");
  assert.deepEqual(b.done, [], "a test does nothing");
});

test("Message window: the real one refuses any link but WhatsApp's own, and is drawn without being shown", { skip: process.platform !== "win32" && "Windows only" }, (t) => {
  const script = path.join(__dirname, "..", "agent-app", "msgpop.ps1");
  const source = fs.readFileSync(script);
  assert.ok(source.every((byte) => byte < 128), "plain ASCII: PowerShell 5 reads it the same on every PC");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-msgpop-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "shot.png");
  const view = MsgPop.viewOf({ name: "Hiba", phone: "06 12 34 56 78", number: "212612345678", status: "Intéressé", message: "Bonjour", quietMs: 72 * HOUR });
  const run = spawnSync("powershell.exe", ["-NoProfile", "-NoLogo", "-ExecutionPolicy", "Bypass", "-STA", "-WindowStyle", "Hidden", "-File", script, "-Shot", file], { env: { ...process.env, CMCG_MSGPOP: Buffer.from(JSON.stringify(view), "utf8").toString("base64") }, windowsHide: true, encoding: "utf8", timeout: 60000 });
  assert.match(String(run.stdout), /shot/, run.stderr);
  const png = fs.readFileSync(file);
  assert.deepEqual([png.readUInt32BE(16), png.toString("latin1", 1, 4)], [468, "PNG"]);
  assert.ok(png.readUInt32BE(20) > 200 && png.readUInt32BE(20) < 360, `${png.readUInt32BE(20)} px high`);
});
