// Sales Desk WhatsApp messages: templates filled with the prospect's details,
// which message is suggested when, admin settings validation, and the tap log
// ("opened in WhatsApp", never "sent": the agent presses Send herself).
const test = require("node:test");
const assert = require("node:assert/strict");
const Desk = require("../desk");
const M = require("../public/desk-messages");

const HOUR = 3600 * 1000;
const wiam = { role: "sales", agentId: "ag_w", by: "Wiam" };
const admin = { role: "admin", agentId: "", by: "Admin" };
function makeState() {
  return Desk.normalizeDesk({
    agents: [{ id: "ag_w", name: "Wiam", active: true }],
    programs: [{ id: "prg_c", name: "Comptabilité pratique" }],
    crmLeads: [], students: [], payments: [], outcomes: [], campaigns: [], adSets: [], creatives: [], dailyLogs: [],
    settings: { desk: { enabled: true } },
  });
}
const view = (state, lead) => Desk.leadDetail(state, lead, wiam).lead;

test("Messages: variables filled, a line with a missing date or link is left out", () => {
  const vars = M.varsFor({ name: "Sara El Amrani", formation: "Comptabilité pratique", nextRdv: { local: "2026-12-12T15:00" } },
    { agent: "Wiam", center: { name: "CMCG", address: "Bd Mohammed V, Tanger", mapsUrl: "https://maps.app.goo.gl/abc" }, today: "2026-12-11" });
  assert.equal(vars.prenom, "Sara", "first name only");
  assert.equal(vars.rdv, "demain, samedi 12 décembre à 15h00", "relative day + exact date + time");
  assert.equal(vars.date, "samedi 12 décembre");
  assert.equal(vars.heure, "15h00");
  assert.equal(vars.nom, "Sara El Amrani", "{nom}: the full name");
  const confirmation = M.DEFAULT_MESSAGES.find((item) => item.id === "confirmation_rdv");
  const text = M.render(confirmation.text, vars);
  assert.match(text, /^Bonjour Sara, votre rendez-vous au CMCG est bien noté : demain, samedi 12 décembre à 15h00\./);
  const reminder = M.render(M.DEFAULT_MESSAGES.find((item) => item.id === "rappel_rdv").text, vars);
  assert.match(reminder, /Merci d'arriver 10 minutes avant 15h00\./, "the reminder names the exact time");
  assert.match(text, /Adresse : Bd Mohammed V, Tanger/);
  assert.match(text, /Itinéraire : https:\/\/maps\.app\.goo\.gl\/abc/);
  assert.doesNotMatch(text, /Vidéo/, "no video link set: that line is dropped, not sent half empty");
  assert.doesNotMatch(text, /\{/, "no placeholder left");
  // A missing first name or agent never leaves a stray space or comma.
  assert.equal(M.render("Bonjour {prenom}, c'est {agent}.", { prenom: "", agent: "Wiam" }), "Bonjour, c'est Wiam.");
  assert.equal(M.render("Prix {inconnu}", {}), "Prix {inconnu}", "unknown words in braces are left as typed");
  assert.equal(M.rdvLabel("2026-12-11T10:30", "2026-12-11"), "aujourd'hui, vendredi 11 décembre à 10h30");
  assert.equal(M.rdvLabel("2026-12-18T09:00", "2026-12-11"), "vendredi 18 décembre à 09h00");
  assert.deepEqual(M.rdvParts("", "2026-12-11"), { rdv: "", date: "", heure: "" });
  // No RDV: a reminder line with {heure} is dropped, not sent as "avant ."
  assert.equal(M.render("Bonjour {prenom}.\nArrivez avant {heure}.", { prenom: "Sara", heure: "" }), "Bonjour Sara.");
  assert.equal(M.rdvLabel("", "2026-12-11"), "");
});

test("Messages: the suggestion follows the prospect and is not repeated once opened", () => {
  const now = Date.parse("2026-12-11T10:00:00Z");
  const at = (hoursAgo) => new Date(now - hoursAgo * HOUR).toISOString();
  const s = (lead) => M.situation(lead, { today: "2026-12-11", nowMs: now });
  assert.equal(s({ status: "new" }), "new");
  assert.equal(s({ status: "new", lastMessage: { id: "bienvenue", when: "new", at: at(1) } }), "");
  assert.equal(s({ status: "no_answer", lastCallAt: at(1) }), "no_answer");
  assert.equal(s({ status: "no_answer", lastCallAt: at(2), lastMessage: { when: "no_answer", at: at(1) } }), "", "already sent after this call");
  assert.equal(s({ status: "no_answer", lastCallAt: at(1), lastMessage: { when: "no_answer", at: at(20) } }), "no_answer", "a new missed call: suggest again");
  assert.equal(s({ status: "no_answer", lastCallAt: at(1), outcome: { code: "wa_intro", at: at(1) } }), "", "an intro was sent: no 'missed call' message on top of it");
  const rdv = { local: "2026-12-12T15:00", createdAt: at(3) };
  assert.equal(s({ status: "booked", nextRdv: rdv }), "rdv", "booked: send the confirmation");
  assert.equal(s({ status: "booked", nextRdv: rdv, lastMessage: { when: "rdv", at: at(2) } }), "", "confirmation just sent: no reminder right away");
  assert.equal(s({ status: "booked", nextRdv: rdv, lastMessage: { when: "rdv", at: at(17) } }), "rdv", "confirmation sent before this RDV was booked");
  assert.equal(s({ status: "booked", nextRdv: { ...rdv, createdAt: at(40) }, lastMessage: { when: "rdv", at: at(30) } }), "rdv_soon", "next day: reminder");
  assert.equal(s({ status: "booked", nextRdv: { local: "2026-12-20T15:00", createdAt: at(40) }, lastMessage: { when: "rdv", at: at(30) } }), "", "RDV far away: nothing");
  assert.equal(s({ status: "contacted", flags: ["rdv_manques"] }), "no_show");
  assert.equal(s({ status: "contacted" }), "follow_up");
  assert.equal(s({ status: "contacted", lastMessage: { when: "", at: at(5) } }), "", "any message in the last 48 h");
  assert.equal(s({ status: "registered" }), "");
  assert.equal(s({ status: "new", doNotContact: true }), "", "never for a prospect who asked not to be contacted");
  assert.equal(M.suggest({ status: "new" }, M.DEFAULT_MESSAGES, { today: "2026-12-11", nowMs: now }).id, "bienvenue");
  assert.equal(M.suggest({ status: "new" }, [], { today: "2026-12-11", nowMs: now }), null, "no template for it: no button");
});

test("Messages settings: links must be web links, templates cleaned and capped", () => {
  assert.deepEqual(M.normalizeCenter({ name: " ", address: "Rue 1\nTanger", mapsUrl: "javascript:alert(1)", videoUrl: "https://youtu.be/x" }),
    { name: "CMCG", address: "Rue 1 Tanger", mapsUrl: "", videoUrl: "https://youtu.be/x" });
  assert.equal(M.normalizeCenter({ mapsUrl: "data:text/html,hi" }).mapsUrl, "");
  assert.equal(M.normalizeMessages(undefined).length, M.DEFAULT_MESSAGES.length, "first run: the default messages");
  assert.deepEqual(M.normalizeMessages([]), [], "all removed stays removed");
  const list = M.normalizeMessages([
    { label: "Prix spécial", text: "Bonjour", when: "hack" },
    { label: "Prix spécial", text: "Bonjour 2", when: "new" },
    { label: "", text: "sans nom" },
    { id: "../x", label: "Ok", text: "  texte  \r\nligne 2" },
    ...Array.from({ length: 20 }, (_, index) => ({ label: `M${index}`, text: "x" })),
  ]);
  assert.equal(list[0].id, "prix_special");
  assert.equal(list[0].when, "", "unknown situation: menu only");
  assert.notEqual(list[1].id, list[0].id, "ids stay unique");
  assert.equal(list[2].id, "ok", "unsafe id replaced");
  assert.equal(list[2].text, "texte  \nligne 2");
  assert.equal(list.length, 15, "15 messages at most");
  // Through the Desk settings route logic.
  const state = makeState();
  Desk.updateConfig(state, { center: { address: "Tanger", mapsUrl: "javascript:x" }, messages: [{ label: "Un", text: "Bonjour {prenom}", when: "new" }] }, admin);
  assert.equal(Desk.configOf(state).center.mapsUrl, "");
  assert.equal(Desk.configOf(state).messages.length, 1);
  assert.throws(() => Desk.updateConfig(state, { messages: [] }, wiam), /administrateur/, "agents cannot change the templates");
});

test("Messages: opening one is logged as opened (not sent) and moves the suggestion on", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345678", name: "Sara", formation: "Comptabilité pratique" }, wiam);
  assert.equal(M.situation(view(state, lead), { today: Desk.casaDay(Date.now()) }), "new");
  Desk.logTap(state, lead, "whatsapp", wiam, { template: "bienvenue" });
  const tap = lead.history.at(-1);
  assert.equal(tap.type, "tap");
  assert.equal(tap.template, "bienvenue");
  assert.equal(tap.label, "Premier message");
  assert.equal(lead.lastMessage.when, "new");
  assert.equal(lead.status, "new", "opening a message changes no status and proves no conversation");
  assert.equal(M.situation(view(state, lead), { today: Desk.casaDay(Date.now()) }), "", "not suggested twice");
  // An unknown template is logged as a plain WhatsApp open.
  Desk.logTap(state, lead, "whatsapp", wiam, { template: "nope" });
  assert.equal(lead.history.at(-1).template, undefined);
  // A local file: label kept (cleaned), no message state.
  Desk.logTap(state, lead, "whatsapp", wiam, { template: "file", label: "Vidéo d'accès <b>" });
  assert.equal(lead.history.at(-1).template, "file");
  assert.equal(lead.lastMessage.when, "new");
  // A booked RDV appears on the view and asks for the confirmation.
  const local = `${Desk.addDays(Desk.casaDay(Date.now()), 2)}T15:00`;
  Desk.applyAction(state, lead, { action: "rdv", at: local }, wiam);
  const booked = view(state, lead);
  assert.equal(booked.nextRdv.local, local);
  assert.equal(M.situation(booked, { today: Desk.casaDay(Date.now()) }), "rdv");
  Desk.logTap(state, lead, "whatsapp", wiam, { template: "confirmation_rdv" });
  assert.equal(M.situation(view(state, lead), { today: Desk.casaDay(Date.now()) }), "", "confirmation opened");
});

test("Messages: attached files are matched by name start in the centre's media folder", () => {
  assert.deepEqual(M.normalizeFiles("a/b, ,Plan.jpg, plan.JPG"), ["ab", "Plan.jpg"], "path characters removed, duplicates folded");
  assert.deepEqual(M.normalizeFiles(["x", "y", "z", "w", "v", "u"]).length, M.MAX_FILES, "5 patterns at most");
  const folder = ["brochure.pdf", "localisation-2-video.mp4", "Localisation-1-plan.jpg", "Liste des prix.pdf", "ancienne localisation.jpg"]
    .map((name) => ({ id: name, name, label: name.replace(/\.[^.]+$/, "") }));
  assert.deepEqual(M.matchFiles(["localisation", "brochure.pdf"], folder).map((file) => file.name),
    ["Localisation-1-plan.jpg", "localisation-2-video.mp4", "brochure.pdf"], "pattern order, then name order; a name only containing the word is not taken");
  assert.deepEqual(M.matchFiles(["prix"], folder), [], "the start of the name, not any word in it");
  assert.deepEqual(M.matchFiles(["liste des prix"], folder).map((file) => file.name), ["Liste des prix.pdf"], "case and accents ignored");
  assert.deepEqual(M.matchFiles([], folder), []);
  // Saved with the template; the default reminder and confirmation bring the location files.
  const [saved] = M.normalizeMessages([{ label: "Rappel", text: "Bonjour {prenom}", files: "localisation, brochure" }]);
  assert.deepEqual(saved.files, ["localisation", "brochure"]);
  assert.equal(M.normalizeMessages([{ label: "Sans", text: "x", files: "" }])[0].files, undefined, "no empty list stored");
  assert.deepEqual(M.DEFAULT_MESSAGES.find((item) => item.id === "rappel_rdv").files, ["localisation"]);
});

test("Messages: the RDV confirmation sent by the laptop app is logged as sent by the app", async () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345680", name: "Hiba", formation: "Comptabilité pratique" }, wiam);
  Desk.applyAction(state, lead, { action: "rdv", at: `${Desk.addDays(Desk.casaDay(Date.now()), 2)}T15:00` }, wiam);
  const status = lead.status;
  assert.equal(M.situation(view(state, lead), { today: Desk.casaDay(Date.now()) }), "rdv");
  await new Promise((resolve) => setTimeout(resolve, 5)); // the app sends after the RDV is saved, never in the same millisecond
  Desk.logTap(state, lead, "whatsapp", wiam, { template: "confirmation_rdv", auto: { text: true, files: 9, filesSeen: true, body: "Bonjour Hiba" } });
  const tap = lead.history.at(-1);
  assert.deepEqual(tap.auto, { text: true, files: 6, filesSeen: true }, "counts only (6 at most: 5 files of the folder and the location video), never the text");
  assert.equal(tap.template, "confirmation_rdv");
  assert.equal(M.situation(view(state, lead), { today: Desk.casaDay(Date.now()) }), "", "the confirmation is not suggested again");
  assert.equal(lead.status, status, "sending a message changes no status and proves no conversation");
  // Only a real message template can be "sent by the app": not a plain open, a file, an unknown template or a call.
  Desk.logTap(state, lead, "whatsapp", wiam, { auto: { text: true, files: 1, filesSeen: true } });
  assert.equal(lead.history.at(-1).auto, undefined);
  Desk.logTap(state, lead, "whatsapp", wiam, { template: "file", label: "Plan", auto: { text: false, files: 1, filesSeen: true } });
  assert.equal(lead.history.at(-1).auto, undefined);
  Desk.logTap(state, lead, "whatsapp", wiam, { template: "nope", auto: { text: true, files: 0, filesSeen: false } });
  assert.equal(lead.history.at(-1).auto, undefined);
  Desk.logTap(state, lead, "wacall", wiam, { template: "confirmation_rdv", auto: { text: true, files: 0, filesSeen: false } });
  assert.equal(lead.history.at(-1).auto, undefined);
  // Not seen on screen: kept as "to check", never upgraded.
  Desk.logTap(state, lead, "whatsapp", wiam, { template: "confirmation_rdv", auto: { text: true, files: 2, filesSeen: "yes" } });
  assert.deepEqual(lead.history.at(-1).auto, { text: true, files: 2, filesSeen: false });
});

test("Messages: a WhatsApp call is logged as a call opened through WhatsApp", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345679", name: "Nora" }, wiam);
  Desk.logTap(state, lead, "wacall", wiam);
  const tap = lead.history.at(-1);
  assert.equal(tap.type, "tap");
  assert.equal(tap.channel, "call");
  assert.equal(tap.via, "whatsapp");
  assert.ok(lead.lastTapAt, "counts as a call attempt for the outcome popover");
  assert.equal(lead.status, "new", "a click is not a call: no outcome invented");
  Desk.logTap(state, lead, "call", wiam);
  assert.equal(lead.history.at(-1).via, undefined, "a SIM call has no via");
});

test("Messages: a call from the agent's own phone (QR code) is logged as a call opened, nothing more", () => {
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345680", name: "Hiba" }, wiam);
  Desk.logTap(state, lead, "qrcall", wiam);
  const tap = lead.history.at(-1);
  assert.equal(tap.type, "tap");
  assert.equal(tap.channel, "call");
  assert.equal(tap.via, "qr");
  assert.equal(lead.status, "new", "showing the number is not a call");
  assert.equal(Number(lead.callAttempts || 0), 0);
});

test("Messages: {position} is a thing to send, never a word; the phone's sends are named in the history", () => {
  assert.equal(M.hasPosition("Voici où nous sommes :\n{position}"), true);
  assert.equal(M.hasPosition("Voici notre adresse : {adresse}"), false);
  assert.equal(M.render("Bonjour {prenom}, nous sommes ici :\n{position}\nÀ bientôt {position}", { prenom: "Hiba" }), "Bonjour Hiba, nous sommes ici :\nÀ bientôt");
  assert.equal(M.render("{position}", {}), "", "a message may be the position alone");
  // {video_localisation}: the video file linked on the laptop, a thing to send too. {video} stays the link, written in the text.
  assert.equal(M.hasVideo("Voici la vidéo :\n{video_localisation}"), true);
  assert.equal(M.hasVideo("Vidéo : {video}"), false);
  assert.equal(M.render("Bonjour {prenom}\n{video_localisation}\n{position}\nLien : {video}", { prenom: "Hiba", video: "https://v.example/x" }), "Bonjour Hiba\nLien : https://v.example/x");
  assert.equal(M.render("{video_localisation}", {}), "", "a message may be the video alone");
  assert.equal(M.render("Bonjour {prenom}, votre RDV : {rdv}", { prenom: "" }), "", "no RDV: the line is left out; no name: no hole");
  assert.equal(M.render("Bonjour {prenom}, à bientôt", { prenom: "" }), "Bonjour, à bientôt");
  const state = makeState();
  const { lead } = Desk.createProspect(state, { phone: "0612345681", name: "Hiba" }, wiam);
  Desk.logTap(state, lead, "whatsapp", wiam, { template: "position" });
  assert.deepEqual([lead.history.at(-1).template, lead.history.at(-1).label, lead.history.at(-1).via], ["position", "Localisation actuelle", "phone"]);
  Desk.logTap(state, lead, "whatsapp", wiam, { template: "vocal" });
  assert.deepEqual([lead.history.at(-1).template, lead.history.at(-1).label], ["vocal", "Message vocal"]);
  assert.equal(lead.status, "new", "a send is not an answer");
});
