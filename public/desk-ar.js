// The Arabic version. The screens are written in French (a few settings in English); this file
// shows them in Arabic: every text that appears is looked up in desk-ar-words.js and replaced
// on the screen only. Nothing that is typed, saved or sent to a prospect is touched: fields
// keep their value, and a text that is not one of the app's own is left as it is.
// In the page: DeskAr.start() translates now and whatever appears later. In Node (agent-app):
// DeskAr.view(view) translates what a Windows window shows.
(function (root, make) {
  if (typeof module === "object" && module.exports) module.exports = make(require("./desk-ar-words.js"));
  else root.DeskAr = make(root.DESK_AR_WORDS || {});
})(typeof self !== "undefined" ? self : this, (WORDS) => {
  const exact = new Map();
  const patterns = [];
  const clean = (text) => String(text).replace(/[\s\u00a0\u202f]+/g, " ").trim();
  const quote = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  Object.entries(WORDS).forEach(([from, to]) => {
    if (!/\{\d\}/.test(from)) { exact.set(clean(from), to); return; }
    const parts = clean(from).split(/\{\d+\}/);
    const letters = parts.join("").replace(/[^\p{L}]/gu, "").length;
    patterns.push({ re: new RegExp(`^${parts.map(quote).join("(.*?)")}$`, "su"), to, weight: letters, start: parts[0], own: from.includes(" · ") });
  });
  patterns.sort((a, b) => b.weight - a.weight); // the most precise sentence first
  const known = new Map();
  // Numbers written in groups (06 12 34 56 78) would be read backwards in an Arabic line.
  const keepNumbers = (text) => text.replace(/(?<![\d\u202a])\+?\d{1,4}(?:[ .]\d{2,4}){2,}(?!\d)/g, "\u202a$&\u202c");
  // A date as the screens write it ("ven. 18 déc. 15:00", "samedi 12 décembre"): only when it is the whole text.
  const DAYS = { lun: "الإثنين", mar: "الثلاثاء", mer: "الأربعاء", jeu: "الخميس", ven: "الجمعة", sam: "السبت", dim: "الأحد" };
  const MONTHS = [["janv", "يناير"], ["f[ée]vr", "فبراير"], ["mars", "مارس"], ["avr", "أبريل"], ["mai", "ماي"], ["juin", "يونيو"], ["juil", "يوليوز"], ["ao[ûu]t", "غشت"], ["sept", "شتنبر"], ["oct", "أكتوبر"], ["nov", "نونبر"], ["d[ée]c", "دجنبر"]];
  const DATE = new RegExp(`^(?:(lun|mar|mer|jeu|ven|sam|dim)\\p{L}*\\.? )?(\\d{1,2}|1er) (${MONTHS.map((item) => item[0]).join("|")})\\p{L}*\\.?( \\d{4})?(?:,? (?:à )?(\\d{1,2}[:h]\\d{2}))?$`, "iu");
  function dateOf(text) {
    const found = DATE.exec(text);
    if (!found) return null;
    const month = MONTHS.find((item) => new RegExp(`^${item[0]}`, "iu").test(found[3]))[1];
    return `${found[1] ? `${DAYS[found[1].toLowerCase()]} ` : ""}${found[2].replace("1er", "1")} ${month}${found[4] || ""}${found[5] ? ` ${found[5]}` : ""}`;
  }
  const french = (text) => (text.match(/\p{Script=Latin}+/gu) || []).length;
  // Several pieces put side by side: each one for itself.
  function apart(text, deep) {
    for (const cut of [" · ", "\n", ", "]) {
      if (!text.includes(cut)) continue;
      const pieces = text.split(cut);
      const said = pieces.map((piece) => say(piece, deep + 1));
      if (said.some((piece, index) => piece !== pieces[index])) return said.join(cut === ", " ? "، " : cut);
    }
    return null;
  }
  function look(text, deep) {
    if (exact.has(text)) return exact.get(text);
    const rank = /^(\d+)(?:e|re|ᵉ)$/.exec(text); // "1re", "2e"
    if (rank) return rank[1];
    const date = dateOf(text);
    if (date) return date;
    for (const item of patterns) {
      if (item.start && !text.startsWith(item.start)) continue;
      const found = item.re.exec(text);
      // Few words of its own: only around numbers or the app's own words, or it would catch what people write.
      if (found && item.weight < 6 && found.slice(1).some((part) => /\p{L}/u.test(part) && say(part, deep + 1) === part)) continue;
      if (!found) continue;
      const said = item.to.replace(/\{(\d+)\}/g, (all, n) => { const part = found[Number(n) + 1] ?? ""; return deep > 3 || !part.trim() ? part : say(part, deep + 1); });
      // It fits only because a hole takes several pieces (« {0} j » on « Intéressé · dernier échange il y a 12 j »):
      // the pieces for themselves, unless that leaves more French.
      const each = found.slice(1).some((part) => part.includes(" · ")) ? apart(text, deep) : null;
      return each !== null && french(each) + (item.own ? 1 : 0) <= french(said) ? each : said;
    }
    const pieces = apart(text, deep);
    if (pieces !== null) return pieces;
    // A mark in front or behind ("+ Ajouter", "Statut :", "« RDV »"): the words inside.
    const around = /^([^\p{L}\d]*)(.*?)([^\p{L}\d]*)$/su.exec(text);
    if (around && around[2] && around[2] !== text && deep < 5) { const inside = look(around[2], deep + 1); if (inside !== null) return around[1] + inside + around[3]; }
    return null;
  }
  function say(text, deep = 0) {
    const raw = String(text ?? "");
    if (!/\p{L}|\d/u.test(raw)) return raw;
    if (!deep && known.has(raw)) return known.get(raw);
    const lead = /^\s*/.exec(raw)[0];
    const tail = /\s*$/.exec(raw)[0];
    const found = look(clean(raw), deep) ?? (raw.includes("\n") ? look(raw.trim().replace(/[^\S\n]+/g, " "), deep) : null); // (line by line only when the whole is not known)
    const out = found === null ? raw : lead + found + tail;
    if (deep) return out;
    const shown = keepNumbers(out);
    if (known.size > 20000) known.clear();
    known.set(raw, shown);
    return shown;
  }

  // ---- A window of Windows (alert.ps1, callbar.ps1): its texts, not the prospect's name nor what they wrote.
  // Windows' own drawing ignores the marks used in the page: the groups of a number are held together
  // by hard spaces, and an invisible mark tells where the Arabic goes on after Latin letters.
  const forWindow = (text) => text.replace(/[\u202a\u202c]/g, "").replace(/\+?\d{1,4}(?:[ .]\d{2,4}){2,}(?!\d)/g, (all) => all.replace(/ /g, "\u00a0")).replace(/([A-Za-z)])( · )/g, "$1\u200f$2");
  const latin = (text) => (/^[^\p{L}]*\p{Script=Latin}/u.test(text) ? `\u200e${text}\u200e` : text);
  const KEEP = new Set(["theme", "name", "quote", "open", "sound", "winSound", "appTitle", "where", "enter"]);
  const NO_NAME = "Numéro masqué"; // the app's own word where a name is missing; a real one ("Rose") is never translated
  function view(item, top = true) {
    if (Array.isArray(item)) return item.map((entry) => view(entry, false));
    if (!item || typeof item !== "object") return item;
    const out = {};
    Object.entries(item).forEach(([key, value]) => {
      if (typeof value === "string") out[key] = key === "name" ? latin(forWindow(value === NO_NAME ? say(value) : value)) : KEEP.has(key) && !(key === "quote" && value.startsWith("Votre note")) ? (key === "quote" ? latin(value) : value) : forWindow(say(value));
      else out[key] = view(value, false);
    });
    if (top) out.rtl = true;
    return out;
  }

  // ---- The page
  const ATTRS = ["title", "placeholder", "aria-label", "alt"];
  const written = new WeakMap(); // what was put there: seen again, it is left alone
  function doText(node) {
    const parent = node.parentElement;
    if (!parent || /^(SCRIPT|STYLE|TEXTAREA)$/.test(parent.tagName) || parent.closest("[data-ar-keep]")) return;
    const value = node.data;
    if (written.get(node) === value) return;
    const next = say(value);
    if (next !== value) {
      // An option without a value sends its text: its value stays the French one.
      if (parent.tagName === "OPTION" && !parent.hasAttribute("value")) parent.setAttribute("value", parent.text);
      written.set(node, next);
      node.data = next;
    }
  }
  function doAttrs(element) {
    if (element.hasAttribute("data-ar-keep")) return;
    for (const name of ATTRS) {
      const value = element.getAttribute(name);
      if (!value) continue;
      const marks = written.get(element) || {};
      if (marks[name] === value) continue;
      const next = say(value);
      if (next !== value) { marks[name] = next; written.set(element, marks); element.setAttribute(name, next); }
    }
  }
  function walk(node) {
    if (node.nodeType === 3) { doText(node); return; }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
    if (node.nodeType === 1) doAttrs(node);
    const all = document.createTreeWalker(node, 5);
    for (let next = all.nextNode(); next; next = all.nextNode()) { if (next.nodeType === 3) doText(next); else doAttrs(next); }
  }
  function start() {
    document.documentElement.lang = "ar";
    document.documentElement.dir = "rtl";
    document.querySelectorAll("body [dir]").forEach((item) => { item.dir = "rtl"; item.lang = "ar"; });
    walk(document.body);
    new MutationObserver((changes) => changes.forEach((change) => {
      if (change.type === "characterData") doText(change.target);
      else if (change.type === "attributes") doAttrs(change.target);
      else change.addedNodes.forEach(walk);
    })).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    // Windows' own questions and reminders.
    const ask = window.confirm.bind(window);
    const type = window.prompt.bind(window);
    window.confirm = (text) => ask(say(text));
    window.prompt = (text, value) => type(say(text), value);
  }
  return { say, view, start };
});
