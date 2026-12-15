// Calls through the agent's Android phone, connected by USB cable (no Bluetooth):
// the PC only tells the phone what to dial; voice and microphone stay on the phone
// (its headset), for SIM calls and WhatsApp calls alike.
// Uses Google's adb (Android platform-tools), downloaded once from Google into the
// app's folder. The phone needs « USB debugging » and « Always allow from this computer ».
const fs = require("fs");
const path = require("path");
const { execFile, spawnSync } = require("child_process");

const TOOLS_URL = "https://dl.google.com/android/repository/platform-tools-latest-windows.zip";
const fake = () => process.env.CMCG_AGENT_FAKE_ADB || ""; // tests: commands are appended to this file
const exe = (home) => process.env.CMCG_AGENT_ADB || path.join(home, "platform-tools", "adb.exe");
const installed = (home) => Boolean(fake()) || fs.existsSync(exe(home));

function run(home, args, ms = 15000) {
  if (fake()) { fs.appendFileSync(fake(), `${args.join(" ")}\n`); return Promise.resolve({ ok: true, out: args[0] === "devices" ? "List of devices attached\nFAKE123\tdevice\n" : "Starting: Intent" }); }
  return new Promise((resolve) => {
    execFile(exe(home), args, { timeout: ms, windowsHide: true }, (error, stdout, stderr) => resolve({ ok: !error, out: `${stdout || ""}${stderr || ""}` }));
  });
}
async function setup(home) {
  if (installed(home)) return { ok: true };
  let bytes;
  try {
    const response = await fetch(TOOLS_URL, { signal: AbortSignal.timeout(180000) });
    if (!response.ok) return { ok: false, error: `Google's download site answered ${response.status}. Try again later.` };
    bytes = Buffer.from(await response.arrayBuffer());
  } catch { return { ok: false, error: "The download failed. Check the Internet connection and try again." }; }
  const zip = path.join(home, "platform-tools.zip");
  fs.writeFileSync(zip, bytes);
  const unzip = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "Expand-Archive -LiteralPath $env:CMCG_ZIP -DestinationPath $env:CMCG_OUT -Force"], { env: { ...process.env, CMCG_ZIP: zip, CMCG_OUT: home }, windowsHide: true, timeout: 120000 });
  fs.rmSync(zip, { force: true });
  return unzip.status === 0 && installed(home) ? { ok: true } : { ok: false, error: "The phone tool could not be unpacked." };
}
// phone: "ready" | "unauthorized" (answer the question on the phone) | "none" | "several"
async function status(home) {
  if (!installed(home)) return { installed: false, phone: "none" };
  const result = await run(home, ["devices"]);
  const rows = result.out.split(/\r?\n/).map((line) => line.trim().split(/\s+/)).filter((parts) => parts.length === 2 && parts[0] !== "List");
  const ready = rows.filter((parts) => parts[1] === "device");
  if (ready.length > 1) return { installed: true, phone: "several" };
  if (ready.length === 1) return { installed: true, phone: "ready" };
  return { installed: true, phone: rows.some((parts) => parts[1] === "unauthorized") ? "unauthorized" : "none" };
}
// Moroccan numbers as the phone dials them: 0612345678 -> +212612345678.
function international(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (/^0[5-7]\d{8}$/.test(digits)) return `212${digits.slice(1)}`;
  return digits.replace(/^00/, "");
}
const WHY = {
  none: "Téléphone non détecté : branchez le câble USB et déverrouillez le téléphone.",
  unauthorized: "Sur le téléphone, acceptez « Autoriser le débogage USB » (cochez « Toujours autoriser »).",
  several: "Plusieurs téléphones sont branchés : n'en laissez qu'un.",
};
async function act(home, phone, args) {
  const number = international(phone);
  if (number.length < 8 || number.length > 15) return { ok: false, message: "Numéro invalide." };
  const state = await status(home);
  if (!state.installed) return { ok: false, message: "L'outil du téléphone n'est pas installé : ⚙ > Calls through the phone." };
  if (state.phone !== "ready") return { ok: false, message: WHY[state.phone] };
  const result = await run(home, args(number));
  return result.ok && !/error|exception/i.test(result.out) ? { ok: true } : { ok: false, message: "Le téléphone a refusé la commande. Déverrouillez-le et réessayez." };
}
const dial = (home, phone) => act(home, phone, (number) => ["shell", "am", "start", "-a", "android.intent.action.CALL", "-d", `tel:+${number}`]);
// WhatsApp: the chat opens on the phone; the agent taps the call icon there.
const openWhatsApp = (home, phone) => act(home, phone, (number) => ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `https://wa.me/${number}`]);
const hangUp = (home) => run(home, ["shell", "input", "keyevent", "KEYCODE_ENDCALL"]).then((result) => ({ ok: result.ok }));

module.exports = { setup, status, dial, openWhatsApp, hangUp, international, installed };
