// Check for updates (agent-app/lib/update.js): signed note, same version offers
// nothing, a newer one is downloaded and checked; anything unsigned or altered is refused.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const keys = crypto.generateKeyPairSync("ed25519");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-update-test-"));
// The module reads the public key beside package.json: point it at a test pair.
const realRead = fs.readFileSync;
fs.readFileSync = (file, ...rest) => (String(file).endsWith("update-key.pub.pem") ? keys.publicKey.export({ type: "spki", format: "pem" }) : realRead(file, ...rest));
const Update = require("../agent-app/lib/update");
const pem = keys.privateKey.export({ type: "pkcs8", format: "pem" });

let files = {};
const server = http.createServer((req, res) => {
  const body = files[req.url];
  if (body === undefined) { res.writeHead(404); return res.end(); }
  res.writeHead(200); return res.end(body);
});
const noteFor = (version, zip, key = pem) => { const note = { app: "cmcg-agent", version, sha256: crypto.createHash("sha256").update(zip).digest("hex"), size: zip.length, notes: "Test" }; note.sig = Update.sign(note, key); return note; };
const serve = (note, zip) => { files = { [`/latest/download/${Update.NOTE}`]: JSON.stringify(note), [`/download/agent-v${note.version}/${Update.ZIP}`]: zip }; };

test.before(async () => { await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); process.env.CMCG_AGENT_UPDATE_BASE = `http://127.0.0.1:${server.address().port}`; });
test.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.readFileSync = realRead; });

test("Versions compare as numbers", () => {
  assert.equal(Update.compare("1.10.0", "1.9.9"), 1);
  assert.equal(Update.compare("1.1.0", "1.1.0"), 0);
  assert.equal(Update.compare("1.0.9", "1.1.0"), -1);
});

test("Same version: up to date, nothing to download; no release yet: the same answer", async () => {
  const zip = Buffer.from("same");
  serve(noteFor(Update.current(), zip), zip);
  const found = await Update.check();
  assert.equal(found.newer, false);
  assert.equal(found.latest, Update.current());
  assert.equal((await Update.install(dir)).ok, false);
  files = {};
  assert.equal((await Update.check()).newer, false);
});

test("A newer signed version is offered; an older one is not", async () => {
  const zip = Buffer.from("newer");
  serve(noteFor("99.0.0", zip), zip);
  const found = await Update.check();
  assert.equal(found.newer, true);
  assert.equal(found.latest, "99.0.0");
  serve(noteFor("0.0.1", zip), zip);
  assert.equal((await Update.check()).newer, false);
});

test("Refused: a note signed by another key, a note changed after signing, a zip that is not the signed one", async () => {
  const zip = Buffer.from("payload");
  const other = crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });
  serve(noteFor("99.0.0", zip, other), zip);
  assert.match((await Update.check()).error, /not signed/);
  const note = noteFor("99.0.0", zip);
  serve({ ...note, version: "99.0.1" }, zip);
  assert.match((await Update.check()).error, /not signed/);
  serve(note, Buffer.from("tampered"));
  const result = await Update.install(dir, { dryRun: true });
  assert.equal(result.ok, false);
  assert.match(result.error, /does not match/);
  assert.equal(fs.existsSync(path.join(dir, "updates", "99.0.0")), false);
});

test("USB calls: the phone is told to dial the international number, or to open the WhatsApp chat", async () => {
  const Adb = require("../agent-app/lib/adb");
  const log = path.join(dir, "adb.txt");
  process.env.CMCG_AGENT_FAKE_ADB = log;
  assert.equal(Adb.international("06 12 34 56 78"), "212612345678");
  assert.equal(Adb.international("+33 6 12 34 56 78"), "33612345678");
  assert.deepEqual(await Adb.status(dir), { installed: true, phone: "ready" });
  assert.equal((await Adb.dial(dir, "0612345678")).ok, true);
  assert.equal((await Adb.openWhatsApp(dir, "0612345678")).ok, true);
  assert.equal((await Adb.dial(dir, "12")).ok, false);
  const sent = fs.readFileSync(log, "utf8");
  assert.match(sent, /android\.intent\.action\.CALL -d tel:\+212612345678/);
  assert.match(sent, /android\.intent\.action\.VIEW -d https:\/\/wa\.me\/212612345678/);
  delete process.env.CMCG_AGENT_FAKE_ADB;
});
