// A message through the phone on the USB cable (agent-app/lib/adb.js sendMessage), played
// against a pretend phone: its screens are WhatsApp's as the phone describes them (ids seen
// on a real phone), and it does what a touch would do. No phone, no adb, nothing is sent.
// What these tests cannot say: how a real phone and a real WhatsApp behave. They say that
// the app never touches « Send » on a text it has not recognised, and never says « sent »
// for something it has not seen leave.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Adb = require("../agent-app/lib/adb");

const W = "com.whatsapp.w4b:id/";
const xmlText = (value) => String(value || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/\n/g, "&#10;");
const node = (o) => `<node text="${xmlText(o.text)}" resource-id="${o.id || ""}" package="${o.pkg || "com.whatsapp.w4b"}" content-desc="${xmlText(o.desc)}" bounds="${o.b || "[0,0][10,10]"}" />`;
const SEND_AT = [632, 1406];

// The pretend phone. options: draft (a text waiting in the chat), unreadable (the screen does
// not show the field's text back), keeps (the link's text is added to what was there),
// noChat (the number has no WhatsApp), fileLost (WhatsApp comes back without the file),
// otherChat (the share screen names somebody else).
function phone(options = {}) {
  const p = { screen: "home", title: "+212 612-340099", entry: options.draft || "", bubbles: [{ kind: "text", time: "17:20" }], commands: [], taps: [], pushed: {}, sharing: null, ...options };
  const focus = () => ({ chat: "com.whatsapp.w4b/com.whatsapp.Conversation", picker: "com.whatsapp.w4b/com.whatsapp.contact.ui.picker.ContactPicker", preview: "com.whatsapp.w4b/com.whatsapp.mediacomposer.MediaComposerActivity", home: "com.oppo.launcher/com.oppo.launcher.Launcher" }[p.screen]);
  const bubble = (item, index) => {
    const top = 200 + index * 150;
    const inside = item.kind === "text" ? node({ text: "Bonjour", id: `${W}message_text`, b: `[300,${top}][690,${top + 60}]` })
      : node({ id: `${W}thumb`, b: `[300,${top}][690,${top + 100}]` }) + node({ text: "0:03", id: `${W}duration`, b: `[310,${top + 70}][380,${top + 100}]` });
    return inside + node({ text: item.time, id: `${W}date`, b: `[560,${top + 110}][640,${top + 135}]` }) + node({ desc: item.tick || "Sent", id: `${W}status`, b: `[650,${top + 110}][680,${top + 135}]` });
  };
  const screens = {
    home: () => node({ text: "Phone", pkg: "com.oppo.launcher", id: "com.oppo.launcher:id/icon" }),
    chat: () => node({ text: p.title, id: `${W}conversation_contact_name`, b: "[200,82][448,128]" }) + p.bubbles.slice(-5).map(bubble).join("")
      + node({ text: p.entry ? (p.unreadable ? "" : p.entry) : "Message", id: `${W}entry`, b: "[16,1271][688,1376]" })
      + (p.entry ? node({ desc: "Send", id: `${W}send`, b: "[584,1376][680,1436]" }) : node({ desc: "Voice message, Button. Double tap and hold to record.", id: `${W}voice_note_btn`, b: "[584,1376][680,1436]" })),
    picker: () => node({ text: "1 selected", b: "[104,94][305,153]" }) + node({ text: p.otherChat || p.title, id: `${W}recipients`, b: "[32,1421][303,1436]" }) + node({ desc: "Send", id: `${W}send`, b: "[584,1376][680,1436]" }),
    preview: () => node({ desc: "Add a caption", text: "Add a caption…", id: `${W}caption`, b: "[48,1266][576,1358]" }) + node({ desc: "1 selected recipient", id: `${W}recipients_scroller`, b: "[16,1392][295,1436]" })
      + node({ text: p.title, b: "[16,1392][295,1436]" }) + node({ desc: "Send", id: `${W}send`, b: "[584,1376][680,1436]" }),
  };
  const answer = (args) => {
    const line = args.join(" ");
    p.commands.push(line);
    if (args[0] === "devices") return { out: "List of devices attached\nPRETEND1\tdevice\n" };
    if (args[0] === "push") { p.pushed[args[2]] = fs.statSync(args[1]); return { out: "1 file pushed" }; }
    if (args[0] === "exec-out") return { out: `<?xml version="1.0"?><hierarchy>${screens[p.screen]()}</hierarchy>` };
    if (/dumpsys power/.test(line)) return { out: `mWakefulness=Awake\nmCurrentFocus=Window{1 u0 ${focus()}}` };
    if (/dumpsys window/.test(line)) return { out: `mCurrentFocus=Window{1 u0 ${focus()}}\n` };
    if (/stat -c '%s %Y'/.test(line)) { const remote = line.match(/'(\/sdcard[^']+)'/)[1]; const there = p.pushed[remote]; return { out: there ? `${there.size} ${Math.floor(there.mtimeMs / 1000)}\n` : "" }; }
    if (/stat -c '%s'/.test(line)) { const remote = line.match(/'(\/sdcard[^']+)'/)[1]; return { out: p.pushed[remote] ? `${p.pushed[remote].size}\n` : "" }; }
    if (/am start -a android\.intent\.action\.VIEW/.test(line)) {
      if (p.noChat) { p.screen = "home"; return { out: "Starting: Intent" }; }
      p.screen = "chat";
      const written = (line.match(/[?&]text=([^'&]*)/) || [])[1];
      if (written !== undefined) p.entry = (p.keeps ? p.entry : "") + decodeURIComponent(written);
      return { out: "Starting: Intent" };
    }
    if (/am start -a android\.intent\.action\.SEND/.test(line)) { p.sharing = line; p.screen = "picker"; return { out: "Starting: Intent" }; }
    if (/input tap/.test(line)) {
      const at = [Number(args[3]), Number(args[4])];
      p.taps.push(`${p.screen}:${at.join(",")}`);
      const onSend = at[0] === SEND_AT[0] && at[1] === SEND_AT[1];
      if (p.screen === "chat" && onSend && p.entry) { p.bubbles.push({ kind: "text", time: "17:35" }); p.sent = (p.sent || []).concat(p.entry); p.entry = ""; }
      else if (p.screen === "picker" && onSend) p.screen = "preview";
      else if (p.screen === "preview" && onSend) { p.screen = "chat"; if (!p.fileLost) { p.bubbles.push({ kind: "media", time: "17:35" }); p.files = (p.files || 0) + 1; } }
      return { out: "" };
    }
    if (/KEYCODE_BACK/.test(line)) { p.screen = p.screen === "preview" ? "picker" : "chat"; return { out: "" }; }
    return { out: "" };
  };
  p.plug = (t) => { Adb.pretendPhone(answer); t.after(() => Adb.pretendPhone(null)); return p; };
  p.opened = () => p.commands.filter((line) => /action\.VIEW/.test(line)).map((line) => (/[?&]text=/.test(line) ? "chat with the text" : "chat alone"));
  return p;
}
const HOME = "C:/nowhere";
const NUMBER = "0612340099";

test("Phone message: a plain text is recognised on the phone's screen, then « Send » is touched once and seen gone", async (t) => {
  const p = phone().plug(t);
  const text = "Bonjour Hiba, votre RDV : demain 15h00.\nAdresse : 12 rue de Fès\nItinéraire : https://maps.app.goo.gl/abc?x=1";
  const result = await Adb.sendMessage(HOME, NUMBER, { text });
  assert.deepEqual(result, { ok: true, sent: true, text: true, textSeen: true, files: 0, filesSeen: false });
  assert.deepEqual([p.sent, p.taps, p.opened()], [[text], ["chat:632,1406"], ["chat with the text"]]);
  assert.match(p.commands.find((line) => /action\.VIEW/.test(line)), /-d 'https:\/\/wa\.me\/212612340099\?text=Bonjour%20Hiba/, "the international number, the text in WhatsApp's own link");
});

test("Phone message: a text the screen does not show back (emoji, Arabic) leaves only in a chat seen empty just before", async (t) => {
  for (const text of ["Salam 👋 votre RDV est noté ✅", "مرحبا، موعدكم غدا", "👍", "Voir `ici`"]) {
    assert.equal(Adb.plainText(text), false, text);
    const p = phone({ unreadable: true }).plug(t);
    const result = await Adb.sendMessage(HOME, NUMBER, { text });
    assert.deepEqual([result.sent, result.text, result.textSeen, result.message || ""], [true, true, true, ""], text);
    assert.deepEqual([p.sent, p.opened(), p.taps.length], [[text], ["chat alone", "chat with the text"], 1], "the chat alone first (empty: the microphone), then the text");
  }
  // The same texts on a phone that does show them back: recognised, sent the same way.
  const shown = phone().plug(t);
  assert.equal((await Adb.sendMessage(HOME, NUMBER, { text: "Salam 👋" })).sent, true);
  assert.deepEqual(shown.sent, ["Salam 👋"]);
});

test("Phone message: a draft the agent left in the chat is never sent, and a text that is not the message is never sent", async (t) => {
  // An emoji text, and something already written in the chat: stop before the link writes anything.
  const draft = phone({ draft: "je vous rappelle", unreadable: true }).plug(t);
  const stopped = await Adb.sendMessage(HOME, NUMBER, { text: "Salam 👋" });
  assert.deepEqual([stopped.sent, stopped.stage, draft.taps, draft.opened()], [false, "draft", [], ["chat alone"]]);
  assert.match(stopped.message, /déjà écrit dans cette discussion/);
  // A plain text, but the phone kept the draft in front of it: what waits is not the message.
  const mixed = phone({ draft: "je vous rappelle ", keeps: true }).plug(t);
  const refused = await Adb.sendMessage(HOME, NUMBER, { text: "Bonjour Hiba" });
  assert.deepEqual([refused.sent, refused.stage, mixed.taps, mixed.sent || []], [false, "text", [], []]);
  // A plain text on a screen that shows nothing back: not recognised, and the chat was not seen empty: refused.
  const blind = phone({ unreadable: true }).plug(t);
  const unsure = await Adb.sendMessage(HOME, NUMBER, { text: "Bonjour Hiba" });
  assert.deepEqual([unsure.sent, unsure.stage, blind.taps], [false, "text", []]);
  // A text without a letter or a digit cannot be recognised: the careful way too.
  const dots = phone({ draft: "…" }).plug(t);
  assert.deepEqual([(await Adb.sendMessage(HOME, NUMBER, { text: "?" })).stage, dots.taps], ["draft", []]);
  // The number has no WhatsApp: no conversation, nothing touched.
  const nobody = phone({ noChat: true }).plug(t);
  const none = await Adb.sendMessage(HOME, NUMBER, { text: "Bonjour" });
  assert.deepEqual([none.sent, nobody.taps], [false, []]);
  assert.match(none.message, /n'a pas (ouvert la discussion|pu être placé)/);
});

test("Phone message: a file is « sent » only when the conversation shows one more message; back without it is said", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-phone-msg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const video = path.join(dir, "Localisation CMCG.mp4");
  fs.writeFileSync(video, Buffer.alloc(2048, 1));
  // Text, then the file: copied to the phone's own folder, shared to this chat alone, seen in the conversation.
  const p = phone().plug(t);
  const result = await Adb.sendMessage(HOME, NUMBER, { text: "Voici la vidéo", files: [video] });
  assert.deepEqual(result, { ok: true, sent: true, text: true, textSeen: true, files: 1, filesSeen: true });
  assert.deepEqual([p.files, p.taps], [1, ["chat:632,1406", "picker:632,1406", "preview:632,1406"]]);
  assert.match(p.sharing, /-t video\/mp4 .*'file:\/\/\/sdcard\/CMCG-Agent\/[0-9a-f]{8}\/Localisation-CMCG\.mp4' --es jid 212612340099@s\.whatsapp\.net -p com\.whatsapp\.w4b/);
  assert.equal(Object.keys(p.pushed).length, 1, "copied once");
  // WhatsApp came back to the conversation without the file (seen once on a real phone): never « sent ».
  const lost = phone({ fileLost: true }).plug(t);
  const half = await Adb.sendMessage(HOME, NUMBER, { text: "Voici la vidéo", files: [video] });
  assert.deepEqual([half.sent, half.text, half.files, half.filesSeen, half.stage], [true, true, 0, false, "files"], "the text left; the file is not counted");
  assert.match(half.message, /Le texte est parti, mais pas « Localisation CMCG\.mp4 » : WhatsApp est revenu à la discussion sans que le fichier y apparaisse/);
  // A file alone, and two in a row.
  const alone = phone().plug(t);
  const photo = path.join(dir, "plan.jpg");
  fs.writeFileSync(photo, Buffer.alloc(512, 2));
  const two = await Adb.sendMessage(HOME, NUMBER, { text: "", files: [video, photo] });
  assert.deepEqual([two.sent, two.text, two.files, two.filesSeen, alone.files, alone.opened()], [true, false, 2, true, 2, ["chat alone"]]);
  const fileLost = phone({ fileLost: true }).plug(t);
  const nothing = await Adb.sendMessage(HOME, NUMBER, { text: "", files: [video] });
  assert.deepEqual([nothing.sent, nothing.files], [false, 0]);
  assert.match(nothing.message, /^Pas envoyé : « Localisation CMCG\.mp4 »/);
  // The share screen names somebody else: « back », nothing leaves.
  const other = phone({ otherChat: "Hiba Test" }).plug(t);
  const wrong = await Adb.sendMessage(HOME, NUMBER, { text: "", files: [video] });
  assert.deepEqual([wrong.sent, wrong.files, other.files || 0, other.taps], [false, 0, 0, []]);
  assert.match(wrong.message, /n'a pas proposé cette discussion seule/);
  assert.equal(other.commands.filter((line) => /KEYCODE_BACK/.test(line)).length, 2);
  // A file gone from this PC, a kind of file the phone cannot take, nothing at all.
  assert.match((await Adb.sendMessage(HOME, NUMBER, { text: "", files: [path.join(dir, "absent.mp4")] })).message, /introuvable sur ce PC/);
  assert.match((await Adb.sendMessage(HOME, NUMBER, { text: "x", files: [path.join(dir, "liste.exe")] })).message, /ne peut pas partir par le téléphone/);
  assert.equal((await Adb.sendMessage(HOME, NUMBER, { text: "  ", files: [] })).message, "Rien à envoyer.");
});

test("Phone message: the end of a conversation changes with a new message, not with a tick", () => {
  const head = node({ text: "+212 612-340099", id: `${W}conversation_contact_name`, b: "[200,82][448,128]" });
  const entry = node({ text: "Message", id: `${W}entry`, b: "[16,1271][688,1376]" });
  const textBubble = (tick) => node({ text: "Bonjour", id: `${W}message_text`, b: "[300,200][690,260]" }) + node({ text: "17:35", id: `${W}date`, b: "[560,310][640,335]" }) + node({ desc: tick, id: `${W}status`, b: "[650,310][680,335]" });
  const media = node({ id: `${W}thumb`, b: "[300,350][690,450]" }) + node({ text: "17:35", id: `${W}date`, b: "[560,460][640,485]" }) + node({ desc: "Pending", id: `${W}status`, b: "[650,460][680,485]" });
  const before = Adb.chatTail(head + textBubble("Pending") + entry);
  assert.equal(before, "message_text|date=17:35|status");
  assert.equal(Adb.chatTail(head + textBubble("Read") + entry), before, "a tick that turns blue is not a new message");
  const after = Adb.chatTail(head + textBubble("Read") + media + entry);
  assert.equal(after, "message_text|date=17:35|status|thumb|date=17:35|status");
  assert.deepEqual([Adb.newEnd(before, after), Adb.newEnd(before, before), Adb.newEnd(before, Adb.chatTail(head + textBubble("Read") + entry))], [true, false, false]);
  // The keyboard was up before (one message shown) and is down after (three shown), with the same last one: nothing new.
  assert.equal(Adb.newEnd(before, `${before}|${before}|${before}`), false);
  assert.equal(Adb.newEnd(`${before}|${before}`, after), true, "more was shown before, and the end is another message now");
  // An empty conversation that gets its first message; a screen that could not be read says nothing.
  assert.deepEqual([Adb.newEnd("", after), Adb.newEnd("", ""), Adb.newEnd(null, after), Adb.newEnd(before, null)], [true, false, false, false]);
  // Photos in a row all look the same: the app cannot say, so it does not say « sent ».
  const photo = "thumb|date=17:35|status";
  assert.equal(Adb.newEnd(`${photo}|${photo}`, `${photo}|${photo}|${photo}`), false);
  assert.equal(Adb.chatTail(head + entry), "", "an empty conversation");
  assert.equal(Adb.chatTail(node({ text: "1 selected" })), null, "not a conversation");
  // What is under the field (its own buttons) is not part of the conversation.
  assert.equal(Adb.chatTail(head + textBubble("Sent") + entry + node({ desc: "Send", id: `${W}send`, b: "[584,1376][680,1436]" })), before);
});
