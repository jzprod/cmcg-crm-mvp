"use strict";
// « Nouveau prospect : appeler maintenant » (agent-app/lib/alert.js): when the window is
// shown, what each answer does, her series, the sounds, and that nothing is called without
// the agent's answer.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Alert = require("../agent-app/lib/alert");

const DAY = "2026-12-16";
// A pretend PC: its clock, its timers, its prospects, the window (answers are queued).
function bench({ answers = [], busy = [] } = {}) {
  const b = { clock: Date.parse("2026-12-16T10:00:00Z"), timers: [], shown: [], called: [], logs: [], on: true, answers: [...answers], busy: [...busy], leads: new Map(), stats: null, sound: null, firsts: [], rank: null,
    tasks: new Map(), callbacksOn: true, snoozed: [], settled: [] };
  // A callback programmed for now (its hour as she reads it: the UTC one, to keep the test plain).
  b.task = (id, leadId, extra = {}) => { const task = { id, leadId, dueAt: new Date(b.clock).toISOString(), note: "", ...extra }; b.tasks.set(id, task); return task; };
  b.lead = (id, extra = {}) => { const lead = { id, name: "", phone: "06 12 34 56 78", at: new Date(b.clock).toISOString(), contacted: false, ...extra }; b.leads.set(id, lead); return lead; };
  b.engine = Alert.create({
    enabled: () => b.on,
    leadOf: (id) => b.leads.get(id) || null,
    fresh: (lead) => !lead.contacted,
    describe: (lead) => ({ name: lead.name, phone: lead.phone, code: lead.code || "", message: lead.message || "", at: lead.at, usb: true }),
    busy: async () => b.busy.shift() || "",
    call: async (lead, how) => { b.called.push([lead.id, how]); lead.contacted = true; },
    stats: () => Alert.statsOf(b.stats, DAY),
    count: (kind, first) => { b.stats = Alert.countAnswer(b.stats, kind, DAY, first); },
    rank: (first) => { b.firsts.push(first); return typeof b.rank === "function" ? b.rank(first) : b.rank; },
    sound: () => b.sound,
    callbacks: {
      enabled: () => b.callbacksOn,
      // Due: its hour reached less than 2 hours ago, still open, no window answered for that hour.
      find: (taskId) => {
        const task = b.tasks.get(taskId);
        const late = task ? b.clock - Date.parse(task.dueAt) : -1;
        return task && !task.done && task.answeredFor !== task.dueAt && late >= 0 && late <= Alert.CALLBACK_FRESH_MS ? { lead: b.leads.get(task.leadId), task } : null;
      },
      describe: (lead, task) => ({ name: lead.name, phone: lead.phone, dueAt: task.dueAt, time: task.dueAt.slice(11, 16), note: task.note, usb: true, channel: task.channel || "whatsapp", alt: true }),
      call: async (lead, how, task) => { b.called.push([lead.id, how, task.id]); },
      snooze: (lead, task, minutes) => { if (task.locked) throw new Error("locked"); b.snoozed.push([task.id, minutes]); task.dueAt = new Date(b.clock + minutes * 60 * 1000).toISOString(); },
      settle: (taskId, how) => { b.settled.push([taskId, how]); const task = b.tasks.get(taskId); task.answeredFor = task.dueAt; },
    },
    show: async (view) => { b.shown.push(view); const next = b.answers.shift(); return typeof next === "function" ? next() : next || "close"; },
    log: (line) => b.logs.push(line),
    now: () => b.clock,
    later: (fn, ms) => { const timer = { fn, at: b.clock + ms }; b.timers.push(timer); return timer; },
    cancel: (timer) => { b.timers = b.timers.filter((item) => item !== timer); },
  });
  // Lets the time pass, running what was planned on the way.
  b.pass = async (ms) => {
    const end = b.clock + ms;
    for (;;) {
      await new Promise((resolve) => setImmediate(resolve));
      const next = b.timers.filter((timer) => timer.at <= end).sort((x, y) => x.at - y.at)[0];
      if (!next) break;
      b.timers = b.timers.filter((timer) => timer !== next);
      b.clock = Math.max(b.clock, next.at);
      next.fn();
    }
    b.clock = end;
    await new Promise((resolve) => setImmediate(resolve));
  };
  return b;
}

test("New prospect window: Space or the button starts the call, once; nothing else ever calls", async () => {
  const b = bench({ answers: ["call:space"] });
  b.lead("l1", { name: "Hiba", code: "TNG-12", message: "Bonjour,\nje veux des infos" });
  assert.equal(b.engine.offer("l1"), true);
  assert.equal(b.engine.offer("l1"), false, "already waiting");
  await b.pass(1000);
  assert.equal(b.shown.length, 1);
  assert.deepEqual(b.called, [["l1", "call:space"]]);
  const view = b.shown[0];
  assert.deepEqual([view.name, view.sub, view.quote, view.ago, view.sinceSec], ["Hiba", "06 12 34 56 78 · WhatsApp · code pub TNG-12", "« Bonjour, je veux des infos »", "Arrivé il y a", 0]);
  assert.deepEqual([view.call, view.key, view.later, view.close, view.note, view.front], ["Appeler maintenant", "Espace", "Dans 5 min", "Fermer", "", true]);
  // Contacted now: the window does not come back for it.
  assert.equal(b.engine.offer("l1"), false);
  await b.pass(Alert.LATER_MS * 3);
  assert.equal(b.shown.length, 1);

  for (const answer of ["later", "close", "timeout", "error", "", "anything"]) {
    const other = bench({ answers: [answer, "close"] });
    other.lead("x");
    other.engine.offer("x");
    await other.pass(Alert.LATER_MS + 5000);
    assert.deepEqual(other.called, [], `« ${answer} » calls nobody`);
  }
});

test("New prospect window: it waits while the agent is busy, and for the 5 minutes she asked", async () => {
  const b = bench({ busy: ["call on the phone", "call on the phone"], answers: ["later", "call:click"] });
  b.lead("l1");
  b.engine.offer("l1");
  await b.pass(Alert.BUSY_RETRY_MS + 500);
  assert.equal(b.shown.length, 0, "on a call: no window");
  await b.pass(Alert.BUSY_RETRY_MS);
  assert.equal(b.shown.length, 1, "free again: the window");
  await b.pass(Alert.LATER_MS - 30 * 1000);
  assert.equal(b.shown.length, 1, "« Dans 5 min »: not before");
  await b.pass(60 * 1000);
  assert.equal(b.shown.length, 2);
  assert.deepEqual(b.called, [["l1", "call:click"]]);
  assert.ok(b.shown[1].sinceSec >= 300 && b.shown[1].sinceSec < 400, "the clock starts from when the prospect wrote, not from this window");
  assert.equal(b.logs.filter((line) => /busy/.test(line)).length, 1, "said once in the log, not every 10 s");
});

test("New prospect window: closed is for good; unanswered comes back, three times at most", async () => {
  const closed = bench({ answers: ["close"] });
  closed.lead("l1");
  closed.engine.offer("l1");
  await closed.pass(Alert.LATER_MS * 4);
  assert.equal(closed.shown.length, 1);
  assert.equal(closed.engine.status().waiting, 0);

  const away = bench({ answers: ["timeout", "timeout", "timeout", "call:space"] });
  away.lead("l1");
  away.engine.offer("l1");
  await away.pass(Alert.LATER_MS * 6);
  assert.equal(away.shown.length, Alert.MAX_UNANSWERED);
  assert.deepEqual(away.called, []);

  // The window could not be shown at all (no PowerShell): no loop.
  const broken = bench({ answers: ["error", "call:space"] });
  broken.lead("l1");
  broken.engine.offer("l1");
  await broken.pass(Alert.LATER_MS * 3);
  assert.equal(broken.shown.length, 1);
  assert.deepEqual(broken.called, []);
});

test("New prospect window: one at a time; a prospect contacted meanwhile, too old, or with the window off is left alone", async () => {
  const b = bench();
  const first = b.lead("l1");
  b.lead("l2", { name: "Aya" });
  // While the first window is on the screen the second prospect arrives, and the first is contacted from the app.
  b.answers.push(() => { assert.equal(b.engine.offer("l2"), true); assert.equal(b.engine.status().showing, true); first.contacted = true; return "call:space"; }, "call:click");
  b.engine.offer("l1");
  await b.pass(10 * 1000);
  assert.deepEqual(b.shown.map((view) => view.name), ["06 12 34 56 78", "Aya"]);
  assert.deepEqual(b.called, [["l2", "call:click"]], "the first was contacted while its window was there: not called a second time");

  const old = bench({ answers: ["call:space"] });
  old.lead("l1", { at: new Date(old.clock - Alert.FRESH_MS - 60 * 1000).toISOString() });
  assert.equal(old.engine.offer("l1"), false, "arrived more than two hours ago");
  old.lead("l2", { contacted: true });
  assert.equal(old.engine.offer("l2"), false, "already contacted");
  assert.equal(old.engine.offer("nobody"), false);

  const off = bench({ answers: ["call:space"] });
  off.lead("l1");
  off.on = false;
  assert.equal(off.engine.offer("l1"), false);
  off.on = true;
  off.engine.offer("l1");
  off.on = false; // switched off while it waited
  await off.pass(5000);
  assert.deepEqual([off.shown.length, off.called.length], [0, 0]);
});

test("New prospect window: after a call asked from it, the next prospect's window waits for her to be on that call", async () => {
  const b = bench({ answers: ["call:space", "call:click"] });
  b.lead("l1");
  b.lead("l2", { name: "Aya" });
  b.engine.offer("l1");
  b.engine.offer("l2");
  await b.pass(Alert.AFTER_CALL_MS - 2000);
  assert.deepEqual([b.shown.length, b.called.length], [1, 1], "not on top of the call she has just started");
  // A third prospect arrives in that time: its window waits too.
  b.lead("l3");
  b.engine.offer("l3");
  await b.pass(1000);
  assert.equal(b.shown.length, 1);
  await b.pass(3000);
  assert.equal(b.shown.length, 2, "then the next one");
  assert.deepEqual(b.called.map(([id]) => id), ["l1", "l2"]);
});

test("New prospect window: her series grows with each « Appeler maintenant »; « Dans 5 min » and « Fermer » end it, an unanswered window does not", async () => {
  const b = bench({ answers: ["call:space", "timeout", "call:click", "close"] });
  b.lead("l1");
  b.engine.offer("l1");
  await b.pass(1000);
  const first = b.shown[0];
  assert.deepEqual([first.streak, first.streakText, first.todayText, first.bestText, first.lose, first.callSub, first.winRecord], [0, "Série à lancer", "", "", "", "Appel WhatsApp par le téléphone", ""]);
  assert.deepEqual([first.winTitle, first.winSpeedSec, first.winSpeedMin, first.winStreak], ["C'est parti !", "{n} s après son message", "{n} min après son message", "Série ×{n}"]);
  assert.ok(Alert.CHEERS.includes(first.cheer));
  assert.deepEqual(b.stats, { day: DAY, now: 1, later: 0, closed: 0, missed: 0, streak: 1, best: 1 });

  // The next prospect: the window says what she has to keep, and what the other answers cost.
  await b.pass(Alert.AFTER_CALL_MS);
  b.lead("l2");
  b.engine.offer("l2");
  await b.pass(1000);
  const second = b.shown[1];
  assert.deepEqual([second.streak, second.best, second.streakText, second.todayText, second.bestText], [1, 1, "Série ×1", "Aujourd'hui : 100 % (1 sur 1)", "Record : 1"]);
  assert.deepEqual([second.lose, second.callSub, second.cheer, second.winRecord], ["« Dans 5 min » ou « Fermer » remet la série à zéro", "Appel WhatsApp par le téléphone · série ×2", "Encore un appel et vous battez votre record de 1 !", "Nouveau record !"]);
  // Nobody answered (she was away): the series is still there when the window comes back, and she calls.
  assert.deepEqual([b.stats.streak, b.stats.missed], [1, 1]);
  await b.pass(Alert.LATER_MS + 2000);
  assert.equal(b.shown[2].streakText, "Série ×1");
  assert.deepEqual(b.called.map(([id]) => id), ["l1", "l2"]);
  assert.deepEqual([b.stats.streak, b.stats.best, b.stats.now], [2, 2, 2]);

  // « Fermer » : back to zero, the record stays.
  await b.pass(Alert.AFTER_CALL_MS);
  b.lead("l3");
  b.engine.offer("l3");
  await b.pass(1000);
  assert.deepEqual(b.stats, { day: DAY, now: 2, later: 0, closed: 1, missed: 1, streak: 0, best: 2 });
  assert.deepEqual(Alert.countAnswer(b.stats, "call", DAY).streak, 1);
  assert.deepEqual(Alert.countAnswer({ ...b.stats, streak: 2 }, "later", DAY), { day: DAY, now: 2, later: 1, closed: 1, missed: 1, streak: 0, best: 2 });
  const after = Alert.viewOf({ phone: "06 11 11 11 11", at: "" }, { stats: b.stats });
  assert.deepEqual([after.streakText, after.todayText, after.bestText, after.lose], ["Série à lancer", "Aujourd'hui : 67 % (2 sur 3)", "Record : 2", ""]);
  // A series in progress below the record, and one window in three that speaks of the prospect instead.
  assert.equal(Alert.cheerOf({ streak: 2, best: 5, turn: 0 }), "Série de 2 en cours : gardez-la, appelez maintenant !");
  assert.equal(Alert.cheerOf({ streak: 2, best: 5, turn: 2 }), Alert.CHEERS[2]);

  // The next day the day's counts start again; the series and the record stay. What is on the disk is read safely.
  assert.deepEqual(Alert.statsOf({ day: "2026-12-15", now: 4, later: 1, closed: 2, missed: 3, streak: 3, best: 5 }, DAY), { day: DAY, now: 0, later: 0, closed: 0, missed: 0, streak: 3, best: 5 });
  for (const odd of [null, "x", [], { streak: -2, best: "a", now: NaN }]) assert.deepEqual(Alert.statsOf(odd, DAY), { day: DAY, now: 0, later: 0, closed: 0, missed: 0, streak: 0, best: 0 });
  assert.deepEqual(Alert.statsOf({ day: DAY, streak: 4, best: 1 }, DAY).best, 4, "the record is never below the series");
  assert.match(Alert.dayOf(Date.parse("2026-12-16T10:00:00")), /^2026-12-16$/);
});

test("New prospect window: the day counts each prospect once, by her first answer; a call after « Dans 5 min » is not a call at once", async () => {
  const b = bench({ answers: ["later", "call:space", "timeout", "close"] });
  b.lead("l1");
  b.engine.offer("l1");
  await b.pass(Alert.LATER_MS + 3000);
  assert.deepEqual(b.called.map(([id]) => id), ["l1"], "she called it, 5 minutes later");
  assert.deepEqual(b.stats, { day: DAY, now: 0, later: 1, closed: 0, missed: 0, streak: 1, best: 1 }, "put off, then called: one prospect put off; the series counts her answer");
  assert.deepEqual(b.firsts, [true, false], "the window is told whether her answer will count in the day");
  // Nobody answered the first window, she closes the second: one prospect closed.
  await b.pass(Alert.AFTER_CALL_MS);
  b.lead("l2");
  b.engine.offer("l2");
  await b.pass(Alert.LATER_MS + 3000);
  assert.deepEqual(b.stats, { day: DAY, now: 0, later: 1, closed: 1, missed: 1, streak: 0, best: 1 });
  assert.deepEqual(b.firsts.slice(2), [true, true], "an unanswered window is not an answer");
  assert.deepEqual(Alert.countAnswer({ day: DAY, now: 2, streak: 2, best: 2 }, "call", DAY, false), { day: DAY, now: 2, later: 0, closed: 0, missed: 0, streak: 3, best: 3 });
});

test("Ranking between agents: by the share of prospects called at once, not their number; what it takes to go up", () => {
  const rows = [
    { agentId: "s", name: "Souad", now: 5, later: 1, closed: 0, streak: 3 }, // 83 %
    { agentId: "w", name: "Wiam", now: 7, later: 1, closed: 0 },             // 88 %
    { agentId: "j", name: "Jawad", now: 9, later: 6, closed: 3 },            // 50 %: the most calls, the lowest share
    { agentId: "n", name: "Nora", now: 0, later: 0, closed: 0, missed: 4 },  // nothing answered: not ranked
  ];
  const board = Alert.rankingOf(rows, "s");
  assert.deepEqual(board.rows.map((row) => [row.rank, row.name, row.pct, row.now, row.total, row.me]), [[1, "Wiam", 88, 7, 8, false], [2, "Souad", 83, 5, 6, true], [3, "Jawad", 50, 9, 18, false]]);
  assert.deepEqual([board.count, board.others, board.me.rank, board.toFirst, board.toNext], [3, 2, 2, 2, { calls: 2, rank: 1 }], "7/7 beats 7/8");
  assert.deepEqual(Alert.rankTexts(board, Alert.rankingAfter(rows, "s")), { chip: "Classement : 2e sur 3", hint: "Encore 2 appels immédiats pour prendre la 1re place", win: "Classement : 2e sur 3" });
  // The last one: far from the first, the next place is said too.
  const last = Alert.rankingOf(rows, "j");
  assert.deepEqual([last.me.rank, last.toNext, last.toFirst], [3, { calls: 36, rank: 2 }, 54]);
  assert.equal(Alert.rankTexts(last).hint, "Encore 54 appels immédiats pour prendre la 1re place");
  // The first: keep it. One call at once by the second, and she takes the place.
  assert.deepEqual(Alert.rankTexts(Alert.rankingOf(rows, "w"), Alert.rankingAfter(rows, "w")), { chip: "Classement : 1re sur 3", hint: "Vous êtes à la 1re place : gardez-la, appelez maintenant !", win: "Vous gardez la 1re place" });
  const close = [{ agentId: "a", name: "Aya", now: 4, later: 1, closed: 0 }, { agentId: "b", name: "Badr", now: 9, later: 2, closed: 0 }]; // 80 % and 82 %
  assert.deepEqual([Alert.rankingOf(close, "a").toFirst, Alert.rankTexts(Alert.rankingOf(close, "a"), Alert.rankingAfter(close, "a")).win], [1, "Vous prenez la 1re place !"]);
  assert.equal(Alert.rankTexts(Alert.rankingOf(close, "a")).hint, "Encore 1 appel immédiat pour prendre la 1re place");

  // The first at 100 %: out of reach for who has put a prospect off; the place below is said, or that each call brings her closer.
  const perfect = [{ agentId: "w", name: "Wiam", now: 3, later: 0, closed: 0 }, { agentId: "s", name: "Souad", now: 5, later: 1, closed: 0 }, { agentId: "j", name: "Jawad", now: 2, later: 2, closed: 1 }];
  assert.deepEqual([Alert.rankingOf(perfect, "s").toFirst, Alert.rankingOf(perfect, "s").toNext], [null, null]);
  assert.equal(Alert.rankTexts(Alert.rankingOf(perfect, "s")).hint, "La 1re place est à 100 % aujourd'hui : chaque appel immédiat vous en rapproche");
  assert.equal(Alert.rankTexts(Alert.rankingOf(perfect, "j")).hint, "Encore 13 appels immédiats pour passer à la 2e place");
  // Equal shares: the one who called more at once is ahead; equal there too, the place is shared.
  const equal = Alert.rankingOf([{ agentId: "a", name: "Aya", now: 2, later: 0 }, { agentId: "b", name: "Badr", now: 4, later: 0 }, { agentId: "c", name: "Chama", now: 2, later: 0 }], "c");
  assert.deepEqual(equal.rows.map((row) => [row.rank, row.name]), [[1, "Badr"], [2, "Aya"], [2, "Chama"]]);
  assert.equal(equal.toFirst, 2, "4 on 4: the first place, shared");

  // Not ranked yet today: what it takes to come in; alone: no ranking to speak of.
  const fresh = Alert.rankingOf(perfect, "x");
  assert.deepEqual([fresh.me, fresh.others, fresh.toFirst, fresh.toNext], [null, 3, 3, { calls: 1, rank: 2 }]);
  assert.deepEqual(Alert.rankTexts(fresh, Alert.rankingAfter(perfect, "x", "Xena")), { chip: "Classement : à vous d'entrer", hint: "3 appels immédiats et vous prenez la 1re place du classement", win: "Vous passez à la 2e place !" });
  assert.equal(Alert.rankTexts(Alert.rankingOf([rows[0]], "s")), null);
  assert.equal(Alert.rankTexts(Alert.rankingOf([], "s")), null);
  assert.deepEqual(Alert.rankingOf("x", "s").rows, []);
  assert.deepEqual(Alert.rankingOf([null, { agentId: "", now: 3 }, { agentId: "k", name: "K\u0000\n", now: "2", later: -4, closed: "x" }], "k").rows.map((row) => [row.name, row.now, row.total]), [["K", 2, 2]], "what comes from elsewhere is read safely");

  // In the window: the chip, what it takes instead of the usual line, her place on the bravo screen; the record chip gives its place to the ranking.
  const info = { phone: "06 11 11 11 11", at: "" };
  const view = Alert.viewOf(info, { stats: { day: DAY, now: 5, later: 1, streak: 3, best: 4 }, rank: Alert.rankTexts(board, Alert.rankingAfter(close, "a")) });
  assert.deepEqual([view.rankText, view.cheer, view.winRank, view.bestText, view.todayText], ["Classement : 2e sur 3", "Encore 2 appels immédiats pour prendre la 1re place", "Vous prenez la 1re place !", "", "Aujourd'hui : 83 % (5 sur 6)"]);
  const alone = Alert.viewOf(info, { stats: { day: DAY, now: 5, later: 1, streak: 3, best: 4 } });
  assert.deepEqual([alone.rankText, alone.winRank, alone.bestText], ["", "", "Record : 4"]);
});

test("Callback window: when the hour she programmed has come, the big button or Space calls back, once", async () => {
  const b = bench({ answers: ["call:space", "call:alt"] });
  b.lead("L1", { name: "Karim", contacted: true });
  b.task("T1", "L1", { note: "Il veut les prix" });
  assert.equal(b.engine.remind("T1"), true);
  assert.equal(b.engine.remind("T1"), false, "already waiting");
  assert.equal(b.engine.has("T1"), true);
  await b.pass(1000);
  const [view] = b.shown;
  assert.deepEqual([view.theme, view.badge, view.name, view.call, view.quote, view.ago], ["callback", "C'EST L'HEURE DE RAPPELER", "Karim", "Rappeler maintenant", "Votre note : « Il veut les prix »", "Prévu à 10:00 · depuis"]);
  assert.deepEqual(b.called, [["L1", "call:space", "T1"]]);
  assert.deepEqual(b.settled, [["T1", "call"]]);
  // Answered for that hour: no second window, whatever looks at it again.
  assert.deepEqual([b.engine.has("T1"), b.engine.remind("T1")], [false, false]);
  await b.pass(30 * 60 * 1000);
  assert.equal(b.shown.length, 1);
  // The small button under it asks for the other kind of call; which one is the app's business.
  b.lead("L2", { contacted: true });
  b.task("T2", "L2");
  b.engine.remind("T2");
  await b.pass(1000);
  assert.deepEqual(b.called[1], ["L2", "call:alt", "T2"]);
  // A callback's window is not part of her series of new prospects.
  assert.equal(b.stats, null);
});

test("Callback window: « Dans 5 min », « Dans 10 min » or her own delay move the callback, and the window comes back at the new hour", async () => {
  const b = bench({ answers: ["later:10", "later:45", "later", "later:99999", "call:click"] });
  b.lead("L1", { name: "Karim", contacted: true });
  b.task("T1", "L1");
  b.engine.remind("T1");
  await b.pass(1000);
  assert.deepEqual(b.snoozed, [["T1", 10]]);
  assert.deepEqual([b.called, b.settled, b.engine.has("T1")], [[], [], false]);
  // Not yet its new hour: whatever looks at it, no window.
  await b.pass(9 * 60 * 1000 - 2000);
  assert.deepEqual([b.engine.remind("T1"), b.shown.length], [false, 1]);
  // Its new hour: again, and her own 45 minutes; then a delay without a number is 5, and a day at most.
  for (const minutes of [45, 5, 1440]) {
    await b.pass(Date.parse(b.tasks.get("T1").dueAt) - b.clock);
    assert.equal(b.engine.remind("T1"), true);
    await b.pass(1000);
    assert.deepEqual(b.snoozed.at(-1), ["T1", minutes]);
  }
  await b.pass(Date.parse(b.tasks.get("T1").dueAt) - b.clock);
  b.engine.remind("T1");
  await b.pass(1000);
  assert.deepEqual([b.shown.length, b.called], [5, [["L1", "call:click", "T1"]]]);
  // A delay that could not be written down: said as an error, and nothing pretends it moved.
  b.lead("L2", { contacted: true });
  b.task("T2", "L2", { locked: true });
  b.answers.push("later:5");
  b.engine.remind("T2");
  await b.pass(30 * 1000);
  assert.deepEqual(b.settled.at(-1), ["T2", "error"]);
  assert.deepEqual([Alert.delayOf("later:10"), Alert.delayOf("later"), Alert.delayOf("later:0"), Alert.delayOf("later:abc"), Alert.delayOf("later:2.6")], [10, 5, 5, 5, 3]);
});

test("Callback window: closed stays in her list without a window; unanswered comes back, three times at most; it waits while she is busy", async () => {
  const b = bench({ answers: ["close", "timeout", "timeout", "timeout"], busy: ["a call on the phone", "a call on the phone"] });
  b.lead("L1", { contacted: true });
  b.task("T1", "L1");
  b.engine.remind("T1");
  await b.pass(1000);
  assert.equal(b.shown.length, 0, "she is on a call");
  await b.pass(60 * 1000);
  assert.equal(b.shown.length, 1);
  assert.deepEqual([b.settled, b.called, b.snoozed], [[["T1", "close"]], [], []]);
  assert.equal(b.engine.remind("T1"), false);
  // Nobody at the desk: 45 seconds, then again 5 minutes later, three times in all.
  b.lead("L2", { contacted: true });
  b.task("T2", "L2");
  b.engine.remind("T2");
  await b.pass(1000);
  assert.deepEqual([b.shown.length, b.engine.has("T2")], [2, true]);
  await b.pass(4 * 60 * 1000);
  assert.equal(b.shown.length, 2);
  await b.pass(20 * 60 * 1000);
  assert.deepEqual([b.shown.length, b.engine.has("T2"), b.settled.at(-1)], [4, false, ["T2", "timeout"]]);
  assert.deepEqual(b.called, []);
  // No window on this PC at all: said once, as an error.
  b.lead("L3", { contacted: true });
  b.task("T3", "L3");
  b.answers.push("error");
  b.engine.remind("T3");
  await b.pass(1000);
  assert.deepEqual(b.settled.at(-1), ["T3", "error"]);
});

test("Callback window: not before its hour, not 2 hours after, not when switched off, not for a callback dealt with meanwhile; one window at a time", async () => {
  const b = bench();
  b.lead("L1", { contacted: true });
  b.task("T1", "L1", { dueAt: new Date(b.clock + 60 * 1000).toISOString() });
  assert.equal(b.engine.remind("T1"), false, "not yet its hour");
  b.task("T2", "L1", { dueAt: new Date(b.clock - Alert.CALLBACK_FRESH_MS - 1000).toISOString() });
  assert.equal(b.engine.remind("T2"), false, "too old: it is in her list of late callbacks");
  b.task("T3", "L1");
  b.callbacksOn = false;
  assert.equal(b.engine.remind("T3"), false, "switched off");
  assert.equal(b.engine.remind(""), false);
  assert.equal(b.engine.remind("unknown"), false);
  b.callbacksOn = true;
  // She notes the call in the app while the window is on the screen: its button calls nobody.
  b.answers.push(() => { b.tasks.get("T3").done = true; return "call:click"; });
  b.engine.remind("T3");
  await b.pass(1000);
  assert.deepEqual([b.shown.length, b.called, b.settled], [1, [], []]);
  // Done while it waited its turn: no window at all.
  b.task("T4", "L1");
  b.engine.remind("T4");
  b.tasks.get("T4").done = true;
  await b.pass(1000);
  assert.equal(b.shown.length, 1);
  // A new prospect and a callback together: two windows, one after the other, each its own.
  b.lead("N1");
  b.task("T5", "L1");
  b.answers.push("close", "close");
  b.engine.offer("N1");
  b.engine.remind("T5");
  assert.deepEqual(b.engine.status(), { waiting: 2, showing: false });
  await b.pass(60 * 1000);
  assert.deepEqual(b.shown.slice(1).map((view) => view.theme || "lead").sort(), ["callback", "lead"]);
  // An engine without callbacks (older set-up): reminding is refused, nothing breaks.
  const plain = Alert.create({ leadOf: () => null, fresh: () => false, describe: () => ({}), busy: async () => "", call: async () => {} });
  assert.deepEqual([plain.remind("T1"), plain.has("T1")], [false, false]);
});

test("Callback window: what it says, how it calls, its delays and its try in the settings", async () => {
  const at = Date.parse("2026-12-16T15:00:00Z");
  const info = { name: "Karim B.", phone: "06 12 34 56 78", code: "TFA 3", formation: "Comptabilité", dueAt: new Date(at).toISOString(), time: "15:00", note: "Il veut les prix", usb: true, channel: "whatsapp", alt: true };
  const view = Alert.callbackViewOf(info, { nowMs: at + 42 * 1000 });
  assert.deepEqual([view.sinceSec, view.sub, view.cheer, view.callSub, view.alt], [42, "06 12 34 56 78 · Comptabilité · code pub TFA 3", "Vous avez promis de rappeler à 15:00 : c'est le moment.", "Appel WhatsApp par le téléphone", "Plutôt un appel normal (carte SIM)"]);
  assert.deepEqual(view.laters, [{ label: "Dans 5 min", minutes: 5 }, { label: "Dans 10 min", minutes: 10 }]);
  assert.deepEqual([view.custom.label, view.custom.chips.map((chip) => chip.label), view.custom.max, view.later, view.close], ["Autre durée", ["15 min", "30 min", "1 h"], 1440, "", "Fermer"]);
  assert.deepEqual([view.streakText, view.rankText, view.winStreak, view.note, view.front], ["", "", "", "", true]);
  // Late: said so. Her last call was a normal one: the big button calls like that, WhatsApp is the other way.
  const late = Alert.callbackViewOf({ ...info, channel: "sim" }, { nowMs: at + 12 * 60 * 1000 });
  assert.deepEqual([late.cheer, late.callSub, late.alt], ["Ce rappel était prévu à 15:00 : votre appel est attendu.", "Appel normal par le téléphone", "Plutôt un appel WhatsApp"]);
  // WhatsApp on this PC (no phone on the cable): one way to call, and no name known: the number.
  const pc = Alert.callbackViewOf({ phone: "06 11 11 11 11", dueAt: "not a date", usb: false, alt: false }, { nowMs: at });
  assert.deepEqual([pc.name, pc.sub, pc.alt, pc.callSub, pc.ago, pc.sinceSec, pc.quote, pc.front], ["06 11 11 11 11", "", "", "Appel WhatsApp", "Prévu depuis", 0, "", false]);
  // Its own sound, not the new prospect's; none when she chose no sound.
  assert.match(Alert.callbackViewOf(info, { sound: Alert.soundInfo("") }).sound, /rappel\.wav$/);
  assert.deepEqual([Alert.callbackViewOf(info, { sound: Alert.soundInfo("none") }).sound, Alert.callbackViewOf(info).sound], ["", ""]);
  assert.equal(fs.statSync(Alert.soundInfo("").remind).size > 20000, true);
  // The try: the same window, marked as a try, which calls nobody and moves nothing.
  const b = bench({ answers: ["later:10"] });
  assert.equal(await b.engine.test(info, "callback"), "later:10");
  assert.deepEqual([b.called, b.snoozed, b.settled], [[], [], []]);
  assert.deepEqual([b.shown[0].theme, b.shown[0].note, b.shown[0].idleWaitSec, b.shown[0].front], ["callback", "ESSAI : aucun appel ne part, rien n'est reporté", 0, false]);
});

test("New prospect window: the try in the settings shows it, calls nobody and counts nothing", async () => {
  const b = bench({ answers: ["call:space"] });
  b.stats = { day: DAY, now: 2, later: 0, closed: 0, missed: 0, streak: 2, best: 3 };
  assert.equal(await b.engine.test({ name: "Prospect d'essai", phone: "06 00 00 00 00", at: new Date(b.clock).toISOString(), usb: true }), "call:space");
  assert.deepEqual(b.called, []);
  assert.deepEqual(b.stats, { day: DAY, now: 2, later: 0, closed: 0, missed: 0, streak: 2, best: 3 });
  const [view] = b.shown;
  assert.deepEqual([view.note, view.front, view.idleWaitSec, view.streakText], ["ESSAI : aucun appel ne part", false, 0, "Série ×2"]);
  // What comes from WhatsApp is shown as plain text, shortened.
  const odd = Alert.viewOf({ name: "A\u0000\nB", phone: "06 11 11 11 11", message: "x".repeat(400), at: "not a date" });
  assert.deepEqual([odd.name, odd.quote.length, odd.sinceSec], ["A B", 154, 0]);
});

test("New prospect window: the app's own sound, a sound file of this PC, or none", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-alert-sound-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mine = path.join(dir, "sale.mp3");
  fs.writeFileSync(mine, "not really a sound");
  fs.writeFileSync(path.join(dir, "notes.txt"), "x");

  // The app's own two sounds are there, in the plain format Windows plays without anything else.
  const own = Alert.soundInfo("");
  assert.deepEqual([own.kind, own.missing, path.basename(own.play), path.basename(own.bravo)], ["builtin", false, "nouveau-prospect.wav", "bravo.wav"]);
  assert.equal(path.basename(own.message), "message.wav", "somebody of the list writes again: a sound of its own");
  for (const file of [own.play, own.bravo, own.message]) {
    const head = fs.readFileSync(file).subarray(0, 44);
    assert.deepEqual([head.toString("latin1", 0, 4), head.toString("latin1", 8, 12), head.readUInt16LE(20), head.readUInt16LE(34)], ["RIFF", "WAVE", 1, 16], `${path.basename(file)}: PCM, 16 bits`);
    assert.ok(fs.statSync(file).size > 20000 && fs.statSync(file).size < 400000);
  }
  assert.deepEqual(Alert.soundInfo(undefined).kind, "builtin");

  // Linked by its full path; refused when it is not a sound file of this PC.
  assert.equal(Alert.linkSound(""), "");
  assert.equal(Alert.linkSound("none"), "none");
  assert.equal(Alert.linkSound(`"${mine}"`), mine, "« Copy as path » adds quotes");
  for (const [bad, status] of [["sale.mp3", 400], [path.join(dir, "nothing.mp3"), 400], [path.join(dir, "notes.txt"), 400], [dir, 400]]) {
    assert.throws(() => Alert.linkSound(bad), (error) => error.status === status, bad);
  }
  fs.writeFileSync(path.join(dir, "long.wav"), Buffer.alloc(5 * 1024 * 1024 + 1));
  assert.throws(() => Alert.linkSound(path.join(dir, "long.wav")), (error) => error.status === 413);

  // What the window plays: her file while it is there, the app's own once it is gone, nothing when she said none.
  const linked = Alert.soundInfo(mine);
  assert.deepEqual([linked.kind, linked.name, linked.path, linked.missing, linked.play, linked.bravo], ["file", "sale.mp3", mine, false, mine, own.bravo]);
  fs.rmSync(mine);
  const gone = Alert.soundInfo(mine);
  assert.deepEqual([gone.kind, gone.missing, gone.play], ["file", true, own.play]);
  assert.deepEqual(Alert.soundInfo("none"), { kind: "none", name: "", path: "", missing: false, play: "", bravo: "", remind: "", message: "" });
  const info = { phone: "06 11 11 11 11", at: "" };
  assert.deepEqual([Alert.viewOf(info, { sound: own }).sound, Alert.viewOf(info, { sound: own }).winSound], [own.play, own.bravo]);
  assert.deepEqual([Alert.viewOf(info, { sound: Alert.soundInfo("none") }).sound, Alert.viewOf(info).winSound], ["", ""]);
});

test("New prospect window: its answer is given at once, while the window still says bravo", { skip: process.platform !== "win32" && "the window is a Windows one" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-alert-answer-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A pretend window: it answers, then stays 4 seconds (the bravo screen), then leaves a mark.
  const mark = path.join(dir, "closed.txt");
  const script = path.join(dir, "window.ps1");
  fs.writeFileSync(script, `[Console]::Out.WriteLine("call:space"); [Console]::Out.Flush(); Start-Sleep -Seconds 4; Set-Content -LiteralPath '${mark}' -Value 'closed'\r\n`);
  const view = Alert.viewOf({ phone: "06 11 11 11 11", at: "" }, { test: true });
  const env = { ...process.env };
  delete env.CMCG_AGENT_FAKE_ALERT;
  assert.equal(await Alert.showWindow(view, { script, env }), "call:space");
  assert.equal(fs.existsSync(mark), false, "answered before the window has closed");
  // A window that says nothing at all (it could not start): « error », never a call.
  fs.writeFileSync(script, "exit 3\r\n");
  assert.equal(await Alert.showWindow(view, { script, env }), "error");
  // The callback window's delay comes back as it was chosen.
  fs.writeFileSync(script, `[Console]::Out.WriteLine("later:25")\r\n`);
  assert.equal(await Alert.showWindow(Alert.callbackViewOf({ phone: "06 11 11 11 11", dueAt: "", time: "15:00" }, { test: true }), { script, env }), "later:25");
});

test("Incoming call: its window takes the place of the one on the screen, which comes back after the call", async () => {
  // A pretend screen: each window stays until it is answered or closed from the app.
  const windows = [];
  const show = (view) => { let give; const shown = new Promise((resolve) => { give = resolve; }); shown.stop = (why = "gone") => give(why); windows.push({ view, give }); return shown; };
  let clock = Date.parse("2026-12-16T10:00:00Z");
  const timers = [];
  const logs = [];
  const called = [];
  const lead = { id: "l1", name: "Karim", contacted: false };
  const engine = Alert.create({
    leadOf: (id) => (id === lead.id ? lead : null), fresh: (item) => !item.contacted, describe: (item) => ({ name: item.name, phone: "06 61 22 33 44", at: new Date(clock).toISOString() }),
    busy: async () => "", call: async (item) => { called.push(item.id); item.contacted = true; }, show, log: (line) => logs.push(line), now: () => clock,
    later: (fn, ms) => { const timer = { fn, at: clock + ms }; timers.push(timer); return timer; }, cancel: (timer) => { const at = timers.indexOf(timer); if (at >= 0) timers.splice(at, 1); },
  });
  const tick = async (ms) => { clock += ms; for (const timer of timers.filter((item) => item.at <= clock)) { timers.splice(timers.indexOf(timer), 1); await timer.fn(); } await new Promise((resolve) => setImmediate(resolve)); };
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  assert.equal(engine.offer("l1"), true);
  await tick(0);
  assert.equal(windows.length, 1, "the new prospect window is on the screen");
  // The phone rings: that window leaves (answer « interrupted », nothing counts), the call's window is shown.
  const call = engine.ring({ kind: "whatsapp", name: "Salma", phone: "06 00 00 00 01", status: "RDV", formation: "Compta", known: true });
  await settle();
  assert.equal(windows.length, 2);
  assert.deepEqual([windows[1].view.theme, windows[1].view.badge, windows[1].view.name, windows[1].view.sub, windows[1].view.call, windows[1].view.close, windows[1].view.sound],
    ["incoming", "APPEL WHATSAPP ENTRANT", "Salma", "06 00 00 00 01 · RDV · Compta", "Répondre", "Refuser", ""]);
  assert.ok(logs.some((line) => /put aside, the phone rings/.test(line)));
  assert.deepEqual(called, [], "nobody was called by the window that left");
  assert.equal(engine.status().waiting, 1, "the prospect still waits for its window");
  // The call stops ringing: the app closes its window (« gone »).
  call.close();
  assert.equal(await call.answer, "gone");
  // After the call the prospect's window comes back, and works as before.
  await tick(Alert.RING_BACK_MS + 1000);
  await tick(2000);
  assert.equal(windows.length, 3, "back on the screen");
  assert.equal(windows[2].view.theme, undefined);
  windows[2].give("call:space");
  await settle(); await settle();
  assert.deepEqual(called, ["l1"]);
  // An unknown caller: the number as the title, and what « Refuser » does.
  const unknown = Alert.incomingViewOf({ kind: "sim", name: "", phone: "06 61 00 00 09", known: false });
  assert.deepEqual([unknown.badge, unknown.name, unknown.sub, unknown.lose, unknown.front, unknown.laters.length], ["APPEL ENTRANT", "06 61 00 00 09", "", "« Refuser » : l'appel est coupé", true, 0]);
  assert.equal(Alert.incomingViewOf({ kind: "sim" }).name, "Numéro masqué");
});
