"use strict";
// The only network traffic of the app, always to the CRM and authenticated by the
// laptop's app key: fetch settings (formations, ad codes, hours), link the usernames
// the agents create, send the counts report, the detailed sync (every prospect, RDV and
// reminder of this laptop, every 10 minutes) and the « appeler maintenant » counts.
function baseUrl(value) {
  const url = new URL(String(value || "").trim());
  const local = ["127.0.0.1", "localhost"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new Error("L'adresse du CRM doit commencer par https://");
  return url.origin;
}
async function call(crmUrl, key, pathname, { method = "GET", body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(`${baseUrl(crmUrl)}${pathname}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { "Content-Type": "application/json" } : {}), "User-Agent": "cmcg-agent-app" },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text.slice(0, 200) }; }
    if (!response.ok) { const error = new Error(data.error || `Erreur CRM (${response.status})`); error.status = response.status; throw error; }
    return data;
  } catch (error) {
    if (error.name === "AbortError") { const timeout = new Error("Le CRM ne répond pas (délai dépassé)."); timeout.status = 0; throw timeout; }
    if (error.status === undefined) error.status = 0;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
const fetchConfig = (crmUrl, key) => call(crmUrl, key, "/api/agent-app/config");
const sendReport = (crmUrl, key, report) => call(crmUrl, key, "/api/agent-app/report", { method: "POST", body: report });
const registerAgent = (crmUrl, key, body) => call(crmUrl, key, "/api/agent-app/agents", { method: "POST", body });
const sendSync = (crmUrl, key, body) => call(crmUrl, key, "/api/agent-app/sync", { method: "POST", body });
// « Appeler maintenant » : this PC's counts for its agents; the day's counts of every agent come back.
const sendRanking = (crmUrl, key, body) => call(crmUrl, key, "/api/agent-app/ranking", { method: "POST", body });
// What this key's laptops sent before (a new PC, lost data).
const fetchRestore = (crmUrl, key) => call(crmUrl, key, "/api/agent-app/restore");

module.exports = { baseUrl, fetchConfig, sendReport, registerAgent, sendSync, sendRanking, fetchRestore };
