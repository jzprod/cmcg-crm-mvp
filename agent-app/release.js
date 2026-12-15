// Publishes a new version of CMCG Agent as a GitHub release (never on the CRM server):
//   1. set "version" in agent-app/package.json (higher than the last one) and commit;
//   2. node agent-app/release.js            builds and signs in dist\ (nothing leaves the PC)
//      node agent-app/release.js --publish  also pushes the tag and creates the release
// The agents then click ⚙ > Check for updates. The signing key (dist\keys\update-signing-key.pem)
// stays on this PC and out of Git: keep a copy in a safe place, updates need it.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const Update = require("./lib/update");

const root = path.join(__dirname, "..");
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opts }).trim();
const fail = (message) => { console.error(`Release stopped: ${message}`); process.exit(1); };
const publish = process.argv.includes("--publish");
const notesArg = process.argv.find((item) => item.startsWith("--notes="));

const version = Update.current();
const tag = `agent-v${version}`;
const keyFile = path.join(root, "dist", "keys", "update-signing-key.pem");
if (!fs.existsSync(keyFile)) fail(`the signing key is missing (${keyFile}).`);
if (run("git", ["status", "--porcelain"])) fail("commit your changes first: the release must match a commit.");
if (run("git", ["tag", "--list", tag])) fail(`version ${version} was already released: raise "version" in agent-app/package.json.`);

run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "pack.ps1")]);
// Only files that are in Git may be published (no key, no data, no stray file).
const tracked = new Set(run("git", ["ls-files"]).split(/\r?\n/));
const stage = path.join(root, "dist", "cmcg-agent");
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((item) => (item.isDirectory() ? walk(path.join(dir, item.name)) : [path.join(dir, item.name)]));
const strangers = walk(stage).map((file) => path.relative(stage, file).replace(/\\/g, "/")).filter((file) => file !== "LISEZ-MOI.txt"
  && !tracked.has(file) && !tracked.has(`agent-app/${file}`));
if (strangers.length) fail(`these files are not in Git and must not be published: ${strangers.join(", ")}`);

const zip = path.join(root, "dist", Update.ZIP);
const bytes = fs.readFileSync(zip);
const note = { app: "cmcg-agent", version, sha256: crypto.createHash("sha256").update(bytes).digest("hex"), size: bytes.length, publishedAt: new Date().toISOString(), notes: notesArg ? notesArg.slice(8, 608) : "", commit: run("git", ["rev-parse", "HEAD"]) };
note.sig = Update.sign(note, fs.readFileSync(keyFile));
if (!Update.verified(note)) fail("the signature does not match update-key.pub.pem (wrong key?).");
const noteFile = path.join(root, "dist", Update.NOTE);
fs.writeFileSync(noteFile, JSON.stringify(note, null, 2));
console.log(`Built ${tag}: ${zip} (${bytes.length} bytes), signed note ${noteFile}`);
if (!publish) { console.log("Not published. Add --publish to send it to GitHub."); process.exit(0); }
run("git", ["tag", tag]);
run("git", ["push", "origin", tag]);
run("gh", ["release", "create", tag, zip, noteFile, "--verify-tag", "--latest", "--title", `CMCG Agent ${version}`, "--notes", note.notes || `CMCG Agent ${version}`]);
console.log(`Published: https://github.com/${Update.REPO}/releases/tag/${tag}`);
