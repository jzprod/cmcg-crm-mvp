"use strict";
// Listens to WhatsApp by reading the Windows notification database (read-only),
// the same list as the Windows notification center. Nothing is sent to WhatsApp
// and WhatsApp itself is never touched. Notifications of other apps are skipped
// unread; browser notifications are only checked for the web.whatsapp.com label
// (WhatsApp Web) and dropped otherwise. Nothing is stored except new prospects.
const fs = require("fs");
const path = require("path");
const Capture = require("./capture");

const FILETIME_EPOCH_MS = 11644473600000n;
const toMs = (filetime) => Number(BigInt(filetime) / 10000n - FILETIME_EPOCH_MS);
const toFiletime = (ms) => (BigInt(Math.floor(ms)) + FILETIME_EPOCH_MS) * 10000n;

function defaultDbPath() {
  const base = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Local");
  return path.join(base, "Microsoft", "Windows", "Notifications", "wpndatabase.db");
}

class Listener {
  // cursor: { arrival: "<FILETIME as string>", ids: [recent notification ids] }
  constructor({ dbPath = process.env.CMCG_AGENT_WPN_DB || defaultDbPath(), intervalMs = 4000, appPattern = null, getCursor, setCursor, onMessage, log = () => {} } = {}) {
    this.dbPath = dbPath;
    this.intervalMs = intervalMs;
    this.appPattern = appPattern; // tests only: also accept another app id
    this.getCursor = getCursor;
    this.setCursor = setCursor;
    this.onMessage = onMessage;
    this.log = log;
    this.timer = null;
    this.busy = false;
    this.status = { listener: "off", listenerCheckedAt: "", lastWhatsappAt: "", lastError: "" };
    // Test help, shown in the app only (never reported): WhatsApp notifications seen
    // since start, and how many of them were one person's message (not a group or a
    // "3 nouveaux messages" summary).
    this.seen = { notifications: 0, messages: 0 };
    this.sqlite = null;
  }
  start() {
    if (this.running) return;
    // CMCG_AGENT_WPN_DB: another notification database (tests, diagnostics).
    if (process.platform !== "win32" && !process.env.CMCG_AGENT_WPN_DB) { this.status.listener = "unsupported"; return; }
    try { this.sqlite = require("node:sqlite"); } catch { this.status = { ...this.status, listener: "unsupported", lastError: "db-read" }; return; }
    this.running = true;
    this.status.listener = "on";
    const tick = () => {
      if (!this.running) return;
      this.poll().catch(() => {}).finally(() => {
        if (!this.running) return;
        this.timer = setTimeout(tick, this.intervalMs);
        this.timer.unref?.();
      });
    };
    tick();
  }
  stop() { this.running = false; clearTimeout(this.timer); this.timer = null; this.status.listener = "off"; }

  async poll() {
    if (this.busy) return;
    this.busy = true;
    let db = null;
    try {
      if (!fs.existsSync(this.dbPath)) { this.status = { ...this.status, listener: "error", lastError: "db-missing", listenerCheckedAt: new Date().toISOString() }; return; }
      db = new this.sqlite.DatabaseSync(this.dbPath, { readOnly: true });
      const cursor = this.getCursor() || {};
      // First run: pick up what is still in the notification center (last 12 h).
      const since = cursor.arrival ? BigInt(cursor.arrival) : toFiletime(Date.now() - 12 * 3600 * 1000);
      const statement = db.prepare(`SELECT n.Id AS id, n.ArrivalTime AS arrival, n.Payload AS payload, h.PrimaryId AS app
        FROM Notification n JOIN NotificationHandler h ON h.RecordId = n.HandlerId
        WHERE n.Type = 'toast' AND n.ArrivalTime >= ? ORDER BY n.ArrivalTime ASC LIMIT 500`);
      statement.setReadBigInts(true);
      const rows = statement.all(since);
      const seen = new Set((cursor.ids || []).map(String));
      let maxArrival = since;
      const fresh = [];
      for (const row of rows) {
        const id = String(row.id);
        const arrival = BigInt(row.arrival);
        if (arrival > maxArrival) maxArrival = arrival;
        if (seen.has(id)) continue;
        seen.add(id);
        const app = String(row.app || "");
        const accept = /whatsapp|msedge|chrome|brave|firefox|opera/i.test(app) || (this.appPattern && this.appPattern.test(app));
        if (!accept) continue; // other apps: never read
        const xml = Buffer.isBuffer(row.payload) || row.payload instanceof Uint8Array ? Buffer.from(row.payload).toString("utf8") : String(row.payload || "");
        const source = this.appPattern && this.appPattern.test(app) ? "WhatsApp-test" : app;
        if (Capture.isWhatsappToast(source, xml)) this.seen.notifications += 1;
        const message = Capture.whatsappFromToast(source, xml);
        if (!message) continue;
        this.seen.messages += 1;
        fresh.push({ ...message, at: new Date(toMs(arrival)).toISOString() });
      }
      // Keep the ids seen at the newest timestamp so a re-read never doubles.
      const keepIds = rows.filter((row) => BigInt(row.arrival) >= maxArrival - 10000000n).map((row) => String(row.id));
      this.setCursor({ arrival: maxArrival.toString(), ids: keepIds.slice(-200) });
      for (const message of fresh) {
        this.status.lastWhatsappAt = message.at;
        try { await this.onMessage(message); } catch (error) { this.log(`listener message: ${error.message}`); }
      }
      this.status = { ...this.status, listener: "on", lastError: "", listenerCheckedAt: new Date().toISOString() };
    } catch (error) {
      const locked = /locked|busy/i.test(error.message);
      this.status = { ...this.status, listener: "error", lastError: locked ? "db-locked" : "db-read", listenerCheckedAt: new Date().toISOString() };
      this.log(`listener: ${error.message}`);
    } finally {
      try { db?.close(); } catch {}
      this.busy = false;
    }
  }
}

module.exports = { Listener, defaultDbPath, toMs, toFiletime };
