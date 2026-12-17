// Updates of CMCG Agent, from the GitHub releases of the project (not from the CRM
// server): « Check for updates » reads a small signed note saying which version is
// the latest; a newer one is downloaded, checked, then installed by its own
// install.ps1 (the agent's data folder is never touched).
// Trust: the note is signed (Ed25519) with a key that stays on the admin's PC; the
// public half is update-key.pub.pem. The zip must match the size and SHA-256 signed
// in the note, so a file changed on the way, or published by someone else, is refused.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const REPO = "jzprod/cmcg-crm-mvp";
const NOTE = "cmcg-agent-latest.json";
const ZIP = "cmcg-agent.zip";
const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const MAX_ZIP = 60 * 1024 * 1024;
// CMCG_AGENT_UPDATE_BASE: tests only (a local folder served over HTTP). The signature
// is checked all the same, so another address cannot make the app install anything.
const base = () => (process.env.CMCG_AGENT_UPDATE_BASE || `https://github.com/${REPO}/releases`).replace(/\/+$/, "");
const current = () => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).version;
const publicKey = () => crypto.createPublicKey(fs.readFileSync(path.join(__dirname, "..", "update-key.pub.pem")));

function compare(a, b) {
  const x = String(a).split(".").map(Number);
  const y = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  return 0;
}
// The exact text that is signed: every field the installer relies on.
const signedText = (note) => ["cmcg-agent", note.version, note.sha256, note.size].join("|");
function sign(note, privateKeyPem) {
  return crypto.sign(null, Buffer.from(signedText(note)), crypto.createPrivateKey(privateKeyPem)).toString("base64");
}
function verified(note) {
  if (!note || typeof note !== "object" || !VERSION_RE.test(String(note.version || "")) || !/^[0-9a-f]{64}$/.test(String(note.sha256 || ""))
    || !Number.isInteger(note.size) || note.size <= 0 || note.size > MAX_ZIP || typeof note.sig !== "string") return false;
  try { return crypto.verify(null, Buffer.from(signedText(note)), publicKey(), Buffer.from(note.sig, "base64")); } catch { return false; }
}
// A slow first connection, or one dropped on the way, is not « no Internet »: three
// tries, each with its own time limit, and what was read is part of the try.
// { status, ok, body } — or throws the last failure, whose reason goes to the log.
const TRIES = 3;
async function get(url, ms, binary = false) {
  let last;
  for (let attempt = 1; attempt <= TRIES; attempt += 1) {
    try {
      const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(ms), headers: { "User-Agent": "cmcg-agent-updater" } });
      if (response.status >= 500 && attempt < TRIES) throw new Error(`answered ${response.status}`); // the site stumbles: once more
      const body = response.ok ? (binary ? Buffer.from(await response.arrayBuffer()) : await response.text()) : null;
      return { status: response.status, ok: response.ok, body };
    } catch (error) {
      last = error;
      if (attempt < TRIES) await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
  throw last;
}
// Why it failed, in a word for the log and the screen (ENOTFOUND, ETIMEDOUT, TimeoutError…).
const why = (error) => String((error && error.cause && (error.cause.code || error.cause.name)) || (error && (error.code || error.name)) || "unknown").replace(/[^\w .-]/g, "").slice(0, 40);
// { current, latest, newer, notes, publishedAt, size } — or { current, error }.
async function check() {
  const now = current();
  let response;
  try { response = await get(`${base()}/latest/download/${NOTE}`, 20000); } catch (error) { return { current: now, error: `No connection to the update site after ${TRIES} tries (${why(error)}). Check the Internet connection and try again.` }; }
  if (response.status === 404) return { current: now, latest: now, newer: false, none: true };
  if (!response.ok) return { current: now, error: `The update site answered ${response.status}. Try again later.` };
  let note = null;
  try { note = JSON.parse(String(response.body).slice(0, 20000)); } catch { /* refused below */ }
  if (!verified(note)) return { current: now, error: "The update note is not signed by CMCG: nothing was downloaded." };
  return { current: now, latest: note.version, newer: compare(note.version, now) > 0, notes: String(note.notes || "").slice(0, 600), publishedAt: String(note.publishedAt || "").slice(0, 30), size: note.size, note };
}
// Downloads the newer version, checks it, and hands over to its installer.
// Returns { ok, version } once the installer is started (this server is then replaced).
async function install(home, { dryRun = process.env.CMCG_AGENT_UPDATE_DRYRUN === "1" } = {}) {
  const found = await check();
  if (found.error) return { ok: false, error: found.error };
  if (!found.newer) return { ok: false, error: `This PC already has the latest version (${found.current}).` };
  const note = found.note;
  const dir = path.join(home, "updates");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  let bytes;
  try {
    const response = await get(`${base()}/download/agent-v${note.version}/${ZIP}`, 180000, true);
    if (!response.ok) return { ok: false, error: `The download failed (${response.status}). Try again later.` };
    bytes = response.body;
  } catch (error) { return { ok: false, error: `The download was interrupted after ${TRIES} tries (${why(error)}). Check the Internet connection and try again.` }; }
  if (bytes.length !== note.size || crypto.createHash("sha256").update(bytes).digest("hex") !== note.sha256) {
    return { ok: false, error: "The downloaded file does not match the signed version: nothing was installed." };
  }
  const zip = path.join(dir, `cmcg-agent-${note.version}.zip`);
  const out = path.join(dir, note.version);
  fs.writeFileSync(zip, bytes);
  const unzip = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "Expand-Archive -LiteralPath $env:CMCG_ZIP -DestinationPath $env:CMCG_OUT -Force"], { env: { ...process.env, CMCG_ZIP: zip, CMCG_OUT: out }, windowsHide: true, timeout: 120000 });
  const needed = ["install.ps1", "desk.js", "leads.js", path.join("agent-app", "server.js"), path.join("agent-app", "package.json")];
  if (unzip.status !== 0 || !needed.every((file) => fs.existsSync(path.join(out, file)))) return { ok: false, error: "The update could not be unpacked: nothing was installed." };
  if (JSON.parse(fs.readFileSync(path.join(out, "agent-app", "package.json"), "utf8")).version !== note.version) return { ok: false, error: "The update does not contain the announced version: nothing was installed." };
  if (dryRun) return { ok: true, version: note.version, dryRun: true, folder: out };
  // Through « start »: a process of its own, which survives when the installer stops this
  // server (a plain detached child of node did not start on the agents' PCs). Its output
  // goes to updates\\install.log.
  const log = path.join(dir, "install.log");
  const command = `try { & '${path.join(out, "install.ps1").replace(/'/g, "''")}' -Update *> '${log.replace(/'/g, "''")}' } catch { $_ | Out-File '${log.replace(/'/g, "''")}' -Append }`;
  const child = spawn("cmd.exe", ["/d", "/c", "start", "", "/min", "powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", command], { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return { ok: true, version: note.version };
}

module.exports = { REPO, NOTE, ZIP, current, compare, sign, verified, check, install };
