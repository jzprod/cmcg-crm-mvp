// Screen colours: the original "Rose" theme and the "CMCG" theme (logo colours).
// Every colour token used by the Desk and the agent app exists, the CMCG theme only
// changes existing tokens, text stays readable in both, and the choice is kept.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8").replace(/\r\n/g, "\n");
const deskCss = read("public/desk.css");
const agentCss = read("agent-app/public/agent.css");

function block(css, selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} block missing`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
  const tokens = {};
  for (const match of body.matchAll(/(--dk-[\w-]+)\s*:\s*([^;]+);/g)) tokens[match[1]] = match[2].trim();
  return tokens;
}
const rose = block(deskCss, ":root");
const cmcg = { ...rose, ...block(deskCss, ':root[data-theme="cmcg"]') };

function luminance(hex) {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

test("Themes: every colour token used by the Desk and the agent app is defined; CMCG only changes existing ones", () => {
  const used = new Set([...`${deskCss}\n${agentCss}`.matchAll(/var\((--dk-[\w-]+)/g)].map((match) => match[1]));
  const missing = [...used].filter((name) => !(name in rose));
  assert.deepEqual(missing, [], "tokens used but not defined in :root");
  const extra = Object.keys(block(deskCss, ':root[data-theme="cmcg"]')).filter((name) => !(name in rose));
  assert.deepEqual(extra, [], "the CMCG theme defines tokens the default theme does not have");
  assert.equal(cmcg["--dk-pink"], "#0d7d3e", "main accent = CMCG green (logo), green before blue");
  assert.equal(cmcg["--dk-sky"], "#27387f", "links and focus = CMCG royal blue (logo)");
  assert.match(cmcg["--dk-bar"], /#0f8a44/, "progress bars use the logo's green");
  assert.equal(rose["--dk-pink"], "#db2777", "the original theme is unchanged");
  assert.match(agentCss, /:root\[data-theme="cmcg"\] \.ag-logo/, "the agent app shows the logo in the CMCG theme");
});

test("Themes: text stays readable (contrast 4.5:1 or more) in both themes", () => {
  const pairs = [
    ["--dk-ink", "--dk-bg"], ["--dk-ink", "--dk-card"], ["--dk-ink-2", "--dk-card"], ["--dk-mute", "--dk-card"], ["--dk-mute", "--dk-bg"],
    ["--dk-new", "--dk-new-bg"], ["--dk-pink-ink", "--dk-pink-soft"], ["--dk-pink-d", "--dk-pink-bg"], ["--dk-sky-ink", "--dk-sky-wash"],
    ["--dk-sky", "--dk-card"], ["--dk-sky-d", "--dk-sky-bg"], ["--dk-amber", "--dk-amber-bg"], ["--dk-blue", "--dk-blue-bg"], ["--dk-green", "--dk-green-bg"],
  ];
  for (const [name, theme] of [["Rose", rose], ["CMCG", cmcg]]) {
    for (const [fg, bg] of pairs) {
      const ratio = contrast(theme[fg], theme[bg]);
      assert.ok(ratio >= 4.5, `${name}: ${fg} ${theme[fg]} on ${bg} ${theme[bg]} = ${ratio.toFixed(2)}`);
    }
    for (const button of ["--dk-pink", "--dk-pink-d"]) {
      const ratio = contrast("#ffffff", theme[button]);
      assert.ok(ratio >= 4.5, `${name}: white text on ${button} ${theme[button]} = ${ratio.toFixed(2)}`);
    }
  }
});

test("Themes: CMCG colours by default; the choice is kept in this browser; anything unknown means CMCG", () => {
  const code = read("public/theme.js");
  function boot(stored) {
    const attrs = {};
    const store = { "cmcg-theme": stored };
    const listeners = {};
    const window = {
      addEventListener: (type, fn) => { listeners[type] = fn; },
      dispatchEvent: () => true,
    };
    const context = {
      window,
      document: { documentElement: { setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; }, getAttribute: (k) => attrs[k] ?? null } },
      localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
      Event: class { constructor(type) { this.type = type; } },
    };
    vm.runInNewContext(code, context);
    return { theme: window.CMCGTheme, attrs, store, listeners };
  }
  const fresh = boot(undefined);
  assert.equal(fresh.theme.get(), "cmcg", "default: the CMCG logo colours");
  assert.equal(fresh.attrs["data-theme"], "cmcg");
  assert.equal(fresh.theme.set("rose"), "rose");
  assert.equal(fresh.attrs["data-theme"], undefined);
  assert.equal(fresh.store["cmcg-theme"], "rose");
  assert.equal(boot("rose").theme.get(), "rose", "a saved Rose choice is kept");
  assert.equal(fresh.theme.set("violet"), "cmcg", "an unknown name means the CMCG theme");
  assert.equal(fresh.attrs["data-theme"], "cmcg");
  const again = boot("cmcg");
  assert.equal(again.theme.get(), "cmcg", "applied before the page is drawn");
  assert.equal(again.attrs["data-theme"], "cmcg");
  // Another window switched back: this one follows.
  again.store["cmcg-theme"] = "rose";
  again.listeners.storage({ key: "cmcg-theme" });
  assert.equal(again.theme.get(), "rose");
});
