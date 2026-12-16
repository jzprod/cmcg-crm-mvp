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

test("USB phone: the right buttons on WhatsApp's screens, never an old call or position of the conversation", async () => {
  const Adb = require("../agent-app/lib/adb");
  const node = (o) => `<node text="${o.text || ""}" resource-id="${o.id || ""}" package="${o.pkg || "com.whatsapp.w4b"}" content-desc="${o.desc || ""}" bounds="${o.b || "[0,0][10,10]"}" />`;
  // Calls: an old call in the conversation is labelled « Voice call » too.
  const oldCall = node({ desc: "Voice call", id: "com.whatsapp.w4b:id/bubble_bg", b: "[300,400][700,480]" });
  const callButton = node({ desc: "Call", b: "[544,64][640,160]" });
  assert.equal(Adb.callTarget(oldCall), null);
  const first = Adb.callTarget(oldCall + callButton);
  assert.deepEqual([first.node.x, first.node.y, first.final], [592, 112, false]);
  assert.equal(Adb.callTarget(oldCall + callButton + node({ desc: "Voice call", b: "[296,185][656,281]" })).final, true);
  assert.equal(Adb.callTarget(node({ desc: "Call", pkg: "com.other.app" })), null, "only WhatsApp's own buttons");
  // Position: the paperclip, then « Location » only when it came with the list, then « Send your current location ».
  const oldPlace = node({ desc: "Location", id: "com.whatsapp.w4b:id/bubble_bg", b: "[100,400][500,600]" });
  const clip = node({ desc: "Attach", id: "com.whatsapp.w4b:id/input_attach_button", b: "[500,1500][580,1580]" });
  const chat = oldPlace + clip;
  assert.equal(Adb.locationTarget(chat).step, "attach");
  const entry = node({ text: "Location", b: "[300,1100][420,1220]" });
  assert.equal(Adb.locationTarget(chat + entry).step, "attach", "without the screen before, a name alone is not trusted");
  const before = new Set(["com.whatsapp.w4b:id/bubble_bg||Location", "com.whatsapp.w4b:id/input_attach_button||Attach"]);
  // A position already sent sits in the chat as « Location » too, and moves when the list opens: still not the entry.
  const sentPlace = node({ desc: "Location", id: "com.whatsapp.w4b:id/thumb_button", b: "[170,551][678,829]" });
  assert.equal(Adb.locationTarget(sentPlace + clip, before).step, "attach");
  assert.equal(Adb.locationTarget(sentPlace + clip + node({ desc: "Location", id: "com.whatsapp.w4b:id/pickfiletype_location_holder", b: "[0,1202][180,1314]" })).node.x, 90, "WhatsApp's own entry is known without the screen before");
  assert.deepEqual([Adb.locationTarget(chat + entry, before).step, Adb.locationTarget(chat + entry, before).node.x], ["place", 360]);
  assert.equal(Adb.locationTarget(node({ text: "Envoyer votre localisation actuelle", b: "[0,900][720,1000]" })).step, "send");
  assert.equal(Adb.locationTarget(node({ text: "Hello" })), null);
  // Hang up behind a conversation: WhatsApp's strip, not a message that says the same words.
  assert.ok(Adb.callStrip(node({ text: "Tap to return to call", b: "[0,50][720,120]" })));
  assert.equal(Adb.callStrip(node({ text: "appel en cours", id: "com.whatsapp.w4b:id/message_text" })), null);
  // The strip seen on a real phone has its own red button; the call screen has another one.
  const strip = node({ id: "com.whatsapp.w4b:id/incall_baner", b: "[0,56][720,176]" }) + node({ desc: "WhatsApp voice call with +212 600-000000 - Ringing", id: "com.whatsapp.w4b:id/title_layout", b: "[136,56][584,176]" });
  const leave = node({ desc: "Leave call", id: "com.whatsapp.w4b:id/end_call_btn", b: "[600,68][704,164]" });
  assert.ok(Adb.callStrip(strip));
  // With a call already running, its strip is no « Call » button: only the one of the conversation's bar is.
  const bar = node({ desc: "Call", b: "[544,184][640,280]" });
  assert.equal(Adb.callTarget(strip + leave), null);
  assert.deepEqual([Adb.callTarget(strip + leave + bar).node.y, Adb.callTarget(strip + leave + bar).final], [232, false]);
  assert.deepEqual([Adb.endCallTarget(strip + leave).x, Adb.endCallTarget(strip + leave).y], [652, 116]);
  assert.equal(Adb.endCallTarget(node({ id: "com.whatsapp.w4b:id/end_call_button", b: "[300,1300][420,1420]" })).x, 360);
  assert.equal(Adb.endCallTarget(strip), null, "a strip without a red button is touched to bring the call screen back");
  assert.equal(Adb.endCallTarget(node({ desc: "Voice call", id: "com.whatsapp.w4b:id/bubble_bg" }) + node({ text: "Leave call", id: "com.whatsapp.w4b:id/message_text" })), null, "an old call or a message of the conversation is not a button");
  // A WhatsApp call lasts as long as its service: read in the phone's list of services.
  assert.equal(Adb.callService("  * ServiceRecord{268b7e1 u0 com.whatsapp.w4b/com.whatsapp.calling.service.VoiceFGService}\n    isForeground=true"), "com.whatsapp.w4b");
  assert.equal(Adb.callService("  * ServiceRecord{1 u0 com.whatsapp/com.whatsapp.voipcalling.VoiceFGService}"), "com.whatsapp");
  assert.equal(Adb.callService("  * ServiceRecord{db21c41 u0 com.whatsapp.w4b/com.whatsapp.messageservice.messaging.MessageService}\n  * Destroy ServiceRecord{3f u0 com.whatsapp.w4b/com.whatsapp.calling.service.VoiceFGService}"), "", "no call: no call service, a stopped one does not count");
  // Voice message. Paused, the screen is read (ids and labels seen on a real phone);
  // a voice message of the conversation, or the idle bin WhatsApp keeps hidden, is not a recording.
  const mic = node({ desc: "Voice message, Button. Double tap and hold to record.", id: "com.whatsapp.w4b:id/voice_note_btn", b: "[605,1405][701,1456]" });
  const idle = mic + node({ id: "com.whatsapp.w4b:id/voice_cancel_trashcan" }) + node({ desc: "Voice message, 0 seconds elapsed", id: "com.whatsapp.w4b:id/audio_seekbar" }) + node({ desc: "Play voice message", id: "com.whatsapp.w4b:id/control_btn" });
  assert.deepEqual([Adb.voiceControls(idle).state, Adb.voiceControls(idle).mic.x], ["none", 653]);
  assert.equal(Adb.voiceControls(node({ desc: "Voice message, 0 seconds elapsed", id: "com.whatsapp.w4b:id/audio_seekbar" })).mic, null);
  const draft = node({ desc: "Discard voice message", id: "com.whatsapp.w4b:id/voice_note_cancel_btn_v2", b: "[24,1368][136,1456]" })
    + node({ text: "Resume", desc: "Resume", id: "com.whatsapp.w4b:id/voice_note_draft_stop_btn_v2", b: "[136,1368][576,1456]" })
    + node({ desc: "Send", id: "com.whatsapp.w4b:id/draft_send_v2", b: "[576,1368][696,1456]" });
  const paused = Adb.voiceControls(draft);
  assert.deepEqual([paused.state, paused.resume.x, paused.send.x, paused.drop.x, paused.pause], ["paused", 356, 636, 80, null]);
  assert.equal(Adb.voiceControls(node({ text: "Pause", id: "com.whatsapp.w4b:id/voice_note_draft_stop_btn_v2" }) + node({ id: "com.whatsapp.w4b:id/draft_send_v2" })).state, "recording");
  assert.equal(Adb.voiceControls(node({ desc: "Reprendre" }) + node({ desc: "Envoyer" })).state, "paused", "by their names when the ids are not these");
  // Recording, the screen cannot be read: the phone's own journal says whether WhatsApp records.
  const journal = (...events) => events.map((event, i) => `12-16 09:0${i}:07:132 rec ${event} riid:1535 uid:10195 session:2433 src:MIC pack:com.whatsapp.w4b`).join("\n");
  assert.equal(Adb.recordingIn(journal("start", "stop", "start")), true);
  assert.equal(Adb.recordingIn(journal("start", "stop")), false);
  assert.equal(Adb.recordingIn("12-16 09:00:07:132 rec start riid:1 uid:1 session:2 src:MIC pack:com.other.recorder"), false, "another app recording is not WhatsApp");
  assert.equal(Adb.recordingIn(""), false);
  assert.equal(Adb.recordingIn("12-16 09:26:40:818 rec start riid:1903 uid:10195 session:3081 src:VOICE_COMMUNICATION pack:com.whatsapp.w4b"), false, "a WhatsApp call uses the microphone too: no voice message");
  assert.equal(Adb.recordingIn(journal("start") + "\n12-16 09:26:40:818 rec start riid:1903 uid:10195 session:3081 src:VOICE_COMMUNICATION pack:com.whatsapp.w4b\n12-16 09:26:49:548 rec stop riid:1903 uid:10195 session:3081 src:VOICE_COMMUNICATION pack:com.whatsapp.w4b"), true);

  // A pretend phone: commands go out, nothing is said to be sent or recorded.
  const log = path.join(dir, "adb-more.txt");
  process.env.CMCG_AGENT_FAKE_ADB = log;
  assert.deepEqual(await Adb.sendLocation(dir, "0612345678"), { ok: true, sent: false });
  assert.deepEqual(await Adb.voice(dir, "0612345678", "start"), { ok: true, state: "none" });
  assert.deepEqual(await Adb.voice(dir, "0612345678", "send"), { ok: true, state: "none" });
  assert.equal((await Adb.sendLocation(dir, "12")).ok, false);
  assert.equal((await Adb.hangUp(dir)).ok, true);
  assert.match(fs.readFileSync(log, "utf8"), /KEYCODE_ENDCALL/);
  delete process.env.CMCG_AGENT_FAKE_ADB;
});
