// CMCG Agent (the laptop app in agent-app/) and the CRM side of its reports
// (agent-reports.js): WhatsApp parsing, duplicate-safe capture, the counts-only
// report (no personal data may leave the laptop), CRM validation and storage,
// app keys, the notification listener, and the whole chain over HTTP.
process.env.CRM_SHEET_SYNC = "0";
process.env.CRM_INTEGRATIONS = "0";
process.env.CRM_PUSH = "0";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const Desk = require("../desk");
const AgentReports = require("../agent-reports");
const Capture = require("../agent-app/lib/capture");
const Report = require("../agent-app/lib/report");
const { Listener, toFiletime } = require("../agent-app/lib/listener");
const Winshot = require("../agent-app/lib/winshot");
const Media = require("../agent-app/lib/media");
const Contacts = require("../agent-app/lib/contacts");
const Auth = require("../agent-app/lib/auth");
const Sync = require("../agent-app/lib/sync");
const Backup = require("../agent-app/lib/backup");
const Leads = require("../leads");

let sqlite = null;
try { sqlite = require("node:sqlite"); } catch {}

const souad = { role: "sales", agentId: "ag_s", by: "Souad" };
const CODES = [{ code: "A7", label: "Comptabilité pratique" }, { code: "B3", label: "Comptabilité pratique" }];
const tomorrow = () => Desk.addDays(Desk.casaDay(Date.now()), 1);

function crmState() {
  return AgentReports.normalizeAgentReports({
    agents: [{ id: "ag_s", name: "Souad", active: true }, { id: "ag_w", name: "Wiam", active: true }],
    programs: [{ id: "prg_c", name: "Comptabilité pratique" }],
    campaigns: [{ id: "cmp_1", name: "Comptabilité Tanger", programId: "prg_c" }],
    adSets: [{ id: "ads_1", name: "Tanger Souad", campaignId: "cmp_1", agentId: "ag_s" }],
    creatives: [{ id: "crt_a7", name: "Video", adSetId: "ads_1", code: "A7" }, { id: "crt_b3", name: "Carrousel", adSetId: "ads_1", code: "B3" }],
    outcomes: [], dailyLogs: [], crmLeads: [],
    settings: { desk: { enabled: true } },
  });
}
function laptopState() {
  return Desk.normalizeDesk({
    agents: [{ id: "ag_s", name: "Souad", active: true }],
    programs: [{ id: "prg_c", name: "Comptabilité pratique" }],
    crmLeads: [], students: [], payments: [], outcomes: [], campaigns: [], adSets: [], creatives: [], dailyLogs: [],
    settings: { desk: { enabled: true } },
  });
}
const toastXml = (title, body, { launch = "", attribution = "" } = {}) => `<toast launch="${launch}"><visual><binding template="ToastGeneric"><text>${title}</text><text>${body}</text>${attribution ? `<text placement="attribution">${attribution}</text>` : ""}</binding></visual></toast>`;
const WA_APP = "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App";

// ---------------------------------------------------------------- WhatsApp parsing
test("Phones: OCR look-alikes fixed only inside numbers; titles of unsaved contacts read", () => {
  assert.deepEqual(Capture.phonesIn("Tel O6I2345678 ou +212 6 61-234567", { ocr: true }).map((item) => item.phone), ["212612345678", "212661234567"]);
  assert.equal(Capture.fixOcrDigits("Bonjour Sara, il est OK"), "Bonjour Sara, il est OK", "ordinary words untouched");
  assert.equal(Capture.phoneTitle("+212 6 12-345678 (~Sara)").phone, "212612345678");
  assert.equal(Capture.phoneTitle("Sara Comptabilité"), null, "a saved contact's name is not a number");
});

test("Ad codes: exact match anywhere; OCR look-alikes only early and only when unambiguous", () => {
  assert.equal(Capture.extractCode("Bonjour A7 je veux des infos", CODES), "A7");
  assert.equal(Capture.extractCode("bonjour a7", CODES), "A7", "case-insensitive");
  assert.equal(Capture.extractCode("Bonsoir 83, svp les horaires", CODES), "", "no guessing outside screenshots");
  assert.equal(Capture.extractCode("Bonsoir 83, svp les horaires", CODES, { ocr: true }), "B3", "OCR read B3 as 83");
  assert.equal(Capture.extractCode("je veux des infos sur la formation du 83", CODES, { ocr: true }), "", "look-alikes only in the first words");
  assert.equal(Capture.extractCode("Bonjour 50", [{ code: "S0" }, { code: "5O" }], { ocr: true }), "", "two possible codes: none chosen");
  assert.equal(Capture.extractCode("Bonjour A7", []), "", "no known codes");
});

test("Notifications: WhatsApp Desktop and WhatsApp Web read; other apps, groups and mentions ignored", () => {
  const desktop = Capture.whatsappFromToast(WA_APP, toastXml("+212 6 12-345678", "Bonjour A7 &amp; merci"));
  assert.deepEqual({ phone: desktop.phone, body: desktop.body, browser: desktop.browser }, { phone: "212612345678", body: "Bonjour A7 & merci", browser: false });
  const saved = Capture.whatsappFromToast(WA_APP, toastXml("Sara", "Je passe demain"));
  assert.equal(saved.phone, null);
  assert.equal(saved.title, "Sara", "saved contact: name kept, number unknown");
  const viaJid = Capture.whatsappFromToast(WA_APP, toastXml("Yasmine", "Salam", { launch: "whatsapp://chat?jid=212700112233@s.whatsapp.net" }));
  assert.equal(viaJid.phone, "212700112233", "number taken from the chat id when the title is a name");
  assert.equal(Capture.whatsappFromToast(WA_APP, toastXml("Famille", "Ahmed: on mange à 20h", { launch: "whatsapp://chat?jid=120363000000@g.us" })), null, "group chat");
  assert.equal(Capture.whatsappFromToast(WA_APP, toastXml("3 nouveaux messages", "")), null, "summary toast");
  const web = Capture.whatsappFromToast("MSEdge", toastXml("+212 6 61-234567", "Bonsoir B3", { attribution: "web.whatsapp.com" }));
  assert.equal(web.phone, "212661234567");
  assert.equal(web.browser, true);
  assert.equal(Capture.whatsappFromToast("Chrome", toastXml("+212 6 99-999999", "Ouvrez web.whatsapp.com pour discuter", { attribution: "www.example.com" })), null, "another site mentioning WhatsApp Web");
  assert.equal(Capture.whatsappFromToast("Microsoft.Office.OUTLOOK.EXE.15", toastXml("+212 6 12-345678", "Réunion")), null, "other app");
});

test("Time labels of the chat list: today, yesterday, weekday and date (approximate)", () => {
  const now = Date.parse("2026-12-11T13:00:00Z"); // Casablanca is UTC+0 in December
  assert.deepEqual(Capture.timeLabelToIso("11:42", now), { receivedAt: "2026-12-11T11:42:00.000Z", approx: false });
  assert.deepEqual(Capture.timeLabelToIso("1142", now), { receivedAt: "2026-12-11T11:42:00.000Z", approx: false }, "OCR dropped the colon");
  assert.equal(Capture.timeLabelToIso("23:50", now).receivedAt, "2026-12-10T23:50:00.000Z", "a time later than now is yesterday's");
  assert.deepEqual(Capture.timeLabelToIso("Hier", now), { receivedAt: "2026-12-10T12:00:00.000Z", approx: true });
  assert.equal(Capture.timeLabelToIso("09/12/2026", now).receivedAt.slice(0, 10), "2026-12-09");
  assert.equal(Capture.timeLabelToIso("", now), null);
});

test("Screenshot sweep: the chat-list OCR fixture gives numbers, previews, times and codes", () => {
  const ocr = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "agent-chatlist-ocr.json"), "utf8"));
  const items = Capture.parseChatList(ocr, CODES, Date.parse("2026-12-11T13:00:00Z"));
  assert.equal(items.length, 5);
  assert.deepEqual(items.map((item) => item.phone), ["212612345678", "212700112233", null, "212661234567", "33612345678"]);
  assert.deepEqual(items.map((item) => item.code), ["A7", "", "", "B3", ""], "B3 recovered from the OCR's '83'");
  assert.equal(items[2].name, "Sara Comptabilité", "saved contact: name only");
  assert.equal(items[0].receivedAt, "2026-12-11T11:42:00.000Z");
  assert.ok(items[4].warning, "foreign number flagged");
  assert.match(items[1].preview, /combien la formation/);
});

// ---------------------------------------------------------------- the report (laptop side)
function workedDay() {
  const state = laptopState();
  const created = (body) => Desk.createProspect(state, body, souad).lead;
  const a = created({ phone: "0612345678", name: "Yasmine Benali", channel: "WhatsApp", adCode: "A7", capture: "listener", firstMessage: "Bonjour A7 je veux des infos", receivedAt: new Date(Date.now() - 20 * 60000).toISOString() });
  const b = created({ phone: "0661234567", channel: "WhatsApp", adCode: "B3", capture: "sweep", firstMessage: "Bonsoir B3, svp les horaires" });
  const c = created({ phone: "0700112233", name: "Karim", channel: "WhatsApp" });
  Desk.applyAction(state, a, { action: "rdv", at: `${tomorrow()}T15:00`, note: "vient avec sa soeur" }, souad);
  Desk.applyAction(state, a, { action: "registered", note: "paiement samedi" }, souad);
  Desk.applyAction(state, b, { action: "no_answer" }, souad);
  Desk.applyAction(state, b, { action: "interested" }, souad);
  Desk.applyAction(state, c, { action: "not_interested", reason: "Prix", note: "trop cher pour lui" }, souad);
  Desk.logTap(state, a, "whatsapp", souad);
  // A prospect from two days ago writes again.
  const d = created({ phone: "0612000002", channel: "WhatsApp", firstMessage: "Salam" });
  const old = new Date(Date.now() - 2 * 86400000).toISOString();
  d.createdAt = old;
  d.history.forEach((item) => { item.at = old; });
  assert.equal(Desk.recordRecontact(state, d, { at: new Date().toISOString(), message: "Finalement je veux venir", capture: "listener" }, souad).recorded, true);
  return { state, a, b, c, d };
}

test("Report: counts only — no number, name, message, note or id leaves the laptop", () => {
  const { state, a, b, c, d } = workedDay();
  const report = Report.buildReport(state, { codes: CODES, health: { listener: "on" } });
  const text = JSON.stringify(report);
  assert.doesNotMatch(text, /\d{8,}/, "no phone-like digit run");
  for (const secret of ["612345678", "661234567", "700112233", "Yasmine", "Benali", "Karim", "Bonjour A7", "horaires", "soeur", "samedi", "trop cher", "Finalement", "Salam", a.id, b.id, c.id, d.id]) {
    assert.ok(!text.includes(secret), `report leaks ${secret}`);
  }
  const row = (code) => report.activity.find((item) => item.code === code);
  assert.equal(row("A7").leads, 1);
  assert.equal(row("A7").listener, 1);
  assert.equal(row("A7").booked, 1);
  assert.equal(row("A7").registered, 1, "registration declared by the agent");
  assert.equal(row("A7").waTaps, 1);
  assert.equal(row("B3").sweep, 1);
  assert.equal(row("B3").attempts, 2);
  assert.equal(row("B3").contacted, 1, "one person, two calls");
  assert.equal(row("B3").reached, 1, "answered on the second call");
  assert.equal(report.activity.find((item) => item.code === "" && item.notInterested).notInterested, 1);
  assert.equal(report.activity.reduce((sum, item) => sum + item.recontacts, 0), 1, "wrote again after 2 days");
  assert.deepEqual(report.lostReasons.map((item) => item.reason), ["Prix"]);
  assert.equal(report.snapshot.pendingRegistrations, 1);
  assert.deepEqual(report.outcomes.filter((item) => item.code === "A7").map((item) => item.type).sort(), ["booked", "registered"]);
  // The CRM accepts exactly what the laptop sends.
  const accepted = AgentReports.validateReport(crmState(), report, Desk.configOf(state).lostReasons);
  assert.equal(accepted.activity.length, report.activity.length);
});

test("Report: a person called on two different days is contacted once, on the first day", () => {
  const state = laptopState();
  const { lead } = Desk.createProspect(state, { phone: "0612000001", adCode: "A7" }, souad);
  Desk.applyAction(state, lead, { action: "no_answer" }, souad);
  Desk.applyAction(state, lead, { action: "interested" }, souad);
  const yesterday = new Date(Date.now() - 86400000).toISOString();
  lead.createdAt = yesterday;
  lead.history.find((item) => item.type === "attempt").at = yesterday;
  const report = Report.buildReport(state, { codes: CODES });
  const total = (field) => report.activity.reduce((sum, item) => sum + item[field], 0);
  assert.equal(total("attempts"), 2);
  assert.equal(total("contacted"), 1);
  assert.equal(total("reached"), 1);
  assert.equal(report.activity.find((item) => item.day === Desk.casaDay(yesterday)).contacted, 1);
});

test("Report: a WhatsApp intro is a first contact, not a call and not an answer", () => {
  const state = laptopState();
  const { lead } = Desk.createProspect(state, { phone: "0612000090", channel: "WhatsApp", adCode: "A7" }, souad);
  Desk.applyAction(state, lead, { action: "wa_intro" }, souad);
  const row = Report.buildReport(state, { codes: CODES }).activity.find((item) => item.code === "A7");
  assert.equal(row.contacted, 1);
  assert.equal(row.reached, 0, "nobody answered yet");
  assert.equal(row.attempts, 0, "no call was made");
});

test("Contacts file: names shown by WhatsApp matched to numbers, nothing guessed", () => {
  const vcf = [
    "BEGIN:VCARD", "VERSION:2.1", "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Benali;Sa=C3=AFda;;;", "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Sa=C3=AFda Benali", "TEL;HOME:0522 11 22 33", "TEL;CELL:06 12 34 56 78", "END:VCARD",
    "BEGIN:VCARD", "VERSION:3.0", "FN:Fatima Zahra Benjelloun", "TEL;TYPE=CELL:+212 7 00 11 22 33", "END:VCARD",
    "BEGIN:VCARD", "VERSION:3.0", "FN:Amine", "TEL:0611111111", "END:VCARD",
    "BEGIN:VCARD", "VERSION:3.0", "FN:Amine", "TEL:0622222222", "END:VCARD",
    "BEGIN:VCARD", "VERSION:3.0", "FN:Sans numéro", "END:VCARD",
  ].join("\r\n");
  const fromVcf = Contacts.parseContacts(vcf);
  assert.equal(fromVcf.length, 4);
  assert.deepEqual(fromVcf[0], { name: "Saïda Benali", phone: "06 12 34 56 78" }, "a mobile before a landline");
  const result = Contacts.matchNames(fromVcf, ["saida benali 🌸", "Fatima Zahra Benj…", "Amine", "Inconnu"]);
  assert.equal(result.matches["saida benali 🌸"], "06 12 34 56 78", "accents and emojis do not count");
  assert.equal(result.matches["Fatima Zahra Benj…"], "+212 7 00 11 22 33", "a name cut by WhatsApp");
  assert.deepEqual(result.ambiguous, ["Amine"], "two contacts with the same name: not guessed");
  assert.deepEqual(result.missing, ["Inconnu"]);
  const csv = "Name,Given Name,Family Name,Phone 1 - Type,Phone 1 - Value\r\n,Yasmine,El Idrissi,Mobile,\"+212 661-234567 ::: 0539 00 00 00\"\r\n\"Prof, Karim\",,,Mobile,0700112233\r\n";
  assert.deepEqual(Contacts.parseContacts(csv), [{ name: "Yasmine El Idrissi", phone: "+212 661-234567" }, { name: "Prof, Karim", phone: "0700112233" }]);
  assert.deepEqual(Contacts.parseContacts("pas un fichier de contacts"), []);
});

test("Report: people imported from old WhatsApp lists are not leads of the day", () => {
  const state = laptopState();
  Desk.createProspect(state, { phone: "0612000091", channel: "WhatsApp", adCode: "A7" }, souad);
  Desk.importWhatsAppList(state, { kind: "old_rdv", label: "RDV", rows: [{ phone: "0612000092" }, { phone: "0612000093" }] }, souad);
  const report = Report.buildReport(state, { codes: CODES });
  assert.equal(report.activity.reduce((sum, item) => sum + item.leads, 0), 1);
  assert.equal(report.snapshot.openLeads, 1);
  assert.equal(report.snapshot.awaitingFirstContact, 1);
});

test("First reply counts opening hours only (11:00-20:00)", () => {
  const hours = { open: "11:00", close: "20:00" };
  const night = Date.parse(Desk.casaToUtc("2026-12-10T23:00"));
  assert.equal(Report.businessMinutes(night, Date.parse(Desk.casaToUtc("2026-12-11T11:05")), hours), 5);
  assert.equal(Report.businessMinutes(Date.parse(Desk.casaToUtc("2026-12-11T19:50")), Date.parse(Desk.casaToUtc("2026-12-12T11:10")), hours), 20);
});

// ---------------------------------------------------------------- the CRM side
const baseReport = (extra = {}) => ({ version: 1, app: "1.0.0", generatedAt: new Date().toISOString(), from: "2026-12-01", to: "2026-12-11", activity: [], outcomes: [], lostReasons: [], ...extra });
const reasons = Desk.DEFAULT_CONFIG.lostReasons;
function refused(body, pattern) {
  assert.throws(() => AgentReports.validateReport(crmState(), body, reasons), (error) => error instanceof AgentReports.ReportError && error.status === 400 && pattern.test(error.message));
}

test("CRM validation: personal data, text in counts, wrong windows and versions are refused", () => {
  refused(baseReport({ activity: [{ day: "2026-12-11", code: "A7", leads: 1, phone: "0612345678" }] }), /unexpected field.*phone/);
  refused(baseReport({ leads: [{ name: "Sara" }] }), /unexpected field/);
  refused(baseReport({ activity: [{ day: "2026-12-11", code: "A7", leads: "0612345678 Sara" }] }), /whole numbers/);
  refused(baseReport({ activity: [{ day: "2026-12-11", code: "A7", leads: 1.5 }] }), /whole numbers/);
  refused(baseReport({ activity: [{ day: "2026-11-01", code: "A7", leads: 1 }] }), /outside the report window/);
  refused(baseReport({ from: "2026-01-01" }), /200 days/);
  refused(baseReport({ version: 2 }), /version/);
  refused(baseReport({ snapshot: { openLeads: 3, names: "x" } }), /unexpected field/);
  refused(baseReport({ health: { listener: "on", lastError: "Sara n'a pas répondu" } }), /error code/);
  refused(baseReport({ activity: [{ day: "2026-12-11", code: "A7 Sara", leads: 1 }] }), /ad code/);
});

test("CRM validation: unknown codes count as 'no code', unknown reasons as 'Autre'", () => {
  const accepted = AgentReports.validateReport(crmState(), baseReport({
    activity: [{ day: "2026-12-11", code: "Z9", leads: 2 }, { day: "2026-12-11", code: "", leads: 1 }],
    lostReasons: [{ day: "2026-12-11", reason: "Il habite chez Sara", count: 1 }],
  }), reasons);
  assert.deepEqual(accepted.activity.map((row) => [row.code, row.leads]), [["", 3]], "merged into the no-code row");
  assert.deepEqual(accepted.lostReasons, [{ day: "2026-12-11", reason: "Autre", count: 1 }]);
});

test("CRM storage: anonymous outcomes on the ad, replaced (not doubled) on every report", () => {
  const state = crmState();
  const agent = state.agents[0];
  state.outcomes.push({ id: "out_manual", type: "booked", assignmentLevel: "agent", agentId: "ag_s", date: "2026-12-05", personName: "Saisie manuelle" });
  state.agentReports.ag_s = { activity: [{ day: "2026-10-01", code: "", leads: 4 }], lostReasons: [] };
  const report = baseReport({
    activity: [{ day: "2026-12-11", code: "A7", leads: 2, booked: 1 }],
    outcomes: [{ date: "2026-12-11", sourceDate: "2026-12-10", code: "A7", type: "booked", count: 1 }, { date: "2026-12-11", sourceDate: "2026-12-10", code: "", type: "registered", count: 1 }],
  });
  const apply = () => AgentReports.applyReport(state, agent, AgentReports.validateReport(state, report, reasons));
  apply();
  apply();
  const fromApp = state.outcomes.filter((item) => item.source === "agent_app");
  assert.equal(fromApp.length, 2, "same report twice: still 2 outcomes");
  const onAd = fromApp.find((item) => item.type === "booked");
  assert.deepEqual([onAd.assignmentLevel, onAd.creativeId, onAd.adSetId, onAd.campaignId, onAd.agentId], ["ad", "crt_a7", "ads_1", "cmp_1", "ag_s"]);
  assert.equal(fromApp.find((item) => item.type === "registered").assignmentLevel, "agent", "no code: counted for the agent only");
  assert.ok(fromApp.every((item) => item.personName === "" && item.phone === ""), "anonymous");
  assert.ok(state.outcomes.some((item) => item.id === "out_manual"), "manual outcomes untouched");
  assert.ok(state.agentReports.ag_s.activity.some((row) => row.day === "2026-10-01"), "history outside the window kept");
  // A correction (the RDV was cancelled) replaces the previous numbers.
  AgentReports.applyReport(state, agent, AgentReports.validateReport(state, baseReport({ outcomes: [] }), reasons));
  assert.equal(state.outcomes.filter((item) => item.source === "agent_app").length, 0);
});

test("App keys: shown once, stored hashed, revocable, refused for inactive agents", () => {
  const state = crmState();
  const { key } = AgentReports.createAppKey(state, "ag_s");
  assert.match(key, /^cmcg_[A-Za-z0-9_-]{32}$/);
  assert.ok(!JSON.stringify(state).includes(key), "only the hash is stored");
  assert.equal(AgentReports.agentForKey(state, key)?.id, "ag_s");
  assert.equal(AgentReports.agentForKey(state, `${key}x`), null);
  assert.equal(AgentReports.agentForKey(state, "Bearer whatever"), null);
  const second = AgentReports.createAppKey(state, "ag_s").key;
  assert.equal(AgentReports.agentForKey(state, key), null, "a replaced key stops working");
  state.agents[0].active = false;
  assert.equal(AgentReports.agentForKey(state, second), null, "inactive agent");
  state.agents[0].active = true;
  assert.deepEqual(AgentReports.revokeAppKey(state, "ag_s"), { revoked: true });
  assert.equal(AgentReports.agentForKey(state, second), null);
});

// ---------------------------------------------------------------- the listener
function fakeNotificationDb(file) {
  const db = new sqlite.DatabaseSync(file);
  db.exec(`CREATE TABLE NotificationHandler (RecordId INTEGER PRIMARY KEY, PrimaryId TEXT);
    CREATE TABLE Notification (Id INTEGER PRIMARY KEY, HandlerId INTEGER, Type TEXT, Payload BLOB, ArrivalTime INTEGER);
    INSERT INTO NotificationHandler VALUES (1, '${WA_APP}'), (2, 'Microsoft.Office.OUTLOOK.EXE.15'), (3, 'Chrome');`);
  let next = 1;
  const add = (handler, xml, atMs = Date.now(), type = "toast") => {
    db.prepare("INSERT INTO Notification (Id, HandlerId, Type, Payload, ArrivalTime) VALUES (?, ?, ?, ?, ?)").run(next++, handler, type, Buffer.from(xml, "utf8"), toFiletime(atMs));
  };
  return { db, add };
}

test("Listener: reads only WhatsApp toasts from the notification list, each one once", { skip: !sqlite && "node:sqlite unavailable" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-wpn-"));
  const file = path.join(dir, "wpndatabase.db");
  const fake = fakeNotificationDb(file);
  t.after(() => { fake.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  fake.add(1, toastXml("+212 6 12-345678", "Bonjour A7"), Date.now() - 60000);
  fake.add(2, toastXml("+212 6 99-999999", "Réunion à 15h"));
  fake.add(3, toastXml("+212 6 88-888888", "web.whatsapp.com est cité ici", { attribution: "www.example.com" }));
  fake.add(1, toastXml("Famille", "On mange à 20h", { launch: "whatsapp://chat?jid=120363000000@g.us" }));
  fake.add(1, toastXml("+212 6 77-777777", "Ancien message"), Date.now() - 13 * 3600 * 1000);
  let cursor = null;
  const seen = [];
  const listener = new Listener({ dbPath: file, getCursor: () => cursor, setCursor: (value) => { cursor = value; }, onMessage: (message) => { seen.push(message); } });
  listener.sqlite = sqlite;
  await listener.poll();
  assert.deepEqual(seen.map((item) => item.phone), ["212612345678"], "WhatsApp only, no group, nothing older than 12 h on the first run");
  assert.equal(listener.status.listener, "on");
  assert.ok(Math.abs(Date.parse(seen[0].at) - (Date.now() - 60000)) < 5000, "arrival time kept");
  await listener.poll();
  assert.equal(seen.length, 1, "a second read never doubles");
  fake.add(1, toastXml("Sara", "Je passe demain"));
  await listener.poll();
  assert.equal(seen.length, 2);
  assert.equal(seen[1].title, "Sara");
  // The test screen counts WhatsApp notifications: one person's messages, plus groups
  // and summaries (not prospects); other apps and the app's own reminders are not counted.
  const before = { ...listener.seen };
  fake.add(1, toastXml("3 nouveaux messages", "WhatsApp"));
  fake.add(1, toastXml("+212 6 55-443322", "Bonjour B3"));
  fake.add(3, toastXml("Rappel : appeler Sara", "Ce matin", { attribution: "127.0.0.1:4820" }));
  fake.add(2, toastXml("Réunion", "+212 6 11-111111 à 15h"));
  await listener.poll();
  assert.equal(seen.length, 3, "only the person's message");
  assert.equal(seen[2].phone, "212655443322");
  assert.deepEqual([listener.seen.notifications - before.notifications, listener.seen.messages - before.messages], [2, 1], "WhatsApp notifications counted for the test screen");
  const missing = new Listener({ dbPath: path.join(dir, "absent.db"), getCursor: () => null, setCursor: () => {}, onMessage: () => {} });
  missing.sqlite = sqlite;
  await missing.poll();
  assert.equal(missing.status.lastError, "db-missing");
});

// ---------------------------------------------------------------- HTTP, end to end
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}
test("Built-in capture: frame validated, OCR positions of the x2 image brought back to window pixels", () => {
  assert.deepEqual(Winshot.cleanArea({ left: 90.4, top: 250, right: 690, width: 1600, height: 1000 }), { left: 90, top: 250, right: 690, width: 1600, height: 1000 });
  assert.equal(Winshot.cleanArea({ left: 90, top: 250, right: 1700, width: 1600, height: 1000 }), null, "wider than the window");
  assert.equal(Winshot.cleanArea({ left: 600, top: 250, right: 90, width: 1600, height: 1000 }), null, "inverted");
  assert.equal(Winshot.cleanArea({ left: 90, top: 950, right: 690, width: 1600, height: 1000 }), null, "nothing left under the top");
  assert.equal(Winshot.cleanArea({ left: "x", top: 0, right: 600, width: 1600, height: 1000 }), null);
  assert.equal(Winshot.cleanArea(null), null);
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "agent-chatlist-ocr.json"), "utf8"));
  const doubled = { ...fixture, width: fixture.width * 2, height: fixture.height * 2, lines: fixture.lines.map((line) => ({ ...line, x: line.x * 2, y: line.y * 2, w: line.w * 2, h: line.h * 2 })) };
  const now = Date.parse("2026-12-11T12:00:00Z");
  const direct = Capture.parseChatList(fixture, CODES, now);
  assert.deepEqual(Capture.parseChatList(Winshot.scaleOcr(doubled, 2), CODES, now), direct, "same chats as the screenshot at normal size");
  assert.deepEqual(Winshot.scaleOcr(doubled, 2).lines, fixture.lines, "positions halved back");
  assert.equal(Winshot.scaleOcr(doubled, 2).width, fixture.width);
  assert.equal(Winshot.scaleOcr(fixture, 1), fixture);
  assert.equal(Media.extOf("Vidéo.MP4"), "mp4");
  assert.equal(Media.extOf("brochure.pdf"), "pdf");
  assert.equal(Media.extOf("photo.exe"), "");
  assert.equal(Media.extOf("noext"), "");
});

function startProcess(script, env, readyText) {
  // The app never writes its daily files into the real Documents folder during tests.
  const sandbox = env.CMCG_AGENT_HOME ? { CMCG_AGENT_EXPORT_DIR: path.join(env.CMCG_AGENT_HOME, "exports"), CMCG_AGENT_HEADLESS: "1" } : {};
  const child = spawn(process.execPath, ["--no-warnings", script], { env: { ...process.env, ...sandbox, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`${path.basename(script)} start timed out`)), 10000);
    child.stdout.on("data", (chunk) => { if (String(chunk).includes(readyText)) { clearTimeout(timeout); resolve(child); } });
    child.once("exit", (code) => { clearTimeout(timeout); reject(new Error(`${path.basename(script)} exited early with code ${code}`)); });
  });
}
const ADMIN = { Authorization: `Basic ${Buffer.from("admin:admin-secret").toString("base64")}` };
async function json(url, { method = "GET", headers = {}, body } = {}) {
  const response = await fetch(url, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: response.status, data, cookie: (response.headers.get("set-cookie") || "").split(";")[0] };
}
function rawRequest(port, { method = "GET", pathName = "/", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: pathName, headers }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    req.on("error", reject);
    req.end();
  });
}
async function waitFor(check, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise((resolve) => setTimeout(resolve, 150)); }
  return null;
}

test("End to end: laptop app captures, works locally behind a login and copies every prospect to the CRM, read-only there", { skip: !sqlite && "node:sqlite unavailable" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-agent-e2e-"));
  const crmFile = path.join(dir, "crm.json");
  fs.writeFileSync(crmFile, JSON.stringify(crmState()));
  const children = [];
  const wpn = path.join(dir, "wpndatabase.db");
  const fake = fakeNotificationDb(wpn);
  t.after(() => { children.forEach((child) => child.kill()); fake.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const crmPort = await freePort();
  children.push(await startProcess(path.join(__dirname, "..", "server.js"), {
    PORT: String(crmPort), CRM_DATA_FILE: crmFile, CRM_USER: "admin", CRM_PASSWORD: "admin-secret",
    CRM_SALES_USER: "wiam-login", CRM_SALES_PASSWORD: "wiam-secret", CRM_SALES_AGENT: "Wiam",
    CRM_MANAGER_USER: "chef", CRM_MANAGER_PASSWORD: "chef-secret",
    DB_HOST: "", DB_USER: "", DB_PASSWORD: "", DB_NAME: "", SALES_DESK_DISABLED: "",
  }, "CMCG CRM running"));
  const crm = `http://127.0.0.1:${crmPort}`;
  const WIAM = { Authorization: `Basic ${Buffer.from("wiam-login:wiam-secret").toString("base64")}` };
  const CHEF = { Authorization: `Basic ${Buffer.from("chef:chef-secret").toString("base64")}` };

  // Keys: admin only.
  assert.equal((await json(`${crm}/api/agent-app-keys`, { method: "POST", headers: { ...WIAM, "X-CMCG-Desk": "1" }, body: { agentId: "ag_s" } })).status, 403);
  assert.equal((await json(`${crm}/api/agent-app-keys`, { method: "POST", headers: { ...CHEF, "X-CMCG-Desk": "1" }, body: { agentId: "ag_s" } })).status, 403);
  const made = await json(`${crm}/api/agent-app-keys`, { method: "POST", headers: { ...ADMIN, "X-CMCG-Desk": "1" }, body: { agentId: "ag_s" } });
  assert.equal(made.status, 201, made.data.error);
  const key = made.data.key;
  assert.equal((await json(`${crm}/api/agent-app/config`, { headers: { Authorization: "Bearer cmcg_wrong" } })).status, 401);
  const salesState = await json(`${crm}/api/state`, { headers: WIAM });
  assert.ok(!JSON.stringify(salesState.data).includes("appKeyHash"), "key hashes never reach a sales login");
  assert.equal((await json(`${crm}/api/agent-reports`, { headers: WIAM })).status, 403);

  // A WhatsApp message arrives before the app is connected: it must not be lost.
  fake.add(1, toastXml("+212 6 12-345678", "Bonjour A7 je veux des infos"), Date.now() - 5 * 60000);

  const appPort = await freePort();
  const home = path.join(dir, "agent-home");
  children.push(await startProcess(path.join(__dirname, "..", "agent-app", "server.js"), {
    CMCG_AGENT_HOME: home, CMCG_AGENT_PORT: String(appPort), CMCG_AGENT_WPN_DB: wpn, CMCG_AGENT_TEST_APP: "",
    CMCG_AGENT_FAKE_CLIPBOARD: path.join(dir, "clipboard.txt"), CMCG_AGENT_MEDIA_DIR: path.join(dir, "CMCG Médias"),
    CMCG_AGENT_FAKE_WACALL: path.join(dir, "wacall.txt"), CMCG_AGENT_FAKE_WASEND: path.join(dir, "wasend.txt"),
  }, "CMCG Agent"));
  const app = `http://127.0.0.1:${appPort}`;
  const HDR = { "X-CMCG-Desk": "1" };
  assert.equal((await json(`${app}/api/desk/leads`)).status, 409, "not connected yet");
  assert.equal(await rawRequest(appPort, { pathName: "/api/agent/status", headers: { Host: `evil.example:${appPort}` } }), 403, "foreign Host refused");
  assert.equal((await json(`${app}/api/agent/setup`, { method: "POST", body: { crmUrl: crm, key } })).status, 403, "write without the app header refused");
  assert.equal((await json(`${app}/api/agent/setup`, { method: "POST", headers: { ...HDR, Origin: "https://evil.example" }, body: { crmUrl: crm, key } })).status, 403, "cross-site write refused");
  const noAdmin = await json(`${app}/api/agent/setup`, { method: "POST", headers: HDR, body: { crmUrl: crm, key } });
  assert.deepEqual([noAdmin.status, noAdmin.data.field], [400, "adminPassword"], "the first connection chooses the admin password");
  assert.equal((await json(`${app}/api/agent/setup`, { method: "POST", headers: HDR, body: { crmUrl: crm, key: "cmcg_wrong", adminPassword: "admin-pass-1" } })).status, 401);
  const setup = await json(`${app}/api/agent/setup`, { method: "POST", headers: HDR, body: { crmUrl: crm, key, adminPassword: "admin-pass-1" } });
  assert.equal(setup.status, 200, setup.data.error);
  assert.equal(setup.data.agent.name, "Souad");
  assert.equal(setup.data.user.role, "admin", "whoever connects the PC is its admin");
  assert.equal((await json(`${app}/api/agent/setup`, { method: "POST", headers: HDR, body: { crmUrl: crm, key } })).status, 401, "once connected, nobody logged out can connect it again");
  // Souad creates her access and says the PC's prospects are hers.
  const reg = await json(`${app}/api/auth/register`, { method: "POST", headers: HDR, body: { name: "Souad", username: "souad", password: "souad-pass", claim: true } });
  assert.equal(reg.status, 201, reg.data.error);
  assert.deepEqual([reg.data.linked, reg.data.user.agentId], ["laptop", "ag_s"]);
  const LOCAL = { ...HDR, Cookie: reg.cookie };

  const dataFile = path.join(home, "data", "agent-data.json");
  const captured = await waitFor(() => {
    try { return JSON.parse(fs.readFileSync(dataFile, "utf8")).crmLeads.find((lead) => lead.capture === "listener"); } catch { return null; }
  });
  assert.ok(captured, "the message received before setup was captured");
  assert.equal(captured.phone, "212612345678");
  assert.equal(captured.adCode, "A7");
  const manual = await json(`${app}/api/desk/leads`, { method: "POST", headers: LOCAL, body: { phone: "0700112233", name: "Yasmine Benali", adCode: "A7" } });
  assert.equal(manual.status, 201, manual.data.error);
  const dupe = await json(`${app}/api/desk/leads`, { method: "POST", headers: LOCAL, body: { phone: "+212612345678" } });
  assert.equal(dupe.status, 409, "the duplicate checker stops a second record");

  // WhatsApp messages come from the CRM settings; opening one is logged, never "sent".
  const desk = await json(`${app}/api/desk/data`, { headers: LOCAL });
  assert.equal(desk.data.config.messages.length, Desk.DEFAULT_CONFIG.messages.length, "templates reach the laptop");
  const tapped = await json(`${app}/api/desk/leads/${manual.data.lead.id}/tap`, { method: "POST", headers: LOCAL, body: { channel: "whatsapp", template: "bienvenue" } });
  assert.equal(tapped.data.lead.lastMessage.id, "bienvenue");
  assert.equal(tapped.data.history.at(-1).label, "Premier message");

  // Centre media: the "CMCG Médias" folder, read as it is; files keep their names.
  const mediaDir = path.join(dir, "CMCG Médias");
  let status = (await json(`${app}/api/agent/status`, { headers: LOCAL })).data;
  assert.equal(status.mediaDir, mediaDir, "the folder is created at start");
  fs.writeFileSync(path.join(mediaDir, "localisation-plan.jpg"), Buffer.alloc(512, 1)); // dropped in by hand (or a synced Drive folder)
  fs.writeFileSync(path.join(mediaDir, "notes.txt"), "not a media file");
  const upload = (name, bytes, headers = LOCAL) => fetch(`${app}/api/agent/media?name=${encodeURIComponent(name)}`, { method: "POST", headers: { ...headers, "Content-Type": "application/octet-stream" }, body: bytes }).then(async (res) => ({ status: res.status, data: await res.json() }));
  assert.equal((await upload("setup.exe", Buffer.from("MZ"))).status, 400, "programs refused");
  assert.equal((await upload("video.mp4", Buffer.from("x"), {})).status, 403, "upload without the app header refused");
  const video = await upload("localisation-video.mp4", Buffer.alloc(2048, 7));
  assert.equal(video.status, 200, video.data.error);
  assert.equal(video.data.item.kind, "video");
  assert.equal(fs.statSync(path.join(mediaDir, "localisation-video.mp4")).size, 2048, "copied into the folder under its own name");
  assert.equal((await upload("localisation-video.mp4", Buffer.alloc(16, 2))).data.item.name, "localisation-video (2).mp4", "an existing file is never overwritten");
  status = (await json(`${app}/api/agent/status`, { headers: LOCAL })).data;
  assert.deepEqual(status.media.map((item) => item.name), ["localisation-plan.jpg", "localisation-video (2).mp4", "localisation-video.mp4"], "media files only, in name order");
  // The files a template names, several at once, to the clipboard (the agent pastes them).
  const plan = status.media.find((item) => item.name === "localisation-plan.jpg");
  const clip = await json(`${app}/api/agent/media/clipboard`, { method: "POST", headers: LOCAL, body: { ids: [plan.id, video.data.item.id] } });
  assert.equal(clip.status, 200, clip.data.error);
  assert.equal(fs.readFileSync(path.join(dir, "clipboard.txt"), "utf8"), [path.join(mediaDir, "localisation-plan.jpg"), path.join(mediaDir, "localisation-video.mp4")].join("\n"), "the files themselves, in order");
  assert.equal((await json(`${app}/api/agent/media/clipboard`, { method: "POST", headers: LOCAL, body: { ids: ["m_0123456789"] } })).status, 404);
  assert.equal((await json(`${app}/api/agent/media/clipboard`, { method: "POST", body: { ids: [plan.id] } })).status, 403, "clipboard only from the app");
  assert.equal((await json(`${app}/api/agent/media/folder`, { method: "POST", headers: LOCAL, body: { path: "relative\\folder" } })).status, 400, "a full path only");

  // A saved contact (name, no number) is heard and listed; the agent adds it with its number.
  fake.add(1, toastXml("Tante Fatima", "Bonjour A7, c'est pour ma fille"));
  const heardItem = await waitFor(async () => (await json(`${app}/api/agent/status`, { headers: LOCAL })).data.heard.find((item) => item.who === "Tante Fatima"));
  assert.ok(heardItem, "a saved contact appears in the listener log");
  assert.deepEqual([heardItem.saved, heardItem.outcome, heardItem.code], [true, "saved", "A7"]);
  assert.equal(JSON.parse(fs.readFileSync(dataFile, "utf8")).crmLeads.length, 2, "nothing created without a number");
  assert.equal((await json(`${app}/api/agent/heard/${heardItem.id}/add`, { method: "POST", headers: LOCAL, body: { phone: "12" } })).status, 400);
  const addedSaved = await json(`${app}/api/agent/heard/${heardItem.id}/add`, { method: "POST", headers: LOCAL, body: { phone: "0655001122" } });
  assert.equal(addedSaved.status, 200, addedSaved.data.error);
  const fatima = JSON.parse(fs.readFileSync(dataFile, "utf8")).crmLeads.find((lead) => lead.id === addedSaved.data.leadId);
  assert.deepEqual([fatima.phone, fatima.name, fatima.adCode, fatima.capture], ["212655001122", "Tante Fatima", "A7", "listener"]);
  assert.equal((await json(`${app}/api/agent/heard/h0unknown/add`, { method: "POST", headers: LOCAL, body: { phone: "0655001123" } })).status, 404);

  // One-click WhatsApp call (fake mode: no WhatsApp, no click): the number comes from
  // the lead on this laptop; never for someone who asked not to be contacted.
  const waCall = await json(`${app}/api/agent/wacall`, { method: "POST", headers: LOCAL, body: { leadId: manual.data.lead.id } });
  assert.equal(waCall.status, 200, waCall.data.error);
  assert.equal(waCall.data.called, true);
  assert.equal(fs.readFileSync(path.join(dir, "wacall.txt"), "utf8"), "212700112233\n");
  const waTest = await json(`${app}/api/agent/wacall`, { method: "POST", headers: LOCAL, body: { leadId: manual.data.lead.id, test: true } });
  assert.deepEqual([waTest.status, waTest.data.called, waTest.data.reason], [200, false, "dry-run"], "test mode never calls");
  assert.equal(waTest.data.chat, undefined, "the chat name read on screen stays in the app");
  assert.equal(fs.readFileSync(path.join(dir, "wacall.txt"), "utf8"), "212700112233\n");
  assert.equal((await json(`${app}/api/agent/wacall`, { method: "POST", body: { leadId: manual.data.lead.id } })).status, 403, "only from the app");
  assert.equal((await json(`${app}/api/agent/wacall`, { method: "POST", headers: LOCAL, body: { leadId: "nope" } })).status, 404);
  const refused = await json(`${app}/api/desk/leads/${fatima.id}/action`, { method: "POST", headers: LOCAL, body: { action: "not_interested", reason: "Prix", doNotContact: true } });
  assert.equal(refused.status, 200, refused.data.error);
  assert.equal((await json(`${app}/api/agent/wacall`, { method: "POST", headers: LOCAL, body: { leadId: fatima.id } })).status, 409, "do-not-contact respected");
  assert.equal(fs.readFileSync(path.join(dir, "wacall.txt"), "utf8"), "212700112233\n", "no second call placed");

  // RDV confirmation sent by the app itself (fake mode: no WhatsApp, no key pressed):
  // the number comes from the lead on this laptop, the files from its media folder,
  // and the history says "sent by the app" with counts only.
  const sendIds = (await json(`${app}/api/agent/status`, { headers: LOCAL })).data.media.filter((item) => ["localisation-plan.jpg", "localisation-video.mp4"].includes(item.name)).map((item) => item.id);
  const sendText = "Bonjour, RDV lundi 14 décembre à 15h00, code visiteur 4471."; // "code visiteur": looked for in what the CRM stored, below
  const sendPath = path.join(dir, "wasend.txt");
  const waDry = await json(`${app}/api/agent/wasend`, { method: "POST", headers: LOCAL, body: { leadId: manual.data.lead.id, template: "confirmation_rdv", text: sendText, fileIds: sendIds, test: true } });
  assert.deepEqual([waDry.status, waDry.data.sent, waDry.data.reason, waDry.data.lead], [200, false, "dry-run", undefined], "test mode never sends");
  assert.equal(fs.existsSync(sendPath), false);
  const waSend = await json(`${app}/api/agent/wasend`, { method: "POST", headers: LOCAL, body: { leadId: manual.data.lead.id, template: "confirmation_rdv", text: sendText, fileIds: sendIds } });
  assert.equal(waSend.status, 200, waSend.data.error);
  assert.deepEqual([waSend.data.sent, waSend.data.text, waSend.data.files, waSend.data.filesSeen], [true, true, 2, true]);
  assert.equal(waSend.data.chat, undefined, "the chat name read on screen stays in the app");
  assert.deepEqual(JSON.parse(fs.readFileSync(sendPath, "utf8").trim()), { phone: "212700112233", text: sendText, files: ["localisation-plan.jpg", "localisation-video.mp4"] });
  const sentTap = waSend.data.history.at(-1);
  assert.deepEqual([sentTap.type, sentTap.channel, sentTap.template, sentTap.auto], ["tap", "whatsapp", "confirmation_rdv", { text: true, files: 2, filesSeen: true }]);
  assert.equal(JSON.stringify(sentTap).includes("lundi 14"), false, "the text of the message is not kept in the history");
  assert.equal((await json(`${app}/api/agent/wasend`, { method: "POST", body: { leadId: manual.data.lead.id, text: sendText } })).status, 403, "only from the app");
  assert.equal((await json(`${app}/api/agent/wasend`, { method: "POST", headers: LOCAL, body: { leadId: "nope", text: sendText } })).status, 404);
  assert.equal((await json(`${app}/api/agent/wasend`, { method: "POST", headers: LOCAL, body: { leadId: manual.data.lead.id, text: "", fileIds: [] } })).status, 400, "nothing to send");
  assert.equal((await json(`${app}/api/agent/wasend`, { method: "POST", headers: LOCAL, body: { leadId: manual.data.lead.id, text: sendText, fileIds: ["m_0123456789"] } })).status, 404, "unknown file");
  assert.equal((await json(`${app}/api/agent/wasend`, { method: "POST", headers: LOCAL, body: { leadId: fatima.id, text: sendText } })).status, 409, "do-not-contact respected");
  assert.equal(fs.readFileSync(sendPath, "utf8").trim().split("\n").length, 1, "one message sent, no more");

  // Built-in capture: the chat-list frame is validated before it is kept.
  assert.equal((await json(`${app}/api/capture/area`, { method: "POST", headers: LOCAL, body: { left: 10, top: 0, right: 30, width: 1600, height: 1000 } })).status, 400);
  assert.equal((await json(`${app}/api/capture/area`, { method: "POST", headers: LOCAL, body: { left: 90, top: 250, right: 690, width: 1600, height: 1000 } })).status, 200);
  assert.equal((await json(`${app}/api/agent/status`, { headers: LOCAL })).data.captureArea, true);

  const sync = await json(`${app}/api/agent/sync`, { method: "POST", headers: LOCAL, body: {} });
  assert.ok(sync.data.report.lastSentAt, sync.data.report.lastError);
  const view = await json(`${crm}/api/agent-reports`, { headers: ADMIN });
  assert.equal(view.status, 200);
  const a7 = view.data.activity.filter((row) => row.agentId === "ag_s" && row.code === "A7");
  assert.equal(a7.reduce((sum, row) => sum + row.leads, 0), 3);
  assert.equal(a7.reduce((sum, row) => sum + row.listener, 0), 2);
  const souadRow = view.data.agents.find((agent) => agent.id === "ag_s");
  assert.equal(souadRow.hasKey, true);
  assert.equal(souadRow.health.listener, "on");
  // The detailed copy: every prospect of the PC with its history, reminders and RDV,
  // in the CRM's own tables, marked as the laptop's and never as a Meta lead.
  assert.ok(sync.data.sync.lastSyncAt, sync.data.sync.lastError);
  let crmData = JSON.parse(fs.readFileSync(crmFile, "utf8"));
  const copies = crmData.crmLeads.filter((lead) => lead.origin === "laptop");
  assert.equal(copies.length, 3, "every prospect of the PC is copied");
  const yasmine = copies.find((lead) => lead.phone === "212700112233");
  assert.deepEqual([yasmine.name, yasmine.agentId, yasmine.source, yasmine.desk, yasmine.externalId, "meta" in yasmine], ["Yasmine Benali", "ag_s", "desk", true, "", false]);
  assert.ok(yasmine.history.some((item) => item.type === "tap"), "with its history");
  assert.equal(crmData.agentSync[yasmine.laptopId].leads, 3);
  assert.ok(!crmData.outcomes.some((outcome) => copies.some((lead) => lead.id === outcome.leadId)), "no ad outcome from a copy: the counts report gives them");
  const crmStored = JSON.stringify(crmData);
  for (const secret of ["localisation-video", "CMCG Médias", "code visiteur", "lundi 14", "souad-pass", "admin-pass-1"]) assert.ok(!crmStored.includes(secret), `CRM stored ${secret}`);
  // Read-only in the CRM: the prospect is worked on the PC.
  const CRM_WRITE = { ...ADMIN, "X-CMCG-Desk": "1" };
  const locked = await json(`${crm}/api/desk/leads/${yasmine.id}/action`, { method: "POST", headers: CRM_WRITE, body: { action: "note", note: "depuis le CRM" } });
  assert.equal(locked.status, 409);
  assert.match(locked.data.error, /CMCG Agent/);
  assert.equal((await json(`${crm}/api/crm-leads/${yasmine.id}`, { method: "PATCH", headers: CRM_WRITE, body: { status: "contacted" } })).status, 409);
  const crmDesk = await json(`${crm}/api/desk/data`, { headers: ADMIN });
  assert.ok(crmDesk.data.leads.find((lead) => lead.id === yasmine.id)?.fromLaptop?.syncedAt, "listed with the PC badge");
  assert.ok(!JSON.stringify(crmDesk.data.queue).includes(yasmine.id), "never in the CRM's call queue");
  // Next time, only what changed.
  assert.equal((await json(`${app}/api/agent/status`, { headers: LOCAL })).data.sync.pending, 0);
  const noted = await json(`${app}/api/desk/leads/${manual.data.lead.id}/action`, { method: "POST", headers: LOCAL, body: { action: "note", note: "Rappeler après 18h" } });
  assert.equal(noted.status, 200, noted.data.error);
  assert.equal((await json(`${app}/api/agent/status`, { headers: LOCAL })).data.sync.pending, 1);
  const again = await json(`${app}/api/agent/sync`, { method: "POST", headers: LOCAL, body: {} });
  assert.equal(again.data.sync.sent, 1, "only the prospect that changed");
  crmData = JSON.parse(fs.readFileSync(crmFile, "utf8"));
  assert.equal(crmData.crmLeads.filter((lead) => lead.origin === "laptop").length, 3, "updated, not doubled");
  assert.ok(JSON.stringify(crmData.crmLeads.find((lead) => lead.id === yasmine.id)).includes("Rappeler après 18h"));

  // Revoked: the laptop is told, and keeps its own data.
  assert.equal((await json(`${crm}/api/agent-app-keys/ag_s`, { method: "DELETE", headers: { ...ADMIN, "X-CMCG-Desk": "1" } })).status, 200);
  const after = await json(`${app}/api/agent/sync`, { method: "POST", headers: LOCAL, body: {} });
  assert.equal(after.data.report.revoked, true);
  assert.equal(JSON.parse(fs.readFileSync(dataFile, "utf8")).crmLeads.length, 3);
});

test("Ad codes: the word after « Ref: » is the ad's code, known or not; a cut preview is not a code", () => {
  assert.equal(Capture.extractCode("Bonjour, je veux plus d'infos. Ref: B3", CODES), "B3");
  assert.equal(Capture.extractCode("bonjour ref : a7 merci", CODES), "A7", "any case, a space before the colon");
  assert.equal(Capture.extractCode("Réf: CPT12 svp", CODES), "CPT12", "a code the CRM does not know yet is kept");
  assert.equal(Capture.extractCode("REF:zx9", []), "ZX9", "works without any known code");
  assert.equal(Capture.extractCode("Ref: A7 (A7 B3)", CODES), "A7", "the first word only");
  assert.equal(Capture.extractCode("Bonjour B3, Ref: A7", CODES), "A7", "the Ref wins over another code in the message");
  assert.equal(Capture.extractCode("Ref; 83", CODES, { ocr: true }), "B3", "screenshot: semicolon read for the colon, 83 read for B3");
  assert.equal(Capture.extractCode("Bonjour je voudrais plus d'informations Ref: QZ…", CODES, { ocr: true }), "", "a preview cut after the code is not a code");
  assert.equal(Capture.extractCode("Bonjour Ref: A7…", CODES, { ocr: true }), "A7", "a known code just before the cut is still that code");
  assert.equal(Capture.extractCode("je préfère: Q7", CODES), "", "« préfère » is not « Ref »");
  assert.equal(Capture.extractCode("Ref: X", CODES), "", "one letter is not a code");
  assert.equal(Capture.refCode("مرحبا Ref: C12 شكرا", []), "C12", "inside an Arabic message");
});

test("Ref codes on the laptop: a known prospect gets the code of its « Ref: » message; the chat read in WhatsApp fills a missing one", { skip: !sqlite && "node:sqlite unavailable" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-agent-ref-"));
  const wpn = path.join(dir, "wpndatabase.db");
  const fake = fakeNotificationDb(wpn);
  const home = path.join(dir, "agent-home");
  fs.mkdirSync(home, { recursive: true });
  // Connected once to a CRM that is not running now: the app works on its own data.
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ crmUrl: "http://127.0.0.1:9", key: "cmcg_test", agent: { id: "ag_s", name: "Souad" }, codes: CODES, programs: [], desk: {}, reportEveryMinutes: 5 }));
  const readFile = path.join(dir, "waread.txt");
  const port = await freePort();
  const child = await startProcess(path.join(__dirname, "..", "agent-app", "server.js"), {
    CMCG_AGENT_HOME: home, CMCG_AGENT_PORT: String(port), CMCG_AGENT_WPN_DB: wpn, CMCG_AGENT_TEST_APP: "",
    CMCG_AGENT_MEDIA_DIR: path.join(dir, "media"), CMCG_AGENT_FAKE_WAREAD: readFile,
  }, "CMCG Agent");
  t.after(() => { child.kill(); fake.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const app = `http://127.0.0.1:${port}`;
  assert.equal((await json(`${app}/api/agent/status`)).data.needAdmin, true, "connected before logins existed");
  const init = await json(`${app}/api/auth/admin-init`, { method: "POST", headers: { "X-CMCG-Desk": "1" }, body: { password: "admin-pass-1" } });
  assert.equal(init.status, 200, init.data.error);
  const LOCAL = { "X-CMCG-Desk": "1", Cookie: init.cookie };
  const dataFile = path.join(home, "data", "agent-data.json");
  const leadOf = (phone) => { try { return JSON.parse(fs.readFileSync(dataFile, "utf8")).crmLeads.find((lead) => lead.phone === phone) || null; } catch { return null; } };
  const add = async (phone, name) => { const res = await json(`${app}/api/desk/leads`, { method: "POST", headers: LOCAL, body: { phone, name } }); assert.equal(res.status, 201, res.data.error); return res.data.lead; };

  // A prospect typed by hand (no code) writes on WhatsApp with the ad's message.
  await add("0700112244", "Nadia");
  fake.add(1, toastXml("+212 7 00-112244", "Bonjour, je veux des infos. Ref: B3"));
  const nadia = await waitFor(() => (leadOf("212700112244")?.adCode ? leadOf("212700112244") : null), 15000); // the listener reads every 4 s
  assert.ok(nadia, "the code of the message reached the prospect");
  assert.equal(nadia.adCode, "B3");
  assert.deepEqual(["adCode", "capture"].map((key) => nadia.history.find((item) => item.type === "ad_code")[key]), ["B3", "listener"]);
  // A new number with a Ref the CRM does not know yet: a new prospect with that code.
  fake.add(1, toastXml("+212 6 61-223344", "Bonjour, inscription ? Ref: CPT12"));
  const fresh = await waitFor(() => leadOf("212661223344"), 15000);
  assert.equal(fresh.adCode, "CPT12");
  // A later message with another Ref never replaces the code.
  fake.add(1, toastXml("+212 7 00-112244", "Ref: A7"));
  assert.ok(await waitFor(async () => (await json(`${app}/api/agent/status`, { headers: LOCAL })).data.seen?.messages >= 3, 15000), "the third message was read");
  assert.equal(leadOf("212700112244").adCode, "B3");

  // Message received while the PC was off: the chat is read on screen (fake: lines from a file).
  const omar = await add("0700112255", "Omar");
  fs.writeFileSync(readFile, ["Les messages et les appels sont chiffrés de bout en bout.", "Bonjour, je voudrais des informations", "sur la formation. Ref: A7", "11:42"].join("\n"));
  const read = await json(`${app}/api/agent/waread`, { method: "POST", headers: LOCAL, body: { leadId: omar.id } });
  assert.equal(read.status, 200, read.data.error);
  assert.deepEqual([read.data.code, read.data.applied, read.data.known, read.data.lines], ["A7", true, true, undefined], "the code only: what is read on screen stays in the app");
  const omarLead = leadOf("212700112255");
  assert.equal(omarLead.adCode, "A7");
  assert.equal(omarLead.history.find((item) => item.type === "ad_code").capture, "chat");
  assert.equal(JSON.stringify(omarLead).includes("chiffrés"), false, "the chat's text is not kept");
  const again = await json(`${app}/api/agent/waread`, { method: "POST", headers: LOCAL, body: { leadId: omar.id } });
  assert.deepEqual([again.data.code, again.data.applied], ["A7", false]);
  assert.match(again.data.message, /déjà le code pub A7/);
  // Nothing to read: no code, and a clear message.
  const sara = await add("0700112266", "Sara");
  fs.writeFileSync(readFile, "Bonjour\nMerci");
  const none = await json(`${app}/api/agent/waread`, { method: "POST", headers: LOCAL, body: { leadId: sara.id } });
  assert.deepEqual([none.status, none.data.code, none.data.applied], [200, "", false]);
  assert.match(none.data.message, /Aucune « Ref: »/);
  assert.equal(leadOf("212700112266").adCode, "");
  assert.equal((await json(`${app}/api/agent/waread`, { method: "POST", body: { leadId: sara.id } })).status, 403, "only from the app");
  assert.equal((await json(`${app}/api/agent/waread`, { method: "POST", headers: LOCAL, body: { leadId: "nope" } })).status, 404);
});

// ---------- Logins of the laptop app and the detailed sync ----------
test("Logins: scrypt hashes, username rules, a pause after 5 wrong passwords, sessions that end", async () => {
  const record = await Auth.hashPassword("souad-pass");
  assert.match(record.hash, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(record).includes("souad-pass"), "never the password itself");
  assert.notEqual((await Auth.hashPassword("souad-pass")).hash, record.hash, "a new salt every time");
  assert.equal(await Auth.verifyPassword("souad-pass", record), true);
  assert.equal(await Auth.verifyPassword("Souad-pass", record), false);
  assert.equal(await Auth.verifyPassword("souad-pass", { salt: record.salt, hash: "00" }), false);
  assert.equal(await Auth.verifyPassword("souad-pass", null), false);
  assert.equal(Auth.cleanUsername("  Souad.B "), "souad.b");
  assert.equal(Auth.usernameError("souad.b"), "");
  for (const bad of ["so", "souad b", "sôuad", "-souad", "admin", "x".repeat(31)]) assert.ok(Auth.usernameError(Auth.cleanUsername(bad)), bad);
  assert.ok(Auth.passwordError("12345"));
  assert.equal(Auth.passwordError("123456"), "");

  const t0 = Date.parse("2026-12-14T10:00:00Z");
  const guard = new Auth.Guard();
  for (let i = 0; i < 4; i += 1) guard.fail("souad", t0);
  assert.equal(guard.blocked("souad", t0), false, "4 wrong passwords: still allowed");
  guard.fail("souad", t0);
  assert.equal(guard.blocked("souad", t0 + 1000), true, "the 5th: a one-minute pause");
  assert.equal(guard.blocked("wiam", t0 + 1000), false, "only for that username");
  assert.equal(guard.blocked("souad", t0 + 61000), false);
  const crowd = new Auth.Guard();
  for (let i = 0; i < 30; i += 1) crowd.fail(`user${i}`, t0);
  assert.equal(crowd.blocked("someone", t0 + 1000), true, "30 wrong passwords in all: everybody waits");
  assert.equal(crowd.blocked("someone", t0 + 61000), false);

  const sessions = new Auth.Sessions({ ttlMs: 1000 });
  const token = sessions.create({ username: "souad", agentId: "ag_s" }, t0);
  assert.equal(sessions.get(token, t0 + 900).username, "souad");
  assert.equal(sessions.get(token, t0 + 1800).username, "souad", "kept while used");
  assert.equal(sessions.get(token, t0 + 2900), null, "ends after a pause");
  assert.equal(sessions.get("not-a-token"), null);
  const other = sessions.create({ username: "wiam" }, t0);
  sessions.dropWhere((session) => session.username === "wiam");
  assert.equal(sessions.get(other, t0), null);
  assert.equal(Auth.tokenOf({ headers: { cookie: `theme=rose; cmcg_agent=${token}` } }), token);
  assert.match(Auth.cookieFor(token), /^cmcg_agent=[a-f0-9]{64}; HttpOnly; SameSite=Strict; Path=\//);
  assert.match(Auth.clearCookie(), /Max-Age=0/);
});

test("Sync batches: only what changed since the last sync, with reminders, RDV and removals, never too big", () => {
  const state = laptopState();
  const made = ["0611000001", "0611000002", "0611000003"].map((phone, i) => Desk.createProspect(state, { phone, name: `Prospect ${i}`, channel: "WhatsApp" }, souad).lead);
  made.forEach((lead, i) => { lead.updatedAt = ["2026-12-14T09:00:00.000Z", "2026-12-14T10:00:00.000Z", "2026-12-14T11:00:00.000Z"][i]; });
  state.deskTasks.push({ id: "tsk_0123456789abcdef", leadId: made[1].id, type: "callback", status: "open" });
  state.deskAppointments.push({ id: "rdv_0123456789abcdef", leadId: made[2].id, status: "fixe", local: "2026-12-20T15:00", startAt: "2026-12-20T15:00:00.000Z" });
  assert.deepEqual(Sync.changedSince(state, "2026-12-14T09:30:00.000Z").map((lead) => lead.id), [made[1].id, made[2].id]);
  assert.equal(Sync.changedSince(state, "").length, 3, "the first sync sends everything");
  const parts = Sync.batches(state, { size: 2 });
  assert.deepEqual(parts.map((part) => part.leads.length), [2, 1]);
  parts.forEach((part) => {
    const ids = new Set(part.leads.map((lead) => lead.id));
    assert.ok([...part.tasks, ...part.appointments].every((row) => ids.has(row.leadId)), "reminders and RDV travel with their prospect");
  });
  assert.ok(parts[0].tasks.some((task) => task.id === "tsk_0123456789abcdef"));
  assert.ok(parts[1].appointments.some((appt) => appt.id === "rdv_0123456789abcdef"));
  assert.deepEqual(Sync.batches(state, { since: "2026-12-14T12:00:00.000Z" }), [], "nothing changed: nothing sent");
  assert.equal(Sync.batches(state, { maxBytes: 10 }).length, 3, "a request never grows too big");
  // An import undone on the laptop: the people it added are listed for the CRM.
  const imported = Desk.importWhatsAppList(state, { kind: "old_rdv", label: "RDV", rows: [{ phone: "0622000001", name: "Ancien RDV" }] }, souad);
  const gone = state.crmLeads.find((lead) => lead.imported?.batchId === imported.batchId);
  Desk.undoImport(state, imported.batchId, souad);
  assert.deepEqual(state.deskRemoved.map((item) => item.id), [gone.id]);
  const after = Sync.batches(state, { since: "2026-12-14T11:30:00.000Z" });
  assert.deepEqual(after.map((part) => part.removed), [[gone.id]]);
});

test("CRM: a laptop login is linked by its username, « it's me », the same name, or makes a new agent kept out of automatic leads", () => {
  const state = crmState();
  const key = state.agents.find((agent) => agent.id === "ag_s");
  for (const bad of ["admin", "a b", "ab", ""]) assert.throws(() => AgentReports.registerAgent(state, key, { username: bad }), /invalide/, bad);
  const claimed = AgentReports.registerAgent(state, key, { username: "souad", name: "Souad B", claim: true });
  assert.deepEqual([claimed.linked, claimed.agent.id, key.username], ["laptop", "ag_s", "souad"]);
  assert.deepEqual(AgentReports.registerAgent(state, key, { username: "Souad" }).agent.id, "ag_s", "her username: always her");
  assert.equal(AgentReports.registerAgent(state, key, { username: "souad2", claim: true }).linked, "created", "the PC's agent is claimed once");
  const byName = AgentReports.registerAgent(state, key, { username: "wiam.k", name: "  wiam " });
  assert.deepEqual([byName.linked, byName.agent.id], ["name", "ag_w"]);
  const created = AgentReports.registerAgent(state, key, { username: "nadia", name: "Nadia El Amrani" });
  assert.equal(created.linked, "created");
  const nadia = state.agents.find((agent) => agent.id === created.agent.id);
  assert.deepEqual([nadia.name, nadia.username, nadia.createdVia, nadia.active], ["Nadia El Amrani", "nadia", "laptop", true]);
  assert.equal(Leads.normalizeDistribution(state.settings.leadDistribution).agents[nadia.id].active, false, "no Meta leads until the admin turns them on");
  assert.equal(AgentReports.registerAgent(state, key, { username: "nadia2", name: "Nadia El Amrani" }).agent.name, "nadia2", "a name already taken is not reused");
  assert.deepEqual(AgentReports.laptopAgents(state, key).map((agent) => agent.username).sort(), ["nadia", "nadia2", "souad", "souad2", "wiam.k"]);
  assert.equal(AgentReports.agentForApp(state, key, "").id, "ag_s");
  assert.equal(AgentReports.agentForApp(state, key, nadia.id).id, nadia.id);
  assert.throws(() => AgentReports.agentForApp(state, key, "ag_unknown"), /inconnu/);
  nadia.active = false;
  assert.throws(() => AgentReports.registerAgent(state, key, { username: "nadia" }), /désactivé/);
  assert.throws(() => AgentReports.agentForApp(state, key, nadia.id), /inconnu/);
});

test("CRM: the detailed sync keeps the laptop's copies in the CRM's tables, never over a CRM record, never as a Meta lead", () => {
  const state = crmState();
  const key = state.agents.find((agent) => agent.id === "ag_s");
  const laptop = laptopState();
  const lead = Desk.createProspect(laptop, { phone: "0611223344", name: "Imane", channel: "WhatsApp", adCode: "A7" }, souad).lead;
  Object.assign(lead, { meta: { campaignId: "x" }, externalId: "meta-1", creativeId: "crt_a7", studentId: "stu_fake", registration: { status: "verified" } });
  const task = { id: "tsk_0123456789abcdef", leadId: lead.id, type: "callback", status: "open", dueAt: "2026-12-15T10:00:00.000Z" };
  const appt = { id: "rdv_0123456789abcdef", leadId: lead.id, status: "fixe", local: "2026-12-20T15:00", startAt: "2026-12-20T15:00:00.000Z" };
  const body = { version: 1, laptopId: "11111111-2222-3333-4444-555555555555", laptopName: "PC-SOUAD", app: "1.0.0", leads: [lead], tasks: [task], appointments: [appt, { ...appt, id: "rdv_fedcba9876543210", local: "demain" }] };
  assert.throws(() => AgentReports.applySync(state, key, { ...body, version: 2 }), /version/);
  assert.throws(() => AgentReports.applySync(state, key, { ...body, laptopId: "x" }), /laptop/);
  assert.throws(() => AgentReports.applySync(state, key, { ...body, leads: Array(301).fill(lead) }), /at most/);
  const first = AgentReports.applySync(state, key, body);
  assert.deepEqual([first.leads, first.tasks.created, first.appointments], [{ created: 1, updated: 0, skipped: 0 }, 1, { created: 1, updated: 0, skipped: 1 }]);
  const copy = () => state.crmLeads.find((item) => item.id === lead.id);
  assert.deepEqual(
    [copy().origin, copy().source, copy().desk, copy().externalId, copy().creativeId, "meta" in copy(), "studentId" in copy(), copy().registration.status, copy().name],
    ["laptop", "desk", true, "", "", false, false, "pending", "Imane"],
    "never a Meta lead, never a registration decided by the laptop",
  );
  assert.equal(state.deskTasks[0].origin, "laptop");
  assert.equal(state.agentSync[body.laptopId].leads, 1);
  // Every sync replaces the copy: updated, never doubled.
  const second = AgentReports.applySync(state, key, { ...body, leads: [{ ...lead, name: "Imane B." }] });
  assert.equal(second.leads.updated, 1);
  assert.equal(state.crmLeads.filter((item) => item.id === lead.id).length, 1);
  assert.equal(copy().name, "Imane B.");
  // A registration checked in the CRM stays, whatever the laptop sends.
  Object.assign(copy(), { registration: { status: "verified", decidedBy: "admin" }, studentId: "stu_1" });
  AgentReports.applySync(state, key, body);
  assert.deepEqual([copy().registration.status, copy().studentId, copy().status], ["verified", "stu_1", "registered"]);
  Leads.resyncLeadOutcomes(state);
  assert.ok(!state.outcomes.some((outcome) => outcome.leadId === lead.id), "no ad outcome from a copy, even registered: the counts report gives them");
  // Never over a record of the CRM, never for an agent the key may not act for.
  state.crmLeads.push({ id: "lea_crmrecord00001", desk: true, source: "desk", phone: "212600000000", status: "new", agentId: "ag_s", name: "CRM" });
  const clash = AgentReports.applySync(state, key, { ...body, leads: [{ ...lead, id: "lea_crmrecord00001" }], tasks: [], appointments: [] });
  assert.equal(clash.leads.skipped, 1);
  assert.equal(state.crmLeads.find((item) => item.id === "lea_crmrecord00001").name, "CRM");
  assert.equal(AgentReports.applySync(state, key, { ...body, leads: [{ ...lead, id: "lea_otheragent0001", agentId: "ag_w" }], tasks: [], appointments: [] }).leads.skipped, 1);
  // Reminders of another laptop's prospect: refused.
  assert.equal(AgentReports.applySync(state, key, { ...body, laptopId: "99999999-2222-3333-4444-555555555555", leads: [], appointments: [], tasks: [{ ...task, id: "tsk_fedcba9876543210" }] }).tasks.skipped, 1);
  // Removed on the laptop: its copy goes with its reminders and RDV; a checked one stays.
  const other = Desk.createProspect(laptop, { phone: "0611223355", name: "Hiba", channel: "WhatsApp" }, souad).lead;
  AgentReports.applySync(state, key, { ...body, leads: [other], tasks: [{ ...task, id: "tsk_aaaaaaaaaaaaaaaa", leadId: other.id }], appointments: [] });
  const removed = AgentReports.applySync(state, key, { version: 1, laptopId: body.laptopId, removed: [other.id, lead.id, "lea_crmrecord00001"] });
  assert.equal(removed.removed, 1);
  assert.deepEqual([state.crmLeads.some((item) => item.id === other.id), state.deskTasks.some((item) => item.leadId === other.id), Boolean(copy()), state.crmLeads.some((item) => item.id === "lea_crmrecord00001")], [false, false, true, true]);
  // Plain data only.
  assert.deepEqual(AgentReports.plainData({ ok: "x", "bad key": 1, nested: { constructor: 1, list: [1, () => 1, "y"] } }), { ok: "x", nested: { list: [1, "y"] } });
  const polluted = AgentReports.plainData(JSON.parse('{"__proto__": {"admin": true}, "name": "x"}'));
  assert.deepEqual([polluted.name, polluted.admin, {}.admin], ["x", undefined, undefined], "no prototype pollution");
});

test("Logins on the laptop: each agent's own access linked in the CRM, the admin opens every account, prospects stay with their agent", { skip: !sqlite && "node:sqlite unavailable" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-agent-login-"));
  const crmFile = path.join(dir, "crm.json");
  fs.writeFileSync(crmFile, JSON.stringify(crmState()));
  const wpn = path.join(dir, "wpndatabase.db");
  const fake = fakeNotificationDb(wpn);
  const children = [];
  t.after(() => { children.forEach((child) => child.kill()); fake.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const crmPort = await freePort();
  children.push(await startProcess(path.join(__dirname, "..", "server.js"), {
    PORT: String(crmPort), CRM_DATA_FILE: crmFile, CRM_USER: "admin", CRM_PASSWORD: "admin-secret",
    DB_HOST: "", DB_USER: "", DB_PASSWORD: "", DB_NAME: "", SALES_DESK_DISABLED: "",
  }, "CMCG CRM running"));
  const crm = `http://127.0.0.1:${crmPort}`;
  const made = await json(`${crm}/api/agent-app-keys`, { method: "POST", headers: { ...ADMIN, "X-CMCG-Desk": "1" }, body: { agentId: "ag_s" } });
  assert.equal(made.status, 201, made.data.error);
  const home = path.join(dir, "home");
  const appPort = await freePort();
  children.push(await startProcess(path.join(__dirname, "..", "agent-app", "server.js"), {
    CMCG_AGENT_HOME: home, CMCG_AGENT_PORT: String(appPort), CMCG_AGENT_WPN_DB: wpn, CMCG_AGENT_TEST_APP: "",
    CMCG_AGENT_MEDIA_DIR: path.join(dir, "media"), CMCG_AGENT_FAKE_WACALL: path.join(dir, "wacall.txt"),
  }, "CMCG Agent"));
  const app = `http://127.0.0.1:${appPort}`;
  const HDR = { "X-CMCG-Desk": "1" };
  const post = (route, body, headers = HDR) => json(`${app}${route}`, { method: "POST", headers, body });
  const get = (route, headers = {}) => json(`${app}${route}`, { headers });

  assert.equal((await get("/api/auth/me")).data.configured, false);
  const setup = await post("/api/agent/setup", { crmUrl: crm, key: made.data.key, adminPassword: "admin-pass-1" });
  assert.equal(setup.status, 200, setup.data.error);
  // Logged out: the status and the login screen only.
  const outside = await get("/api/agent/status");
  assert.deepEqual([outside.data.configured, outside.data.login, outside.data.needAdmin, outside.data.adminSet, outside.data.user, outside.data.crmHost], [true, true, false, true, undefined, undefined]);
  assert.deepEqual([(await get("/api/desk/data")).status, (await get("/api/desk/data")).data.login], [401, true]);
  assert.equal((await post("/api/desk/leads", { phone: "0611000001" })).status, 401);
  assert.equal((await post("/api/auth/admin-init", { password: "someone-else" })).status, 409, "the admin password is chosen once");
  const me = await get("/api/auth/me");
  assert.deepEqual([me.data.canClaim, me.data.keyAgent.name, me.data.user], [true, "Souad", null]);

  // Each agent creates her own access; the CRM links it.
  const souad = await post("/api/auth/register", { name: "Souad", username: "Souad", password: "souad-pass", claim: true });
  assert.equal(souad.status, 201, souad.data.error);
  assert.deepEqual([souad.data.linked, souad.data.user.agentId, souad.data.user.username, souad.data.user.role], ["laptop", "ag_s", "souad", "agent"]);
  assert.equal((await get("/api/auth/me")).data.canClaim, false);
  assert.equal((await post("/api/auth/register", { name: "X", username: "souad", password: "other-pass" })).status, 409, "a username once per PC");
  assert.equal((await post("/api/auth/register", { name: "X", username: "admin", password: "other-pass" })).status, 400);
  assert.equal((await post("/api/auth/register", { name: "X", username: "court", password: "12345" })).status, 400);
  const wiam = await post("/api/auth/register", { name: "Wiam", username: "wiam", password: "wiam-pass" });
  assert.deepEqual([wiam.status, wiam.data.linked, wiam.data.user.agentId], [201, "name", "ag_w"]);
  const nadia = await post("/api/auth/register", { name: "Nadia", username: "nadia", password: "nadia-pass" });
  assert.deepEqual([nadia.status, nadia.data.linked], [201, "created"]);
  let crmData = JSON.parse(fs.readFileSync(crmFile, "utf8"));
  const nadiaAgent = crmData.agents.find((agent) => agent.username === "nadia");
  assert.deepEqual([nadiaAgent.name, nadiaAgent.createdVia], ["Nadia", "laptop"]);
  assert.equal(crmData.settings.leadDistribution.agents[nadiaAgent.id].active, false, "no Meta leads until the admin turns them on");
  assert.deepEqual(["ag_s", "ag_w"].map((id) => crmData.agents.find((agent) => agent.id === id).username), ["souad", "wiam"]);

  // Each one works her own prospects.
  const S = { ...HDR, Cookie: souad.cookie };
  const W = { ...HDR, Cookie: wiam.cookie };
  const hers = await post("/api/desk/leads", { phone: "0611000001", name: "Prospect de Souad" }, S);
  assert.equal(hers.status, 201, hers.data.error);
  const wiamLead = await post("/api/desk/leads", { phone: "0611000002", name: "Prospect de Wiam" }, W);
  assert.equal(wiamLead.status, 201, wiamLead.data.error);
  assert.deepEqual((await get("/api/desk/data", W)).data.leads.map((lead) => lead.name), ["Prospect de Wiam"]);
  assert.equal((await get(`/api/desk/leads/${hers.data.lead.id}`, W)).status, 404, "never another agent's prospect");
  assert.equal((await post("/api/agent/wacall", { leadId: hers.data.lead.id }, W)).status, 404);
  assert.equal(fs.existsSync(path.join(dir, "wacall.txt")), false, "no call placed");
  assert.equal((await get("/api/agent/status", W)).data.user.agentName, "Wiam");
  // Agents are not the admin.
  assert.equal((await get("/api/auth/accounts", W)).status, 403);
  assert.equal((await get("/api/agent/backup", W)).status, 403);
  assert.equal((await post("/api/agent/setup", { crmUrl: crm, key: made.data.key }, W)).status, 403);
  assert.equal((await post("/api/auth/open", { agentId: "ag_s" }, W)).status, 403);
  // Wrong passwords: refused, then a pause.
  for (let i = 0; i < 5; i += 1) assert.equal((await post("/api/auth/login", { username: "nadia", password: "nope-nope" })).status, 401);
  assert.equal((await post("/api/auth/login", { username: "nadia", password: "nadia-pass" })).status, 429, "5 wrong passwords: one minute pause");

  // The admin opens every account of the PC.
  assert.equal((await post("/api/auth/login", { username: "admin", password: "wrong-pass" })).status, 401);
  const admin = await post("/api/auth/login", { username: "Admin", password: "admin-pass-1" });
  assert.equal(admin.status, 200, admin.data.error);
  const A = { ...HDR, Cookie: admin.cookie };
  const accounts = (await get("/api/auth/accounts", A)).data.accounts;
  assert.deepEqual(accounts.map((item) => [item.name, item.username, item.leads, item.keyAgent]), [["Souad", "souad", 1, true], ["Wiam", "wiam", 1, false], ["Nadia", "nadia", 0, false]]);
  assert.ok(!JSON.stringify(accounts).includes("hash") && !JSON.stringify(accounts).includes("salt"));
  assert.equal((await post("/api/auth/open", { agentId: "ag_w" }, A)).data.user.agentName, "Wiam");
  assert.deepEqual((await get("/api/desk/data", A)).data.leads.map((lead) => lead.name), ["Prospect de Wiam"]);
  assert.equal((await post("/api/auth/open", { agentId: "ag_unknown" }, A)).status, 404);
  const backup = await get("/api/agent/backup", A);
  assert.equal(backup.status, 200);
  assert.ok(!JSON.stringify(backup.data).includes('"hash"'), "the backup never carries password hashes");
  // A new password for an agent who forgot hers: her sessions end.
  assert.equal((await post("/api/auth/reset", { username: "souad", password: "souad-new" }, A)).status, 200);
  assert.equal((await get("/api/desk/data", S)).status, 401, "logged out everywhere");
  assert.equal((await post("/api/auth/login", { username: "souad", password: "souad-pass" })).status, 401);
  const back = await post("/api/auth/login", { username: "souad", password: "souad-new" });
  assert.equal(back.status, 200, back.data.error);
  assert.equal((await post("/api/auth/logout", {}, { ...HDR, Cookie: back.cookie })).status, 200);
  assert.equal((await get("/api/desk/data", { Cookie: back.cookie })).status, 401);
  assert.equal((await post("/api/auth/admin-password", { current: "wrong-pass", next: "admin-pass-2" }, A)).status, 401);
  assert.equal((await post("/api/auth/admin-password", { current: "admin-pass-1", next: "admin-pass-2" }, A)).status, 200);
  assert.equal((await post("/api/auth/login", { username: "admin", password: "admin-pass-2" })).status, 200);
  const disk = fs.readFileSync(path.join(home, "data", "agent-data.json"), "utf8") + fs.readFileSync(path.join(home, "config.json"), "utf8");
  for (const secret of ["souad-pass", "souad-new", "wiam-pass", "nadia-pass", "admin-pass-1", "admin-pass-2"]) assert.ok(!disk.includes(secret), `stored ${secret} in clear`);

  // The sync: each prospect under its own agent; the counts report for each agent.
  const sync = await post("/api/agent/sync", {}, A);
  assert.ok(sync.data.sync.lastSyncAt, sync.data.sync.lastError);
  crmData = JSON.parse(fs.readFileSync(crmFile, "utf8"));
  assert.deepEqual(crmData.crmLeads.filter((lead) => lead.origin === "laptop").map((lead) => [lead.name, lead.agentId]).sort(), [["Prospect de Souad", "ag_s"], ["Prospect de Wiam", "ag_w"]]);
  const reports = (await json(`${crm}/api/agent-reports`, { headers: ADMIN })).data;
  assert.ok(["ag_s", "ag_w", nadiaAgent.id].every((id) => reports.agents.find((agent) => agent.id === id)?.health), "a counts report for every agent of the PC");
});

test("Key file from the agent's zip: the PC connects by itself, the key file is then deleted; a refused key leaves the setup screen", { skip: !sqlite && "node:sqlite unavailable" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-agent-keyfile-"));
  const crmFile = path.join(dir, "crm.json");
  fs.writeFileSync(crmFile, JSON.stringify(crmState()));
  const children = [];
  t.after(() => { children.forEach((child) => child.kill()); fs.rmSync(dir, { recursive: true, force: true }); });
  const crmPort = await freePort();
  children.push(await startProcess(path.join(__dirname, "..", "server.js"), {
    PORT: String(crmPort), CRM_DATA_FILE: crmFile, CRM_USER: "admin", CRM_PASSWORD: "admin-secret",
    DB_HOST: "", DB_USER: "", DB_PASSWORD: "", DB_NAME: "", SALES_DESK_DISABLED: "",
  }, "CMCG CRM running"));
  const crm = `http://127.0.0.1:${crmPort}`;
  const made = await json(`${crm}/api/agent-app-keys`, { method: "POST", headers: { ...ADMIN, "X-CMCG-Desk": "1" }, body: { agentId: "ag_w" } });
  assert.equal(made.status, 201, made.data.error);
  const admin = await Auth.hashPassword("admin-pass-1");
  const startApp = async (name, keyText) => {
    const home = path.join(dir, name);
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, "cmcg-agent-cle.txt"), keyText);
    const port = await freePort();
    children.push(await startProcess(path.join(__dirname, "..", "agent-app", "server.js"), {
      CMCG_AGENT_HOME: home, CMCG_AGENT_PORT: String(port), CMCG_AGENT_WPN_DB: path.join(dir, "none.db"), CMCG_AGENT_TEST_APP: "",
      CMCG_AGENT_MEDIA_DIR: path.join(dir, `media-${name}`),
    }, "CMCG Agent"));
    return { home, app: `http://127.0.0.1:${port}` };
  };

  const good = await startApp("wiam-pc", `# CMCG Agent : clé de wiam\r\nCRM=${crm}\r\nCLE=${made.data.key}\r\nADMIN=${admin.salt}:${admin.hash}\r\n`);
  const status = await waitFor(async () => { const s = (await json(`${good.app}/api/agent/status`)).data; return s.configured ? s : null; });
  assert.ok(status, "connected without anyone typing the key");
  assert.deepEqual([status.adminSet, status.needAdmin], [true, false], "the admin password came with the file");
  assert.ok(await waitFor(() => !fs.existsSync(path.join(good.home, "cmcg-agent-cle.txt"))), "the key file is deleted once connected");
  assert.equal(JSON.parse(fs.readFileSync(path.join(good.home, "config.json"), "utf8")).agent.id, "ag_w");
  const login = await json(`${good.app}/api/auth/login`, { method: "POST", headers: { "X-CMCG-Desk": "1" }, body: { username: "admin", password: "admin-pass-1" } });
  assert.equal(login.status, 200, login.data.error);

  const bad = await startApp("lost-pc", `CRM=${crm}\nCLE=cmcg_wrong\n`);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal((await json(`${bad.app}/api/agent/status`)).data.configured, false, "a refused key does not connect");
  assert.ok(fs.existsSync(path.join(bad.home, "cmcg-agent-cle.txt")), "and the file stays for a retry");
});

test("Backups: merge never deletes, the newer version wins, unknown rows are skipped; the spreadsheet is safe for Excel", () => {
  const state = {
    crmLeads: [{ id: "lea_a", phone: "212600000001", desk: true, name: "Ancienne", updatedAt: "2026-12-10T10:00:00.000Z", rev: 3 },
      { id: "lea_b", phone: "212600000002", desk: true, name: "Récente ici", updatedAt: "2026-12-14T10:00:00.000Z", rev: 1 }],
    deskTasks: [], deskAppointments: [], deskRemoved: [{ id: "lea_gone", at: "2026-12-12T00:00:00.000Z" }],
  };
  const r = Backup.merge(state, {
    leads: [
      { id: "lea_a", phone: "212600000001", name: "Mise à jour", updatedAt: "2026-12-12T10:00:00.000Z", rev: 1, origin: "laptop", laptopId: "x", syncedAt: "y" },
      { id: "lea_b", phone: "212600000002", name: "Plus vieille", updatedAt: "2026-12-01T10:00:00.000Z" },
      { id: "lea_c", phone: "212600000003", name: "Nouvelle", updatedAt: "2026-12-13T10:00:00.000Z", agentId: "ag_s" },
      { id: "lea_gone", phone: "212600000004", name: "Retirée par une annulation d'import" },
      { id: "bad id!", phone: "1" },
    ],
    tasks: [{ id: "tsk_1", leadId: "lea_c", type: "callback", createdAt: "2026-12-13T10:00:00.000Z" }, { id: "tsk_2", leadId: "lea_unknown" }],
    appointments: [{ id: "apt_1", leadId: "lea_a", startAt: "2026-12-20T10:00:00.000Z", createdAt: "2026-12-13T10:00:00.000Z" }],
  });
  assert.deepEqual(r.leads, { added: 1, updated: 1, kept: 1 });
  assert.deepEqual([r.tasks.added, r.appointments.added, r.skipped], [1, 1, 3]);
  assert.equal(state.crmLeads.length, 3, "nothing deleted, the removed one not brought back");
  const a = state.crmLeads.find((lead) => lead.id === "lea_a");
  assert.deepEqual([a.name, a.rev, a.origin, a.laptopId, a.desk], ["Mise à jour", 4, undefined, undefined, true], "newer copy wins, without the CRM's marks, with a higher revision");
  assert.equal(state.crmLeads.find((lead) => lead.id === "lea_b").name, "Récente ici", "an older copy never overwrites");
  assert.throws(() => Backup.merge(state, { hello: 1 }), /pas une sauvegarde/);
  // A laptop backup file has the same shape as the state.
  assert.deepEqual(Backup.merge({ crmLeads: [] }, { crmLeads: state.crmLeads, deskTasks: state.deskTasks, deskAppointments: state.deskAppointments }).leads.added, 3);

  const csv = Desk.prospectsCsv({ agents: [{ id: "ag_s", name: "Souad" }] }, [{ id: "lea_c", agentId: "ag_s", name: "=HYPERLINK(\"x\")", phone: "212612345678", status: "booked", notes: "ligne 1\nligne 2; suite", createdAt: "2026-12-13T10:00:00.000Z" }]);
  assert.ok(csv.startsWith("﻿Agente;Nom;Téléphone"), "BOM + French Excel separator");
  const row = csv.split("\r\n")[1];
  assert.ok(row.startsWith("Souad;\"'=HYPERLINK(\"\"x\"\")\";06 12 34 56 78;"), row);
  assert.ok(row.includes("\"ligne 1 ligne 2; suite\""), "one line per prospect, separators quoted");
  assert.ok(row.includes("RDV fixé"));

  // The daily files: .json + .csv, 60 days kept.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-agent-daily-"));
  try {
    for (let i = 0; i < 62; i += 1) fs.writeFileSync(path.join(dir, `cmcg-agent-2026-09-${String(1 + (i % 30)).padStart(2, "0")}${i >= 30 ? "x" : ""}.json`), "{}");
    for (let d = 1; d <= 61; d += 1) { const day = new Date(Date.UTC(2026, 9, d)).toISOString().slice(0, 10); fs.writeFileSync(path.join(dir, `cmcg-agent-${day}.json`), "{}"); fs.writeFileSync(path.join(dir, `cmcg-agent-prospects-${day}.csv`), ""); }
    const files = Backup.writeDaily({ crmLeads: [], accounts: [{ username: "souad", salt: "s", hash: "h" }] }, { dir, day: "2026-12-15", csv: "x" });
    const saved = JSON.parse(fs.readFileSync(files.json, "utf8"));
    assert.deepEqual(saved.accounts, [{ username: "souad" }], "never the password hashes");
    const days = new Set(fs.readdirSync(dir).map((name) => (name.match(/^cmcg-agent-(?:prospects-)?(\d{4}-\d{2}-\d{2})\.(json|csv)$/) || [])[1]).filter(Boolean));
    assert.equal(days.size, 60, "60 days kept");
    assert.ok(days.has("2026-12-15") && !days.has("2026-10-01") && !days.has("2026-10-02"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("Lost PC: the daily files are written outside the app, a new key on a new PC brings every prospect back, the old PC continues with a new key too", { skip: !sqlite && "node:sqlite unavailable" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-agent-lost-"));
  const crmFile = path.join(dir, "crm.json");
  fs.writeFileSync(crmFile, JSON.stringify(crmState()));
  const children = [];
  t.after(() => { children.forEach((child) => child.kill()); fs.rmSync(dir, { recursive: true, force: true }); });
  const crmPort = await freePort();
  children.push(await startProcess(path.join(__dirname, "..", "server.js"), {
    PORT: String(crmPort), CRM_DATA_FILE: crmFile, CRM_USER: "admin", CRM_PASSWORD: "admin-secret",
    CRM_SALES_USER: "wiam-login", CRM_SALES_PASSWORD: "wiam-secret", CRM_SALES_AGENT: "Wiam",
    DB_HOST: "", DB_USER: "", DB_PASSWORD: "", DB_NAME: "", SALES_DESK_DISABLED: "",
  }, "CMCG CRM running"));
  const crm = `http://127.0.0.1:${crmPort}`;
  const keyFor = async (agentId) => { const made = await json(`${crm}/api/agent-app-keys`, { method: "POST", headers: { ...ADMIN, "X-CMCG-Desk": "1" }, body: { agentId } }); assert.equal(made.status, 201, made.data.error); return made.data.key; };
  const HDR = { "X-CMCG-Desk": "1" };
  const startApp = async (name, keyText = "") => {
    const home = path.join(dir, name);
    fs.mkdirSync(home, { recursive: true });
    if (keyText) fs.writeFileSync(path.join(home, "cmcg-agent-cle.txt"), keyText);
    const port = await freePort();
    children.push(await startProcess(path.join(__dirname, "..", "agent-app", "server.js"), {
      CMCG_AGENT_HOME: home, CMCG_AGENT_PORT: String(port), CMCG_AGENT_WPN_DB: path.join(dir, "none.db"), CMCG_AGENT_TEST_APP: "", CMCG_AGENT_MEDIA_DIR: path.join(dir, `media-${name}`),
    }, "CMCG Agent"));
    return { home, app: `http://127.0.0.1:${port}`, exports: path.join(home, "exports") };
  };

  // PC 1: Souad works, the CRM gets its copy.
  const pc1 = await startApp("pc1");
  const key1 = await keyFor("ag_s");
  const setup = await json(`${pc1.app}/api/agent/setup`, { method: "POST", headers: HDR, body: { crmUrl: crm, key: key1, adminPassword: "admin-pass-1" } });
  assert.equal(setup.status, 200, setup.data.error);
  const reg = await json(`${pc1.app}/api/auth/register`, { method: "POST", headers: HDR, body: { name: "Souad", username: "souad", password: "souad-pass", claim: true } });
  assert.equal(reg.status, 201, reg.data.error);
  const SOUAD = { ...HDR, Cookie: reg.cookie };
  for (const [phone, name] of [["0612345671", "Salma"], ["0612345672", "Karim"]]) {
    const made = await json(`${pc1.app}/api/desk/leads`, { method: "POST", headers: SOUAD, body: { phone, name } });
    assert.equal(made.status, 201, made.data.error);
  }
  const admin1 = (await json(`${pc1.app}/api/auth/login`, { method: "POST", headers: HDR, body: { username: "admin", password: "admin-pass-1" } })).cookie;
  const ADMIN1 = { ...HDR, Cookie: admin1 };
  assert.equal((await json(`${pc1.app}/api/agent/sync`, { method: "POST", headers: ADMIN1 })).status, 200);
  assert.equal((await json(`${pc1.app}/api/agent/backups/now`, { method: "POST", headers: SOUAD })).status, 403, "admin only");
  assert.equal((await json(`${pc1.app}/api/agent/backups/now`, { method: "POST", headers: ADMIN1 })).status, 200);
  const files = fs.readdirSync(pc1.exports);
  const jsonFile = files.find((name) => /^cmcg-agent-\d{4}-\d{2}-\d{2}\.json$/.test(name));
  const csvFile = files.find((name) => /^cmcg-agent-prospects-\d{4}-\d{2}-\d{2}\.csv$/.test(name));
  assert.ok(jsonFile && csvFile, `daily files written outside the app: ${files}`);
  assert.ok(fs.readFileSync(path.join(pc1.exports, csvFile), "utf8").includes("Salma"));
  const status = (await json(`${pc1.app}/api/agent/status`, { headers: ADMIN1 })).data;
  assert.equal(status.backup.dir, pc1.exports);
  assert.ok(status.backup.lastAt);

  // The CRM: her prospects for Excel or as a backup, admin only.
  const WIAM = { Authorization: `Basic ${Buffer.from("wiam-login:wiam-secret").toString("base64")}` };
  assert.equal((await json(`${crm}/api/agent-reports/data?agentId=ag_s&format=csv`, { headers: WIAM })).status, 403);
  const csv = await fetch(`${crm}/api/agent-reports/data?agentId=ag_s&format=csv`, { headers: ADMIN });
  assert.match(csv.headers.get("content-disposition"), /cmcg-agent-souad-\d{4}-\d{2}-\d{2}\.csv/);
  const csvText = await csv.text();
  assert.ok(csvText.includes("Salma") && csvText.includes("Karim"));
  const crmBackup = (await json(`${crm}/api/agent-reports/data?agentId=ag_s&format=json`, { headers: ADMIN })).data;
  assert.equal(crmBackup.leads.length, 2);
  assert.ok(crmBackup.leads.every((lead) => lead.origin === undefined && lead.laptopId === undefined));

  // The PC is lost: the admin replaces the key. The old PC is refused...
  const key2 = await keyFor("ag_s");
  assert.equal((await json(`${crm}/api/agent-app/restore`, { headers: { Authorization: `Bearer ${key1}` } })).status, 401, "the old key no longer reads anything");
  // ...a new PC with Souad's zip connects and takes everything back by itself.
  const pc2 = await startApp("pc2", `CRM=${crm}\nCLE=${key2}\n`);
  const back = await waitFor(async () => { const s = (await json(`${pc2.app}/api/agent/status`)).data; return s.configured ? s : null; });
  assert.ok(back, "connected");
  const init = await json(`${pc2.app}/api/auth/admin-init`, { method: "POST", headers: HDR, body: { password: "admin-pass-2" } });
  assert.equal(init.status, 200, init.data.error);
  const ADMIN2 = { ...HDR, Cookie: init.cookie };
  const names = async (app, headers) => (await json(`${app}/api/desk/data`, { headers })).data.leads?.map((lead) => lead.name).sort() || [];
  assert.ok(await waitFor(async () => (await names(pc2.app, ADMIN2)).length === 2), "her 2 prospects are back on the new PC");
  // Souad makes her access again with the same username: her prospects are hers.
  const reg2 = await json(`${pc2.app}/api/auth/register`, { method: "POST", headers: HDR, body: { name: "Souad", username: "souad", password: "souad-pass-2" } });
  assert.equal(reg2.status, 201, reg2.data.error);
  assert.equal(reg2.data.user.agentId, "ag_s");
  assert.deepEqual(await names(pc2.app, { ...HDR, Cookie: reg2.cookie }), ["Karim", "Salma"]);
  // The day's file from the old PC imports without duplicates.
  const imported = await json(`${pc2.app}/api/agent/restore/file`, { method: "POST", headers: ADMIN2, body: { data: JSON.parse(fs.readFileSync(path.join(pc1.exports, jsonFile), "utf8")) } });
  assert.equal(imported.status, 200, imported.data.error);
  assert.deepEqual([imported.data.leads.added, imported.data.leads.kept], [0, 2]);
  assert.equal((await json(`${pc2.app}/api/agent/restore/file`, { method: "POST", headers: ADMIN2, body: { data: { nope: 1 } } })).status, 400);
  assert.equal((await json(`${pc2.app}/api/agent/restore/crm`, { method: "POST", headers: { ...HDR, Cookie: reg2.cookie } })).status, 403, "admin only");

  // Found again: the old PC continues with a new key, its prospects untouched.
  const sync1 = await json(`${pc1.app}/api/agent/sync`, { method: "POST", headers: ADMIN1 });
  assert.equal(sync1.data.report.revoked, true, "refused with the old key: the app shows « Clé refusée »");
  const key3 = await keyFor("ag_s");
  const again = await json(`${pc1.app}/api/agent/setup`, { method: "POST", headers: ADMIN1, body: { crmUrl: crm, key: key3 } });
  assert.equal(again.status, 200, again.data.error);
  assert.deepEqual(await names(pc1.app, SOUAD), ["Karim", "Salma"]);
  const sync3 = await json(`${pc1.app}/api/agent/sync`, { method: "POST", headers: ADMIN1 });
  assert.equal(sync3.data.sync.lastError, "", "syncing again");
  const crmState2 = JSON.parse(fs.readFileSync(crmFile, "utf8"));
  assert.equal(crmState2.crmLeads.filter((lead) => lead.origin === "laptop").length, 2, "still one copy of each prospect in the CRM");
});

test("Quick messages: each agent keeps her own on the PC, one click sends it on WhatsApp, the history names it, backups bring them back", { skip: !sqlite && "node:sqlite unavailable" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-agent-quick-"));
  const home = path.join(dir, "agent-home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ crmUrl: "http://127.0.0.1:9", key: "cmcg_test", agent: { id: "ag_s", name: "Souad" }, codes: [], programs: [], desk: {}, reportEveryMinutes: 5 }));
  const sent = path.join(dir, "wasend.txt");
  const port = await freePort();
  const child = await startProcess(path.join(__dirname, "..", "agent-app", "server.js"), {
    CMCG_AGENT_HOME: home, CMCG_AGENT_PORT: String(port), CMCG_AGENT_WPN_DB: path.join(dir, "none.db"), CMCG_AGENT_TEST_APP: "",
    CMCG_AGENT_MEDIA_DIR: path.join(dir, "media"), CMCG_AGENT_FAKE_WASEND: sent,
    CMCG_AGENT_FAKE_ADB: path.join(dir, "adb.txt"), CMCG_AGENT_FAKE_ADB_DONE: "1",
  }, "CMCG Agent");
  t.after(() => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const app = `http://127.0.0.1:${port}`;
  const init = await json(`${app}/api/auth/admin-init`, { method: "POST", headers: { "X-CMCG-Desk": "1" }, body: { password: "admin-pass-1" } });
  assert.equal(init.status, 200, init.data.error);
  const LOCAL = { "X-CMCG-Desk": "1", Cookie: init.cookie };
  assert.deepEqual((await json(`${app}/api/agent/quick`, { headers: LOCAL })).data.messages, []);
  assert.equal((await json(`${app}/api/agent/quick`, { method: "POST", headers: LOCAL, body: { label: "", text: "x" } })).status, 400);
  const made = await json(`${app}/api/agent/quick`, { method: "POST", headers: LOCAL, body: { label: "Localisation", text: "Bonjour {prenom}, voici l'adresse.\nÀ bientôt", files: ["localisation-1-plan.jpg", "../evil"] } });
  assert.equal(made.status, 200, made.data.error);
  const [message] = made.data.messages;
  assert.match(message.id, /^qm_[a-f0-9]{12}$/);
  assert.equal(message.text, "Bonjour {prenom}, voici l'adresse.\nÀ bientôt", "line breaks kept");
  assert.deepEqual(message.files, ["localisation-1-plan.jpg", "..evil"], "no path in a file name");
  const renamed = await json(`${app}/api/agent/quick`, { method: "POST", headers: LOCAL, body: { id: message.id, label: "Localisation + plan", text: message.text } });
  assert.deepEqual(renamed.data.messages.map((m) => m.label), ["Localisation + plan"]);
  assert.equal((await json(`${app}/api/agent/quick`, { method: "POST", headers: LOCAL, body: { id: "qm_000000000000", label: "x", text: "y" } })).status, 404);
  assert.equal((await json(`${app}/api/agent/quick`, { headers: { "X-CMCG-Desk": "1" } })).status, 401, "behind the login");

  const lead = (await json(`${app}/api/desk/leads`, { method: "POST", headers: LOCAL, body: { phone: "0612345680", name: "Nora" } })).data.lead;
  const res = await json(`${app}/api/agent/wasend`, { method: "POST", headers: LOCAL, body: { leadId: lead.id, template: "perso", label: "Localisation + plan", text: "Bonjour Nora, voici l'adresse." } });
  assert.equal(res.status, 200, res.data.error);
  assert.equal(res.data.sent, true);
  assert.equal(JSON.parse(fs.readFileSync(sent, "utf8").trim()).text, "Bonjour Nora, voici l'adresse.");
  const tap = res.data.lead.history ? res.data.lead.history.filter((item) => item.type === "tap").pop() : (res.data.history || []).filter((item) => item.type === "tap").pop();
  assert.deepEqual([tap?.template, tap?.label], ["perso", "Localisation + plan"], "the history names the message");
  // A button may be files only; a name is always needed.
  assert.equal((await json(`${app}/api/agent/quick`, { method: "POST", headers: LOCAL, body: { label: "Plan", text: "", files: ["plan.jpg"] } })).status, 200);
  assert.equal((await json(`${app}/api/agent/quick`, { method: "POST", headers: LOCAL, body: { label: "Vide", text: "", files: [] } })).status, 400);
  const plan = (await json(`${app}/api/agent/quick`, { headers: LOCAL })).data.messages.find((m) => m.label === "Plan");
  await json(`${app}/api/agent/quick/${plan.id}`, { method: "DELETE", headers: LOCAL });

  // The phone on the USB cable (a pretend one here): its position and its voice message are
  // written in the history once the phone sent them, on the prospect they were started for.
  const lastTap = (data) => (data.lead.history || data.history || []).filter((item) => item.type === "tap").pop();
  const place = await json(`${app}/api/agent/usb/location`, { method: "POST", headers: LOCAL, body: { leadId: lead.id } });
  assert.equal(place.data.sent, true, place.data.error);
  assert.deepEqual([lastTap(place.data).template, lastTap(place.data).via], ["position", "phone"]);
  assert.equal((await json(`${app}/api/agent/usb/voice`, { method: "POST", headers: LOCAL, body: { leadId: lead.id, action: "explode" } })).status, 400);
  assert.equal((await json(`${app}/api/agent/usb/voice`, { method: "POST", headers: LOCAL, body: { leadId: "nobody", action: "start" } })).status, 404);
  assert.equal((await json(`${app}/api/agent/usb/voice`, { method: "POST", headers: LOCAL, body: { leadId: lead.id, action: "start" } })).data.state, "recording");
  assert.equal((await json(`${app}/api/agent/usb/voice`, { method: "POST", headers: LOCAL, body: { leadId: lead.id, action: "pause" } })).data.state, "paused");
  const second = (await json(`${app}/api/desk/leads`, { method: "POST", headers: LOCAL, body: { phone: "0612345699", name: "Aya" } })).data.lead;
  const voice = await json(`${app}/api/agent/usb/voice`, { method: "POST", headers: LOCAL, body: { leadId: second.id, action: "send" } });
  assert.equal(voice.data.state, "sent");
  assert.equal(voice.data.lead.id, lead.id, "the voice message belongs to the prospect it was started for");
  assert.equal(lastTap(voice.data).template, "vocal");
  assert.equal((await json(`${app}/api/agent/usb/hangup`, { method: "POST", headers: LOCAL, body: {} })).data.ok, true);
  assert.equal((await json(`${app}/api/agent/usb/location`, { method: "POST", headers: { "X-CMCG-Desk": "1" }, body: { leadId: lead.id } })).status, 401, "behind the login");

  // Saved in the PC's data, so in its backups; an import brings back what is missing.
  const backup = Backup.backupOf(JSON.parse(fs.readFileSync(path.join(home, "data", "agent-data.json"), "utf8")));
  assert.equal(backup.quickMessages.length, 1);
  const other = { crmLeads: [] };
  Backup.merge(other, backup);
  assert.equal(other.quickMessages.length, 1);
  assert.equal((await json(`${app}/api/agent/quick/${message.id}`, { method: "DELETE", headers: LOCAL })).data.messages.length, 0);
});

test("Courses: the Formation list is the PC's own, default RH → Cours de soutien, edited in the app without a new install", { skip: !sqlite && "node:sqlite unavailable" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-agent-courses-"));
  const home = path.join(dir, "agent-home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ crmUrl: "http://127.0.0.1:9", key: "cmcg_test", agent: { id: "ag_s", name: "Souad" }, codes: [], programs: [{ id: "prg_rh", name: "RH", active: true }, { id: "prg_old", name: "conta 3", active: true }], desk: { extraFormations: ["Ancienne"] }, reportEveryMinutes: 5 }));
  const env = { CMCG_AGENT_HOME: home, CMCG_AGENT_WPN_DB: path.join(dir, "none.db"), CMCG_AGENT_TEST_APP: "", CMCG_AGENT_MEDIA_DIR: path.join(dir, "media") };
  let port = await freePort();
  let child = await startProcess(path.join(__dirname, "..", "agent-app", "server.js"), { ...env, CMCG_AGENT_PORT: String(port) }, "CMCG Agent");
  t.after(() => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  let app = `http://127.0.0.1:${port}`;
  const init = await json(`${app}/api/auth/admin-init`, { method: "POST", headers: { "X-CMCG-Desk": "1" }, body: { password: "admin-pass-1" } });
  assert.equal(init.status, 200, init.data.error);
  const LOCAL = { "X-CMCG-Desk": "1", Cookie: init.cookie };
  const formations = async () => (await json(`${app}/api/desk/data`, { headers: LOCAL })).data.formations;

  const first = await formations();
  assert.deepEqual(first.map((f) => f.name), ["RH", "RH Executive", "Compta", "Compta complète", "Cours de soutien"], "default list, in this order; old CRM names hidden");
  assert.equal(first[0].id, "prg_rh", "a course named like a CRM programme keeps its id");
  assert.equal((await json(`${app}/api/agent/courses`, { headers: { "X-CMCG-Desk": "1" } })).status, 401, "behind the login");
  assert.equal((await json(`${app}/api/agent/courses`, { method: "POST", headers: LOCAL, body: { courses: ["  "] } })).status, 400, "never an empty list");

  const saved = await json(`${app}/api/agent/courses`, { method: "POST", headers: LOCAL, body: { courses: ["Compta", "  RH   Executive ", "rh executive", "Anglais", "RH"] } });
  assert.equal(saved.status, 200, saved.data.error);
  assert.deepEqual(saved.data.courses, ["Compta", "RH Executive", "Anglais", "RH"], "trimmed, duplicates dropped, order kept");
  assert.deepEqual((await formations()).map((f) => f.name), ["Compta", "RH Executive", "Anglais", "RH"]);
  const lead = (await json(`${app}/api/desk/leads`, { method: "POST", headers: LOCAL, body: { phone: "0612345681", name: "Lina", formation: "anglais" } })).data.lead;
  assert.equal(lead.formation, "Anglais", "a new course is offered and matched at once");

  // Kept after a restart (and in the PC's backups).
  child.kill();
  port = await freePort();
  child = await startProcess(path.join(__dirname, "..", "agent-app", "server.js"), { ...env, CMCG_AGENT_PORT: String(port) }, "CMCG Agent");
  app = `http://127.0.0.1:${port}`;
  const again = await json(`${app}/api/auth/login`, { method: "POST", headers: { "X-CMCG-Desk": "1" }, body: { username: "admin", password: "admin-pass-1" } });
  assert.equal(again.status, 200, again.data.error);
  const list = await json(`${app}/api/agent/courses`, { headers: { "X-CMCG-Desk": "1", Cookie: again.cookie } });
  assert.deepEqual(list.data.courses, ["Compta", "RH Executive", "Anglais", "RH"]);
  const reset = await json(`${app}/api/agent/courses`, { method: "POST", headers: { "X-CMCG-Desk": "1", Cookie: again.cookie }, body: { reset: true } });
  assert.deepEqual(reset.data.courses, ["RH", "RH Executive", "Compta", "Compta complète", "Cours de soutien"]);
  const backup = Backup.backupOf({ meta: { courses: ["X"] }, accounts: [], crmLeads: [], deskTasks: [], deskAppointments: [] });
  const fresh = { meta: {}, crmLeads: [], deskTasks: [], deskAppointments: [] };
  Backup.merge(fresh, backup);
  assert.deepEqual(fresh.meta.courses, ["X"], "a lost PC's course list comes back with its backup");
});

test("My statuses: agents add their own statuses in the app; one click labels the prospect, keeps it « En discussion », with a follow-up", { skip: !sqlite && "node:sqlite unavailable" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-agent-statuses-"));
  const home = path.join(dir, "agent-home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ crmUrl: "http://127.0.0.1:9", key: "cmcg_test", agent: { id: "ag_s", name: "Souad" }, codes: [], programs: [], desk: {}, reportEveryMinutes: 5 }));
  const port = await freePort();
  const child = await startProcess(path.join(__dirname, "..", "agent-app", "server.js"), {
    CMCG_AGENT_HOME: home, CMCG_AGENT_PORT: String(port), CMCG_AGENT_WPN_DB: path.join(dir, "none.db"), CMCG_AGENT_TEST_APP: "", CMCG_AGENT_MEDIA_DIR: path.join(dir, "media"),
  }, "CMCG Agent");
  t.after(() => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const app = `http://127.0.0.1:${port}`;
  const init = await json(`${app}/api/auth/admin-init`, { method: "POST", headers: { "X-CMCG-Desk": "1" }, body: { password: "admin-pass-1" } });
  const LOCAL = { "X-CMCG-Desk": "1", Cookie: init.cookie };
  assert.deepEqual((await json(`${app}/api/agent/statuses`, { headers: LOCAL })).data.statuses, []);
  assert.equal((await json(`${app}/api/agent/statuses`, { headers: { "X-CMCG-Desk": "1" } })).status, 401, "behind the login");
  assert.equal((await json(`${app}/api/agent/statuses`, { method: "POST", headers: LOCAL, body: { statuses: [{ label: "A", days: 1 }, { label: " a ", days: 2 }] } })).status, 400, "no two statuses with the same name");
  const saved = await json(`${app}/api/agent/statuses`, { method: "POST", headers: LOCAL, body: { statuses: [{ label: "Vient avec une amie", days: 3 }, { label: "Attend son salaire", days: 0 }] } });
  assert.equal(saved.status, 200, saved.data.error);
  const [friend, salary] = saved.data.statuses;
  assert.match(friend.id, /^st_[a-f0-9]{10}$/);
  assert.deepEqual([friend.days, salary.days], [3, 0]);
  assert.deepEqual((await json(`${app}/api/desk/data`, { headers: LOCAL })).data.config.customStatuses.map((s) => s.label), ["Vient avec une amie", "Attend son salaire"], "offered in the status window");

  const lead = (await json(`${app}/api/desk/leads`, { method: "POST", headers: LOCAL, body: { phone: "0612345690", name: "Rim" } })).data.lead;
  const act = await json(`${app}/api/desk/leads/${lead.id}/action`, { method: "POST", headers: LOCAL, body: { action: "custom", statusId: friend.id, rev: lead.rev } });
  assert.equal(act.status, 200, act.data.error);
  assert.equal(act.data.lead.status, "contacted", "the real status stays « En discussion » (nothing new for the CRM or Meta)");
  assert.deepEqual([act.data.lead.waiting.code, act.data.lead.waiting.label], ["perso", "Vient avec une amie"]);
  const followUps = async () => (await json(`${app}/api/desk/data`, { headers: LOCAL })).data.tasks.filter((task) => task.leadId === lead.id && task.type === "follow_up" && task.status === "open");
  assert.equal((await followUps()).length, 1, "a follow-up 3 days later");
  const quiet = await json(`${app}/api/desk/leads/${lead.id}/action`, { method: "POST", headers: LOCAL, body: { action: "custom", statusId: salary.id, rev: act.data.lead.rev } });
  assert.equal(quiet.data.lead.waiting.label, "Attend son salaire");
  assert.equal((await followUps()).length, 0, "no follow-up when the status has none (the earlier one is done)");
  assert.equal((await json(`${app}/api/desk/leads/${lead.id}/action`, { method: "POST", headers: LOCAL, body: { action: "custom", statusId: "st_0000000000", rev: quiet.data.lead.rev } })).status, 400, "a removed status is refused");
  const busy = await json(`${app}/api/desk/leads/${lead.id}/action`, { method: "POST", headers: LOCAL, body: { action: "no_answer", rev: quiet.data.lead.rev } });
  assert.equal(busy.data.lead.waiting, null, "any other result ends the label");
  // Renamed or removed later: prospects keep the label they were given.
  await json(`${app}/api/agent/statuses`, { method: "POST", headers: LOCAL, body: { statuses: [{ id: salary.id, label: "Attend sa paie", days: 1 }] } });
  assert.deepEqual((await json(`${app}/api/agent/statuses`, { headers: LOCAL })).data.statuses, [{ id: salary.id, label: "Attend sa paie", days: 1 }], "ids kept when renamed");
});

test("Levels: the Niveau list follows the CRM until the PC edits its own; « Sans niveau » always stays", { skip: !sqlite && "node:sqlite unavailable" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-agent-levels-"));
  const home = path.join(dir, "agent-home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ crmUrl: "http://127.0.0.1:9", key: "cmcg_test", agent: { id: "ag_s", name: "Souad" }, codes: [], programs: [], desk: { levels: ["Sans niveau", "Bac", "Bac+2"] }, reportEveryMinutes: 5 }));
  const port = await freePort();
  const child = await startProcess(path.join(__dirname, "..", "agent-app", "server.js"), {
    CMCG_AGENT_HOME: home, CMCG_AGENT_PORT: String(port), CMCG_AGENT_WPN_DB: path.join(dir, "none.db"), CMCG_AGENT_TEST_APP: "", CMCG_AGENT_MEDIA_DIR: path.join(dir, "media"),
  }, "CMCG Agent");
  t.after(() => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const app = `http://127.0.0.1:${port}`;
  const init = await json(`${app}/api/auth/admin-init`, { method: "POST", headers: { "X-CMCG-Desk": "1" }, body: { password: "admin-pass-1" } });
  const LOCAL = { "X-CMCG-Desk": "1", Cookie: init.cookie };
  const offered = async () => (await json(`${app}/api/desk/data`, { headers: LOCAL })).data.config.levels;
  assert.deepEqual(await offered(), ["Sans niveau", "Bac", "Bac+2"], "the CRM's list by default");
  assert.equal((await json(`${app}/api/agent/levels`, { headers: { "X-CMCG-Desk": "1" } })).status, 401, "behind the login");
  assert.equal((await json(`${app}/api/agent/levels`, { method: "POST", headers: LOCAL, body: { levels: [" "] } })).status, 400, "never an empty list");
  const saved = await json(`${app}/api/agent/levels`, { method: "POST", headers: LOCAL, body: { levels: ["Bac", " Licence ", "licence", "Doctorat"] } });
  assert.equal(saved.status, 200, saved.data.error);
  assert.deepEqual(saved.data.levels, ["Sans niveau", "Bac", "Licence", "Doctorat"], "« Sans niveau » put back first, duplicates dropped");
  assert.equal(saved.data.fixed, "Sans niveau");
  assert.deepEqual(await offered(), ["Sans niveau", "Bac", "Licence", "Doctorat"]);
  const lead = (await json(`${app}/api/desk/leads`, { method: "POST", headers: LOCAL, body: { phone: "0612345691", name: "Aya", level: "Doctorat" } })).data.lead;
  assert.equal(lead.level, "Doctorat");
  const reset = await json(`${app}/api/agent/levels`, { method: "POST", headers: LOCAL, body: { reset: true } });
  assert.deepEqual(reset.data.levels, ["Sans niveau", "Bac", "Bac+2"], "« Default list » follows the CRM list again");
});
