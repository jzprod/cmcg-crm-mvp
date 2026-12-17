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
let drops = 0; // the next requests are cut before any answer, like a connection that fails
let stumbles = 0; // the next requests get a 503, like a site that is having a moment
const server = http.createServer((req, res) => {
  if (drops > 0) { drops -= 1; return req.socket.destroy(); }
  if (stumbles > 0) { stumbles -= 1; res.writeHead(503); return res.end(); }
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

test("A connection that fails once or twice is tried again; three failures say so, with the reason", async () => {
  const zip = Buffer.from("retry");
  serve(noteFor("99.0.0", zip), zip);
  drops = 1;
  assert.equal((await Update.check()).latest, "99.0.0", "one dropped connection is not « no connection »");
  stumbles = 2;
  assert.equal((await Update.check()).newer, true, "nor is a site that answers 503 twice");
  drops = 2; // the note passes at the third try (two drops), then the download at its first
  const done = await Update.install(dir, { dryRun: true });
  assert.equal(done.ok, false, "the test zip is no real package: it is refused after a complete download");
  assert.match(done.error, /could not be unpacked/);
  drops = 3;
  const failed = await Update.check();
  assert.match(failed.error, /No connection to the update site after 3 tries \((ECONNRESET|UND_ERR_SOCKET|SocketError|[\w .-]+)\)/);
  assert.equal(failed.newer, undefined);
  assert.equal(drops, 0);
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
  // A message through the phone (ids seen on a real phone). The conversation: its name, the text waiting, « Send ».
  const W = "com.whatsapp.w4b:id/";
  const titleNode = node({ text: "+212 612-340099", id: `${W}conversation_contact_name`, b: "[200,82][448,128]" });
  const waiting = titleNode + node({ text: "Bonjour Hiba &amp; à demain&#10;15h", id: `${W}entry`, b: "[16,1271][688,1376]" }) + node({ desc: "Send", id: `${W}send`, b: "[584,1376][680,1436]" });
  assert.deepEqual([Adb.chatBar(waiting).title.text, Adb.chatBar(waiting).send.x, Adb.chatBar(waiting).mic], ["+212 612-340099", 632, null]);
  assert.equal(Adb.shareTarget(waiting), null, "the conversation's own « Send » is not a share screen");
  // A file shared to one chat: WhatsApp's list (« 1 selected »), then its preview (« 1 selected recipient »).
  const sendButton = node({ desc: "Send", id: `${W}send`, b: "[608,1392][704,1436]" });
  const picker = node({ text: "1 selected", b: "[104,94][305,153]" }) + node({ text: "+212 612-340099", id: `${W}recipients`, b: "[32,1421][303,1436]" }) + sendButton;
  const preview = node({ desc: "Add a caption", text: "Add a caption…", id: `${W}caption`, b: "[48,1266][676,1358]" }) + node({ desc: "1 selected recipient", id: `${W}recipients_scroller`, b: "[16,1392][295,1436]" })
    + node({ text: "+212 612-340099", b: "[16,1392][295,1436]" }) + sendButton + node({ text: "0:03", id: `${W}duration`, b: "[120,277][203,333]" });
  for (const shown of [picker, preview]) {
    const share = Adb.shareTarget(shown);
    assert.deepEqual([share.count, share.recipients, share.send.x], [1, ["+212 612-340099"], 656]);
    assert.equal(Adb.sameChat(share, "+212 612-340099", "212612340099"), true);
    assert.equal(Adb.sameChat(share, "", "212612340099"), true, "by its number when the chat's name was not read");
    assert.equal(Adb.sameChat(share, "Hiba Test", "212611111111"), false, "another chat: « Send » is not touched");
  }
  const saved = Adb.shareTarget(node({ text: "1 selected" }) + node({ text: "Hiba Test", id: `${W}recipients`, b: "[32,1421][303,1436]" }) + sendButton);
  assert.equal(Adb.sameChat(saved, "Hiba Test", "212612340099"), true, "a saved contact: by the name of the chat that the number's link opened");
  assert.equal(Adb.sameChat(saved, "Hiba", "212612340099"), false);
  const two = Adb.shareTarget(node({ text: "2 selected" }) + node({ text: "+212 612-340099, Hiba", id: `${W}recipients`, b: "[32,1421][303,1436]" }) + sendButton);
  assert.equal(Adb.sameChat(two, "+212 612-340099, Hiba", "212612340099"), false, "two chats selected: never");
  assert.equal(Adb.sameChat(Adb.shareTarget(node({ text: "Send to…" }) + sendButton), "Hiba", "212612340099"), false, "nobody selected");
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

test("Incoming calls: what the phone says is read as ringing, running or nothing, and the right button is found", () => {
  const Adb = require("../agent-app/lib/adb");
  const tel = (first, number = "") => `    mCallState=${first}\n    mCallIncomingNumber=${number}\n    mCallState=0\n    mCallIncomingNumber=\n`;
  const note = (channel, actions, title) => `    NotificationRecord(0x0e716e5c: pkg=com.whatsapp.w4b user=UserHandle{0} id=23 tag=null importance=4 key=0|com.whatsapp.w4b|23|null|10195appImportanceLocked=false: Notification(channel=${channel} pri=2 contentView=null vibrate=null sound=null defaults=0x0 flags=0x2e2 color=0xff1b8755 category=call groupKey=call_notification_group${actions ? ` actions=${actions}` : ""} vis=PRIVATE publicVersion=Notification(channel=null pri=1 contentView=null vibrate=null sound=null defaults=0x0 flags=0x0 color=0xff1b8755 category=call vis=PRIVATE)))\n      icon=Icon(typ=RESOURCE pkg=com.whatsapp.w4b id=0x7f0807ae)\n          android.title=String (${title})\n`;
  const chat = "    NotificationRecord(0x02e95c7f: pkg=com.whatsapp.w4b user=UserHandle{0} id=4 tag=null importance=4 key=0|com.whatsapp.w4b|4|null|10195appImportanceLocked=false: Notification(channel=individual_chat_defaults_2 pri=1 actions=2 vis=PRIVATE))\n          android.title=String (Une cliente)\n";
  const archive = "    StatusBarNotification(pkg=com.whatsapp.w4b user=UserHandle{0} id=23 tag=null key=0|com.whatsapp.w4b|23|null|10195: Notification(channel=voip_notification_5 pri=2 category=call actions=2 vis=PRIVATE))\n";
  const all = (phone, notes = "", services = "") => `${phone}==\n${notes}==\n${services}`;
  const none = { state: "", kind: "", number: "", title: "", app: "" };
  assert.deepEqual(Adb.incomingOf(""), none);
  // A normal call: the state of the SIM card that rings, with the caller's number. The number of a finished call stays written: not a call.
  assert.deepEqual(Adb.incomingOf(all(tel(1, "+212661223344"))), { ...none, state: "ringing", kind: "sim", number: "212661223344" });
  assert.deepEqual(Adb.incomingOf(all(tel(0, "+212661223344"))), none);
  assert.deepEqual(Adb.incomingOf(all(tel(2, "+212661223344"))), { ...none, state: "talking", kind: "sim" });
  assert.deepEqual(Adb.incomingOf(all("    mCallState=0\n    mCallIncomingNumber=+212600000001\n    mCallState=1\n    mCallIncomingNumber=0661223344\n")).number, "0661223344", "the second SIM card rings: its number, not the old one of the first");
  // A WhatsApp call: its call notification with two buttons rings; the caller is its title (a name, or a number in writing-direction marks).
  assert.deepEqual(Adb.incomingOf(all(tel(0), chat + note("voip_notification_5", 2, "Karim B"))), { ...none, state: "ringing", kind: "whatsapp", title: "Karim B", app: "com.whatsapp.w4b" });
  assert.equal(Adb.incomingOf(all(tel(0), note("voip_notification_5", 2, "‪+212 661-223344‬"))).title, "+212 661-223344");
  // One button: a call that runs. A message's notification, or the phone's list of past notifications: nothing.
  assert.deepEqual(Adb.incomingOf(all(tel(0), note("voip_notification_5", 1, "Karim B"))), { ...none, state: "talking", kind: "whatsapp", app: "com.whatsapp.w4b" });
  assert.deepEqual(Adb.incomingOf(all(tel(0), chat + archive)), none);
  assert.deepEqual(Adb.incomingOf(all(tel(0), chat, "  * ServiceRecord{268b7e1 u0 com.whatsapp.w4b/com.whatsapp.calling.service.VoiceFGService}\n")), { ...none, state: "talking", kind: "whatsapp", app: "com.whatsapp.w4b" });

  // The buttons. WhatsApp's own screen: by its name in the screen. The phone's strip: « Répondre » beside « Refuser » only.
  const node = (attrs) => `<node ${Object.entries({ text: "", "content-desc": "", "resource-id": "", package: "com.android.systemui", bounds: "[0,0][10,10]", ...attrs }).map(([key, value]) => `${key}="${value}"`).join(" ")} />`;
  const own = node({ package: "com.whatsapp.w4b", "resource-id": "com.whatsapp.w4b:id/accept_incoming_call_view", bounds: "[700,1800][900,2000]" }) + node({ package: "com.whatsapp.w4b", "resource-id": "com.whatsapp.w4b:id/decline_incoming_call_view", bounds: "[100,1800][300,2000]" });
  assert.deepEqual([Adb.ringTarget(own, true).x, Adb.ringTarget(own, false).x], [800, 200]);
  const strip = node({ text: "Refuser", bounds: "[100,300][400,380]" }) + node({ text: "Répondre", bounds: "[600,300][900,380]" });
  assert.deepEqual([Adb.ringTarget(strip, true).x, Adb.ringTarget(strip, false).x], [750, 250]);
  const message = node({ text: "Répondre", bounds: "[600,300][900,380]" }) + node({ text: "Marquer comme lu", bounds: "[100,300][400,380]" });
  assert.equal(Adb.ringTarget(message, true), null, "the « Répondre » of a message is never touched");
  assert.equal(Adb.ringTarget(node({ text: "Refuser", bounds: "[100,900][400,980]" }) + node({ text: "Répondre", bounds: "[600,300][900,380]" }), true), null, "not on the same line: not the call's buttons");
});
