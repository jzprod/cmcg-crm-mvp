"use strict";
// « Appel en cours » (agent-app/callbar.ps1), the small window over the other programs: the script
// itself, run by Windows PowerShell, drawn in pictures. Nothing is shown on the screen.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const CallBar = require("../agent-app/lib/callbar");
const DeskAr = require("../public/desk-ar");

const SCRIPT = path.join(__dirname, "..", "agent-app", "callbar.ps1");

test("the call bar: long over the other programs, short over WhatsApp's conversations, in French and in Arabic", { skip: process.platform !== "win32" && "Windows only" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmcg-callbar-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const draw = (name, view, ...more) => new Promise((done, fail) => {
    const file = path.join(dir, `${name}.png`);
    const child = spawn("powershell.exe", ["-NoProfile", "-NoLogo", "-ExecutionPolicy", "Bypass", "-STA", "-File", SCRIPT, "-Shot", file, ...more],
      { env: { ...process.env, CMCG_CALLBAR: Buffer.from(JSON.stringify(view), "utf8").toString("base64") }, windowsHide: true });
    let said = "";
    child.stderr.on("data", (chunk) => { said += chunk; });
    child.on("error", fail);
    child.on("exit", (code) => {
      if (code || !fs.existsSync(file)) { fail(new Error(`${name}: code ${code} ${said.slice(0, 400)}`)); return; }
      const png = fs.readFileSync(file);
      done(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`);
    });
  });
  const view = CallBar.viewOf({ where: "phone", kind: "whatsapp", name: "Hiba El Amrani", sinceSec: 83 });
  const arabic = DeskAr.view(CallBar.viewOf({ where: "pc", kind: "call", name: "", sinceSec: 5 }));
  assert.equal(arabic.rtl, true);
  assert.doesNotMatch(`${arabic.title} ${arabic.hang} ${arabic.hanging} ${arabic.failed}`, /[A-Za-z]{3}/, "its texts are in Arabic");
  // (four programs at the same time: each takes a second or two to start)
  assert.deepEqual(await Promise.all([draw("long", view), draw("short", view, "-Short"), draw("long-ar", arabic), draw("short-ar", arabic, "-Short")]),
    ["600x116", "384x116", "600x116", "384x116"]);
});

test("the call bar's script is plain ASCII: Windows PowerShell reads it the same on every PC", () => {
  assert.doesNotMatch(fs.readFileSync(SCRIPT, "utf8"), /[^\x00-\x7f]/);
});
