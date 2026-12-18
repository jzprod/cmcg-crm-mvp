// The laptop app in Arabic, the two keys of the « appeler » windows, and hanging up from the laptop.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const words = require("../public/desk-ar-words.js");
const DeskAr = require("../public/desk-ar.js");
const MsgPop = require("../agent-app/lib/msgpop.js");
const Alert = require("../agent-app/lib/alert.js");

const holes = (text) => new Set(text.match(/\{\d+\}/g) || []);
const LEFT_OUT = /[\u202a\u202c\u200e\u200f]/g;

test("Arabic: every text has its Arabic, and no value of the app is invented in it", () => {
  const entries = Object.entries(words);
  assert.ok(entries.length > 1900);
  for (const [from, to] of entries) {
    assert.ok(String(to).trim(), `empty: ${from}`);
    for (const hole of holes(to)) assert.ok(holes(from).has(hole), `${hole} is not in: ${from}`);
  }
});

test("Arabic: the statuses, chips and buttons of the Desk are all known", () => {
  const Desk = require("../desk.js");
  const texts = [...Object.values(Desk.OUTCOMES || {}).map((item) => item.label || item), ...Object.values(Desk.STATUSES || {}).map((item) => item.label || item), "Sans réponse", "À rappeler", "PROSPECT SUIVANT", "Raccrocher", "Téléphone", "Prospects", "Aujourd'hui"];
  const missing = texts.filter((text) => typeof text === "string" && /[a-zà-ÿ]{3}/i.test(text) && !/[\u0600-\u06ff]/.test(DeskAr.say(text)));
  assert.deepEqual(missing, []);
});

test("Arabic: values are kept, dates said, and what people write is left as it is", () => {
  const say = (text) => DeskAr.say(text).replace(LEFT_OUT, "");
  assert.match(say("il y a 12 min"), /12/);
  assert.equal(say("ven. 18 déc. 15:00"), "الجمعة 18 دجنبر 15:00");
  assert.equal(say("06 12 34 56 78"), "06 12 34 56 78");
  for (const text of ["Hiba El Amrani", "Appel de Karim", "RDV avec mon frère", "Bonjour, je veux des infos"]) assert.equal(say(text), text);
});

test("Arabic: a window of Windows keeps the name, the prospect's words and the number in the right order", () => {
  const view = DeskAr.view(Alert.viewOf({ name: "Karim B.", phone: "06 12 34 00 99", message: "Bonjour, je veux des infos", usb: true, alt: true, altPhone: "05 39 00 00 11" }));
  assert.equal(view.rtl, true);
  assert.equal(view.name.replace(LEFT_OUT, ""), "Karim B.");
  assert.ok(view.quote.includes("Bonjour, je veux des infos"));
  assert.ok(view.sub.includes("06\u00a012\u00a034\u00a000\u00a099"), "one block, so that it is not read backwards");
  assert.match(view.call, /[\u0600-\u06ff]/);
  assert.equal(view.enter, "alt", "what the key does is not a text");
});

test("Arabic: the window in the corner (« vous a réécrit ») has no French left, whatever the time since the last exchange", () => {
  const hour = 3600 * 1000;
  const shown = (extra, more) => DeskAr.view(MsgPop.viewOf({ name: "Hiba El Amrani", phone: "06 12 34 56 78", number: "212612345678", status: "Intéressé", formation: "Compta", message: "Bonjour, une place ?", ...extra }, more));
  for (const quietMs of [hour / 3, hour, 26 * hour, 49 * hour, 12 * 24 * hour, 400 * 24 * hour]) {
    const { sub } = shown({ quietMs });
    assert.doesNotMatch(sub, /\p{Script=Latin}/u, MsgPop.sinceLabel(quietMs));
    assert.deepEqual([sub.split(" · ").length, sub.includes(String(MsgPop.sinceLabel(quietMs).match(/\d+/)[0]))], [4, true], "every piece is there, with the time");
  }
  for (const view of [shown({ intro: true }), shown({ quietMs: 50 * hour }, { test: true, more: 3 }), shown({ number: "", phone: "", quietMs: 50 * hour }, { more: 1 })]) {
    ["badge", "sub", "reply", "call", "more"].forEach((key) => assert.doesNotMatch(view[key], /\p{Script=Latin}/u, `${key}: ${view[key]}`));
    assert.match(view.name, /Hiba El Amrani/);
    assert.match(view.quote, /Bonjour, une place \?/, "her own words, as she wrote them");
  }
});

test("Arabic: the reminders that Windows shows (due, late), for every kind of task", () => {
  const Desk = require("../desk.js");
  const now = Date.now(), at = (minutes) => new Date(now - minutes * 60000).toISOString();
  const kinds = Object.keys(Desk.TASK_TYPES);
  const state = { crmLeads: kinds.map((type) => ({ id: `l_${type}`, desk: true, name: "Hiba El Amrani" })), deskTasks: kinds.flatMap((type) => [
    { id: `due_${type}`, type, status: "open", agentId: "a", leadId: `l_${type}`, dueAt: at(1) },
    { id: `late_${type}`, type, status: "open", agentId: "a", leadId: `l_${type}`, dueAt: at(180), notifiedAt: at(180) }]) };
  const jobs = Desk.collectReminders(state, now, { agentId: "a" });
  assert.equal(jobs.length, kinds.length * 2);
  for (const job of jobs) for (const text of [job.title, job.body, `${job.title} · ${job.body}`]) {
    assert.doesNotMatch(DeskAr.say(text).replace(/Hiba|Sales Desk/g, ""), /\p{Script=Latin}/u, `${text} -> ${DeskAr.say(text)}`);
  }
});

test("Arabic: a name, a note or a message that is also a word of the app stays as it was written", () => {
  assert.notEqual(DeskAr.say("Rose"), "Rose", "the name of a colour in the app, and a first name: the pages have to say which");
  const name = (info) => DeskAr.view(Alert.viewOf({ phone: "06 12 34 00 99", ...info })).name.replace(LEFT_OUT, "");
  assert.equal(name({ name: "Rose" }), "Rose");
  assert.equal(name({ name: "" }), "06\u00a012\u00a034\u00a000\u00a099", "no name: the number, in one block");
  assert.match(DeskAr.view({ name: "Numéro masqué" }).name, /[\u0600-\u06ff]/);
  const source = fs.readFileSync(path.join(__dirname, "..", "public", "desk-ui.js"), "utf8");
  const tags = [...source.matchAll(/<(?:b|h2|h3|strong|em)([^<>]*)>\$\{esc\((?:lead|nextLead)\.(?:name|notes)\b/g)];
  assert.ok(tags.length >= 5, `${tags.length} places found`);
  tags.forEach((tag) => assert.ok(tag[1].includes("data-ar-keep"), tag[0]));
  assert.ok(!source.includes("${esc(lead.firstMessage)}"), "the first message: asWritten()");
});

test("The same two keys in every window that calls: Space is WhatsApp, Enter the normal call", () => {
  const lead = Alert.viewOf({ name: "Hiba", phone: "06 12 34 00 99", usb: true, alt: true });
  assert.deepEqual([lead.key, lead.altKey, lead.enter], ["Espace", "Entrée", "alt"]);
  assert.match(lead.alt, /^Appel normal/);
  assert.ok(!Alert.viewOf({ name: "Hiba", phone: "06 12 34 00 99" }).alt, "no normal call without the phone");
  const sim = Alert.callbackViewOf({ name: "Hiba", phone: "06 12 34 00 99", usb: true, channel: "sim", alt: true });
  assert.deepEqual([sim.key, sim.altKey, sim.enter], ["Entrée", "Espace", "call"]);
  const wa = Alert.callbackViewOf({ name: "Hiba", phone: "06 12 34 00 99", usb: true, channel: "whatsapp", alt: true });
  assert.deepEqual([wa.key, wa.altKey, wa.enter], ["Espace", "Entrée", "alt"]);
});

const freePort = () => new Promise((resolve) => { const server = net.createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
async function until(look, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const value = await look(); if (value) return value; } catch { /* not yet */ } await new Promise((resolve) => setTimeout(resolve, 50)); }
  return null;
}

test("Laptop app: the call that runs on the phone is hung up from the laptop, and the windows speak her language", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-agent-live-"));
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ crmUrl: "http://127.0.0.1:9", key: "cmcg_test", agent: { id: "ag_s", name: "Souad" }, codes: [], programs: [], desk: {}, reportEveryMinutes: 5, usbCalls: true, newLeadAlert: false, callbackAlert: false }));
  const file = (name) => path.join(dir, `${name}.txt`);
  const port = await freePort();
  // Nothing here reaches this PC nor a phone: each window, phone and WhatsApp is a file.
  const child = spawn(process.execPath, ["--no-warnings", path.join(__dirname, "..", "agent-app", "server.js")], { stdio: "ignore", env: {
    ...process.env, CMCG_AGENT_HOME: home, CMCG_AGENT_PORT: String(port), CMCG_AGENT_WPN_DB: path.join(dir, "none.db"), CMCG_AGENT_TEST_APP: "", CMCG_AGENT_HEADLESS: "1",
    CMCG_AGENT_MEDIA_DIR: path.join(dir, "media"), CMCG_AGENT_EXPORT_DIR: path.join(dir, "exports"), CMCG_AGENT_FAKE_ALERT: file("alert"), CMCG_AGENT_FAKE_WACALL: file("wacall"),
    CMCG_AGENT_FAKE_WASEND: file("wasend"), CMCG_AGENT_FAKE_WAREAD: file("waread"), CMCG_AGENT_FAKE_CLIPBOARD: file("clipboard"), CMCG_AGENT_FAKE_ADB: file("adb"), CMCG_AGENT_FAKE_ADB_DONE: "1", CMCG_AGENT_RING_SCAN_MS: "100",
  } });
  t.after(() => { child.kill(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  const app = `http://127.0.0.1:${port}`;
  assert.ok(await until(async () => (await fetch(`${app}/`)).ok));
  const ask = async (pathName, body, cookie = "") => {
    const response = await fetch(app + pathName, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", "X-CMCG-Desk": "1", Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json(), cookie: (response.headers.get("set-cookie") || "").split(";")[0] };
  };
  const { cookie } = await ask("/api/auth/admin-init", { password: "admin-pass-1" });
  const read = (name) => { try { return fs.readFileSync(file(name), "utf8"); } catch { return ""; } };
  const hangs = () => (read("adb").match(/ENDCALL/g) || []).length;
  const bars = () => read("alert").split("\n").filter((line) => line.includes('"theme":"live"')).map((line) => JSON.parse(line));
  const phoneSays = (state) => (state ? fs.writeFileSync(`${file("adb")}.ring`, `mCallState=${state}\nmCallIncomingNumber=\n==\n==\n`) : fs.rmSync(`${file("adb")}.ring`, { force: true }));
  const running = async () => (await ask("/api/agent/call", null, cookie)).data.call;

  assert.ok(!(await running()), "nothing runs");
  phoneSays(2);
  assert.ok(await until(running), "the app sees the call of the phone");
  assert.ok(await until(() => bars().length === 1), "its small window is open");
  assert.equal(bars()[0].hang, "Raccrocher");
  fs.writeFileSync(`${file("alert")}.live`, "hang:space");
  assert.ok(await until(() => hangs() === 1), "Space: the phone ends the call");
  phoneSays(0);
  fs.rmSync(`${file("adb")}.ring`, { force: true });
  assert.ok(await until(async () => !(await running())));

  // In Arabic, kept for her account; a language the app does not have is refused or ignored.
  assert.equal((await ask("/api/agent/lang", { lang: "ar" }, cookie)).status, 200);
  assert.equal((await ask("/api/agent/status", null, cookie)).data.lang, "ar");
  await ask("/api/agent/lang", { lang: "xx" }, cookie);
  assert.ok(["ar", "fr"].includes((await ask("/api/agent/status", null, cookie)).data.lang));
  await ask("/api/agent/lang", { lang: "ar" }, cookie);
  phoneSays(2);
  assert.ok(await until(() => bars().length === 2, 20000));
  assert.deepEqual([bars()[1].rtl, /[\u0600-\u06ff]/.test(bars()[1].hang)], [true, true]);
  const page = await ask("/api/agent/usb/hangup", {}, cookie);
  assert.deepEqual([page.status, page.data.ok, hangs()], [200, true, 2], "the red button of the app does the same");
  phoneSays(0);
  for (const name of ["/desk-ar.js", "/desk-ar-words.js"]) assert.equal((await fetch(app + name)).status, 200);
});

test("A call started and left without a result is known to the page", () => {
  const Desk = require("../desk.js");
  const source = fs.readFileSync(path.join(__dirname, "..", "public", "desk-ui.js"), "utf8");
  assert.match(source, /résultat à noter/);
  const state = { crmLeads: [], agents: [{ id: "ag_s", name: "Souad" }], settings: {} };
  const actor = { agentId: "ag_s", agentName: "Souad", by: "Souad", role: "agent", isAgent: true };
  const { lead } = Desk.createProspect(state, { phone: "0612345678", name: "Hiba" }, actor);
  Desk.logTap(state, lead, "wacall", actor);
  const shown = Desk.deskPayload(state, actor).leads.find((item) => item.id === lead.id);
  assert.ok(Date.parse(shown.lastTapAt), "when the call was started");
  assert.deepEqual([shown.status, shown.lastCallAt], ["new", ""], "still no result");
});

// An update that leaves one file out stops the app on every laptop.
test("The package and the installer carry every file the laptop app needs", () => {
  const root = path.join(__dirname, "..");
  const listOf = (name) => {
    const found = fs.readFileSync(path.join(root, "agent-app", name), "utf8").split("\n").find((line) => line.includes('"desk-ui.js"') && line.includes("@("));
    return found.slice(found.indexOf("@("), found.indexOf(")")).match(/"([^"]+)"/g).map((item) => item.slice(1, -1)).sort();
  };
  const packed = listOf("pack.ps1");
  assert.deepEqual(listOf("install.ps1"), packed, "the same list in both");
  const needed = new Set();
  for (const file of ["server.js", ...fs.readdirSync(path.join(root, "agent-app", "lib")).map((name) => `lib/${name}`)]) {
    const code = fs.readFileSync(path.join(root, "agent-app", file), "utf8");
    for (const [, name] of code.matchAll(/require\("(?:\.\.\/)+public\/([^"]+)"\)/g)) needed.add(name.endsWith(".js") ? name : `${name}.js`);
  }
  for (const [, name] of fs.readFileSync(path.join(root, "agent-app", "public", "index.html"), "utf8").matchAll(/(?:src|href)="\/([\w.-]+)"/g)) if (!fs.existsSync(path.join(root, "agent-app", "public", name))) needed.add(name);
  for (const name of needed) assert.ok(packed.includes(name), `${name} is in the package`);
  assert.ok(needed.has("desk-ar.js"));
});
