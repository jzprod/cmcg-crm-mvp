// Admin "Agent reports" page: what the agents' laptop app (agent-app/) reports.
// The laptops send COUNTS ONLY (per day and per ad code) — never names or phone
// numbers. This page puts those counts next to Meta's own numbers (dailyLogs) so
// the media buyer sees, per ad and per agent: chats, calls, RDV, visits,
// registrations, speed of first reply, scores, and whether leads are being missed.
// Uses app.js globals (state, api, toast, money, number, escapeHtml, filters,
// performanceRows, qualityBadge, agentClosingBadge, overlapsRange, relationForLog).
(() => {
  const AR = { data: null, loading: false, reloadAgain: false, error: "", newKey: null, chart: null, focus: -1 };
  const root = () => document.getElementById("agentReportsRoot");
  const esc = (value) => escapeHtml(String(value ?? ""));
  const isAdmin = () => Boolean(currentUser) && currentUser.role !== "sales" && currentUser.role !== "manager";
  const minutesSince = (iso) => (iso ? (Date.now() - new Date(iso).getTime()) / 60000 : Infinity);
  const ago = (iso) => {
    const minutes = Math.round(minutesSince(iso));
    if (!Number.isFinite(minutes)) return "never";
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 2880) return `${Math.round(minutes / 60)} h ago`;
    return `${Math.round(minutes / 1440)} days ago`;
  };
  const shortDate = (iso) => (iso ? new Date(iso).toLocaleDateString("fr-MA", { day: "2-digit", month: "2-digit", year: "numeric" }) : "—");
  const dayLabel = (day) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
  const pct = (part, whole) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—");
  const per = (spend, count) => (count > 0 ? money(spend / count) : "—");
  const minutesText = (value) => {
    if (!Number.isFinite(value)) return "—";
    const total = Math.round(value);
    return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, "0")}`;
  };
  // Agents work 11:00–20:00 Morocco time: silence outside those hours is normal.
  const workingHours = () => {
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Casablanca", hour: "numeric", hourCycle: "h23" }).format(new Date()));
    return hour >= 11 && hour < 20;
  };
  const ERROR_TEXT = {
    "db-missing": "Windows notification history not found on this laptop",
    "db-locked": "Windows notification history busy (retrying)",
    "db-read": "Could not read Windows notifications",
    "no-whatsapp-seen": "No WhatsApp notification seen yet: check WhatsApp notification settings",
    "not-configured": "App not set up",
    "crm-unreachable": "The laptop could not reach the CRM",
  };
  const FIELDS = ["leads", "listener", "sweep", "manual", "recontacts", "contacted", "reached", "attempts", "callTaps", "waTaps", "booked", "visits", "noShows", "registered", "notInterested", "otherCity", "wrongNumber", "notQualified", "firstResponseCount", "firstResponseMinutesSum", "firstResponseWithin15"];
  const blank = () => Object.fromEntries([...FIELDS, "meta", "spend"].map((field) => [field, 0]));
  const addInto = (target, row) => { FIELDS.forEach((field) => { target[field] += Number(row[field] || 0); }); return target; };

  async function load() {
    if (!isAdmin() || !root()) return;
    if (AR.loading) { AR.reloadAgain = true; return; }
    AR.loading = true;
    root().classList.add("is-loading");
    try {
      const query = new URLSearchParams();
      if (filters.from) query.set("from", filters.from);
      if (filters.to) query.set("to", filters.to);
      AR.data = await api(`/api/agent-reports?${query}`);
      AR.error = "";
    } catch (error) {
      AR.error = error.message;
    } finally {
      AR.loading = false;
      root()?.classList.remove("is-loading");
    }
    if (AR.reloadAgain) { AR.reloadAgain = false; return load(); }
    render();
  }

  // ---------- Aggregation ----------
  function metaLogs() {
    // Meta numbers for the same period, straight from the ad sync (dailyLogs).
    return (state.dailyLogs || []).filter((log) => {
      const start = log.reportingStart || log.date || "";
      const end = log.reportingEnd || log.date || start;
      return overlapsRange(start, end, filters);
    });
  }

  function aggregate() {
    const data = AR.data;
    const total = blank();
    const byCode = new Map();
    const byAgent = new Map();
    const byDay = new Map();
    const ensure = (map, key) => { if (!map.has(key)) map.set(key, blank()); return map.get(key); };
    data.activity.forEach((row) => {
      addInto(total, row);
      addInto(ensure(byCode, row.code || ""), row);
      addInto(ensure(byAgent, row.agentId), row);
      addInto(ensure(byDay, row.day), row);
    });
    let multiDayLogs = 0;
    metaLogs().forEach((log) => {
      const relation = relationForLog(log);
      const messages = Number(log.messages || 0);
      const spend = Number(log.spend || 0);
      total.meta += messages;
      total.spend += spend;
      const code = String(relation.ad?.code || "").toUpperCase();
      if (code) { const row = ensure(byCode, code); row.meta += messages; row.spend += spend; }
      if (relation.agent?.id) { const row = ensure(byAgent, relation.agent.id); row.meta += messages; row.spend += spend; }
      const start = log.reportingStart || log.date || "";
      const end = log.reportingEnd || log.date || start;
      if (start && start === end) ensure(byDay, start).meta += messages;
      else multiDayLogs += 1;
    });
    const lost = new Map();
    data.lostReasons.forEach((row) => lost.set(row.reason, (lost.get(row.reason) || 0) + Number(row.count || 0)));
    return { total, byCode, byAgent, byDay, multiDayLogs, lost: [...lost.entries()].sort((a, b) => b[1] - a[1]) };
  }

  const chats = (row) => row.leads + row.recontacts;
  function captureStatus(row) {
    if (row.meta < 5) return { key: "none", icon: "", label: row.meta ? "Too few to compare" : "No Meta data", ratio: null };
    const ratio = chats(row) / row.meta;
    if (ratio >= 0.85) return { key: "ok", icon: "✓", label: "Matches Meta", short: "OK", ratio };
    if (ratio >= 0.6) return { key: "warn", icon: "!", label: "Gap to check", short: "Gap", ratio };
    return { key: "bad", icon: "⚠", label: "Possible missed leads", short: "Missed?", ratio };
  }
  function captureCell(row) {
    const status = captureStatus(row);
    const title = `${status.label}. App chats (new + returning): ${chats(row)} · Meta conversations: ${row.meta}`;
    if (status.ratio === null) return `<span class="ar-muted" title="${esc(title)}">${esc(status.label)}</span>`;
    return `<span class="ar-status is-${status.key}" title="${esc(title)}"><span aria-hidden="true">${status.icon}</span> ${Math.round(status.ratio * 100)}% ${esc(status.short)}</span>`;
  }
  const leadsCell = (row) => `${number(row.leads)}<small>${number(row.contacted)} contacted${row.recontacts ? ` · +${number(row.recontacts)} returning` : ""}</small>`;
  const firstReply = (row) => (row.firstResponseCount ? row.firstResponseMinutesSum / row.firstResponseCount : NaN);

  function appHealth(agent) {
    if (!agent.hasKey) return { key: "off", label: "Not connected", detail: "No app key yet" };
    if (!agent.lastReportAt) return { key: "warn", label: "Waiting for first report", detail: `Key created ${shortDate(agent.keyCreatedAt)}` };
    const health = agent.health || {};
    const working = workingHours();
    if (working && minutesSince(agent.lastReportAt) > 30) return { key: "bad", label: `Silent since ${ago(agent.lastReportAt)}`, detail: "Laptop off, app closed or no internet" };
    if (health.listener === "paused") return { key: "warn", label: "Listener paused", detail: "The agent paused automatic capture" };
    if (health.listener !== "on") return { key: "bad", label: `Listener ${health.listener || "off"}`, detail: ERROR_TEXT[health.lastError] || "Automatic capture is not running" };
    if (!health.lastWhatsappAt) return { key: "warn", label: "Listening · no WhatsApp yet", detail: ERROR_TEXT["no-whatsapp-seen"] };
    if (working && minutesSince(health.lastWhatsappAt) > 180) return { key: "warn", label: "Listening · quiet 3 h+", detail: `Last WhatsApp notification ${ago(health.lastWhatsappAt)}. Check WhatsApp notifications are on.` };
    return { key: "ok", label: "Listening", detail: `Last WhatsApp notification ${ago(health.lastWhatsappAt)}` };
  }

  // ---------- Render ----------
  function render() {
    const host = root();
    if (!host) return;
    if (!isAdmin()) { host.innerHTML = ""; return; }
    if (AR.error && !AR.data) { host.innerHTML = `<article class="card ar-card"><p class="ar-error">${esc(AR.error)}</p><button class="button secondary" type="button" data-ar-refresh>Try again</button></article>`; return; }
    if (!AR.data) { host.innerHTML = `<article class="card ar-card"><p class="ar-muted">Loading agent reports…</p></article>`; return; }
    const agg = aggregate();
    const connected = AR.data.agents.filter((agent) => agent.hasKey).length;
    host.innerHTML = [
      header(connected),
      AR.error ? `<p class="ar-error" role="alert">${esc(AR.error)}</p>` : "",
      connected ? "" : onboarding(),
      kpis(agg),
      adsCard(),
      rdvCard(),
      trendCard(agg),
      codeCard(agg),
      agentCard(agg),
      callNowCard(),
      `<div class="ar-grid">${lostCard(agg)}${keysCard()}</div>`,
    ].join("");
    drawChart(agg);
  }

  function header(connected) {
    // The reporting period itself is shown (and changed) in the CRM's period card above.
    return `<div class="ar-head"><div><p class="ar-privacy"><span aria-hidden="true">🔒</span> What the agents' laptops send: counts every 5 minutes, and a read-only copy of their prospects every 10 minutes. Nothing here is sent to Meta.</p></div><div class="ar-head-actions"><span class="ar-muted">${connected} laptop${connected === 1 ? "" : "s"} connected</span><button class="button secondary" type="button" data-ar-refresh>Refresh</button></div></div>`;
  }

  function onboarding() {
    return `<article class="card ar-card ar-onboard"><h3>Connect the first laptop</h3><ol><li>Below, in <strong>Laptop app keys</strong>, press <strong>Create key</strong> next to the agent.</li><li>Install the CMCG Agent app on that agent's laptop (guide: <code>agent-app/INSTALLATION.md</code>).</li><li>In the app, paste this CRM address <code>${esc(window.location.origin)}</code> and the key.</li></ol><p class="ar-muted">The first report arrives within a minute. Numbers then refresh every 5 minutes while the laptop is on.</p></article>`;
  }

  function kpis(agg) {
    const t = agg.total;
    const status = captureStatus(t);
    const tiles = [
      ["blue", "New leads", number(t.leads), `+${number(t.recontacts)} returning · ${number(t.listener)} auto · ${number(t.sweep)} screenshot · ${number(t.manual)} manual`],
      ["violet", "Meta conversations", number(t.meta), status.ratio === null ? status.label : `App saw ${pct(chats(t), t.meta)} · ${status.label}`],
      ["blue", "First reply", minutesText(firstReply(t)), t.firstResponseCount ? `average · ${pct(t.firstResponseWithin15, t.firstResponseCount)} within 15 min` : "no first contact yet"],
      ["amber", "Calls logged", number(t.attempts), `${number(t.reached)} reached · ${number(t.callTaps)} call taps · ${number(t.waTaps)} WhatsApp taps`],
      ["green", "RDV booked", number(t.booked), `${per(t.spend, t.booked)} per RDV`],
      ["green", "Visits", number(t.visits), `${number(t.noShows)} no-show${t.noShows === 1 ? "" : "s"} · ${pct(t.visits, t.visits + t.noShows)} show rate`],
      ["green", "Registrations", number(t.registered), `declared by agents · ${per(t.spend, t.registered)} each`],
      ["red", "Ad spend", money(t.spend), `${per(t.spend, t.leads)} per new lead`],
    ];
    return `<div class="kpis ar-kpis">${tiles.map(([tone, label, value, sub]) => `<div class="kpi ${tone}"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(sub)}</small></div>`).join("")}</div>`;
  }

  // ---------- Ads score: 1 RDV for 10 prospects ----------
  // Computed by the CRM from the copies of the laptops' prospects (desk.js adsReport):
  // the same numbers the agent sees in « Mes résultats ».
  const localWhen = (local) => (local ? `${local.slice(8, 10)}/${local.slice(5, 7)} ${local.slice(11, 16)}` : "—");
  const isoWhen = (iso) => (iso ? new Date(iso).toLocaleString("fr-MA", { timeZone: "Africa/Casablanca", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
  const share = (value) => (value === null || value === undefined ? "—" : `${Math.round(value * 100)}%`);
  const scoreText = (value) => (value === null || value === undefined ? "—" : String(value));
  function verdictOf(n) {
    if (n.verdict === "early") return { key: "early", icon: "…", label: "Too early" };
    if (n.verdict === "good") return { key: "ok", icon: "✓", label: "Good ad" };
    if (n.verdict === "watch") return { key: "warn", icon: "!", label: "Watch" };
    return n.cause === "ad" ? { key: "bad", icon: "⚠", label: "Bad ad" } : { key: "bad", icon: "⚠", label: "Follow-up problem" };
  }
  function verdictText(n, rule) {
    if (n.verdict === "early") return n.judged ? `${n.missing} more prospect${n.missing === 1 ? "" : "s"} to work before a verdict (${n.judged} of ${rule.minJudged}).` : "No prospect worked yet: no verdict.";
    if (n.verdict === "good") return n.cause === "ad" ? `Above the standard, but ${share(n.junkShare)} of the prospects are off-target: the targeting can still be tightened.` : "Above the standard: the ad brings the right people.";
    const sure = n.verdict === "bad" ? "Below the standard, and it is no longer bad luck (an ad exactly at the standard does this badly less than 1 time in 10)." : "Below the standard so far: not enough prospects yet to rule out bad luck.";
    return n.cause === "ad"
      ? `${sure} ${share(n.junkShare)} of the prospects are off-target (other city, level, clicked by mistake): the ad attracts the wrong people.`
      : `${sure} Most prospects are on target (${share(n.junkShare)} off-target): look at the follow-up, not at the ad.`;
  }
  const verdictBadge = (n, rule) => { const v = verdictOf(n); return `<span class="ar-status is-${v.key}" title="${esc(verdictText(n, rule))}"><span aria-hidden="true">${v.icon}</span> ${esc(v.label)}</span>`; };
  const SPLIT = [["rdv", "RDV"], ["lost", "Not interested"], ["stale", "No RDV after 3 days"], ["junk", "Off-target"]];
  const splitBar = (n) => (n.judged ? `<div class="ar-split" role="img" aria-label="${esc(SPLIT.filter(([key]) => n[key]).map(([key, label]) => `${n[key]} ${label}`).join(", "))}">${SPLIT.filter(([key]) => n[key]).map(([key]) => `<i class="is-${key}" style="flex:${n[key]} 1 0"></i>`).join("")}</div>` : "");
  const lateNote = (n, rule) => (n.freshLate ? `<small class="ar-late"><span aria-hidden="true">⚠</span> ${number(n.freshLate)} waiting for a first contact for ${rule.matureDays}+ days</small>` : "");
  function adsRow(name, n, rule) {
    return `<tr><td class="ar-name">${name}</td><td>${number(n.leads)}<small>${number(n.fresh)} not contacted · ${number(n.pending)} in progress</small>${lateNote(n, rule)}</td><td>${number(n.judged)}</td><td>${number(n.rdv)}</td><td><span class="ar-score">${scoreText(n.score)}</span>${splitBar(n)}</td><td>${n.judged ? share(n.junkShare) : "—"}<small>${number(n.junk)} of ${number(n.judged)}${n.junkFlag ? ` · the others: ${share(n.junkOthers)}` : ""}</small></td><td>${scoreText(n.scoreInTarget)}</td><td>${verdictBadge(n, rule)}</td></tr>`;
  }
  function adsCard() {
    const ads = AR.data.ads;
    if (!ads) return "";
    const rule = ads.rule;
    const t = ads.total;
    const codes = new Map((AR.data.codes || []).map((item) => [item.code, item.label]));
    const creativeByCode = new Map((state.creatives || []).filter((creative) => creative.code).map((creative) => [String(creative.code).toUpperCase(), creative]));
    const head = `<thead><tr><th>%NAME%</th><th>Prospects</th><th>Counted</th><th>RDV</th><th>RDV per ${rule.per}</th><th>Off-target</th><th>On-target score</th><th>Verdict</th></tr></thead>`;
    const codeRows = ads.byCode.filter((row) => row.leads).map((row) => adsRow(row.code
      ? `<span class="code">${esc(row.code)}</span> ${esc(creativeByCode.get(row.code)?.name || "Unknown ad")}${codes.get(row.code) ? `<small>${esc(codes.get(row.code))}</small>` : ""}`
      : `<strong>No ad code</strong><small>No code in the first message</small>`, row, rule)).join("");
    const agentRows = (ads.byAgent || []).filter((row) => row.leads).map((row) => adsRow(`<strong>${esc(row.name)}</strong>${row.junkFlag ? `<span class="ar-flag"><span aria-hidden="true">⚠</span> Closes far more prospects as off-target than the others</span>` : ""}`, row, rule)).join("");
    const empty = `<tr><td colspan="8" class="ar-muted">No prospect received in this period.</td></tr>`;
    return `<article class="card ar-card"><div class="ar-card-head"><div><h3>Ads score: 1 RDV per ${rule.per} prospects is the standard</h3><p class="ar-muted">Prospects received in the period. A prospect counts once its outcome is known: RDV (still planned or held, a visit, a registration), off-target (other city, wrong profile or level, clicked by mistake, wrong number), not interested, or contacted ${rule.matureDays}+ days ago with no RDV. Not contacted yet, or contacted less than ${rule.matureDays} days ago and still open: left out, they say nothing about the ad. A cancelled RDV does not count.</p></div></div>
      <div class="ar-verdict"><div><strong>${scoreText(t.score)}</strong> RDV per ${rule.per} counted prospects ${verdictBadge(t, rule)}</div><p>${esc(verdictText(t, rule))}</p>${t.freshLate ? `<p class="ar-late"><span aria-hidden="true">⚠</span> ${number(t.freshLate)} prospect${t.freshLate === 1 ? " has" : "s have"} been waiting for a first contact for ${rule.matureDays} days or more. They are not in the score: this is late follow-up, not the ad.</p>` : ""}${splitBar(t)}<div class="ar-split-key" aria-hidden="true">${SPLIT.map(([key, label]) => `<span><i class="is-${key}"></i>${number(t[key])} ${label}</span>`).join("")}</div></div>
      <div class="table-wrap"><table class="ar-table">${head.replace("%NAME%", "Ad")}<tbody>${codeRows || empty}</tbody></table></div>
      <div class="table-wrap"><table class="ar-table">${head.replace("%NAME%", "Agent")}<tbody>${agentRows || empty}</tbody></table></div>
      <p class="ar-caveat">"Watch" = below the standard, but still possible by bad luck. "Bad ad" = below the standard for sure, with ${Math.round(rule.junkHigh * 100)}% or more off-target. "Follow-up problem" = below the standard for sure although the prospects were on target. On-target score = RDV per ${rule.per} once the off-target prospects are left out. Two agents on the same ads with very different off-target shares: check how the prospects were closed.</p></article>`;
  }

  // ---------- RDV changed after booking ----------
  // An agent who cancels or moves an RDV already booked, or closes the prospect on top
  // of it, must write why (desk.js rdvChangeGuard). The reasons are listed here.
  const FLAG = { cancelled: "Many RDV cancelled after booking", no_show: "Few people come to her RDV", no_result: "RDV left without a result" };
  function rdvCard() {
    const data = AR.data.rdvChanges;
    if (!data) return "";
    const agents = data.agents.filter((row) => row.booked || row.changes);
    const agentRows = agents.map((row) => `<tr><td class="ar-name"><strong>${esc(row.name)}</strong>${row.flags.map((flag) => `<span class="ar-flag"><span aria-hidden="true">⚠</span> ${esc(FLAG[flag] || flag)}</span>`).join("")}</td><td>${number(row.booked)}</td><td>${number(row.standing)}</td><td>${number(row.unresolved)}</td><td>${number(row.attended)}</td><td>${number(row.noShow)}<small>${row.showRate === null ? "" : `${share(row.showRate)} show rate`}</small></td><td>${number(row.cancelled)}</td><td>${number(row.moved)}</td><td>${number(row.changes)}</td></tr>`).join("");
    const rows = data.rows.map((row) => {
      const reason = row.reason ? esc(row.reason) : row.asked === null ? "No reason (before the rule existed)" : row.asked ? "No reason" : "Not asked (admin or manager)";
      const change = row.effect === "move" ? `Moved to ${esc(localWhen(row.now))}` : row.effect === "early" ? "Marked as came<small>before the day of the RDV</small>" : row.effect === "close" ? `Cancelled<small>prospect closed: ${esc(row.via)}</small>` : "Cancelled";
      return `<tr><td>${esc(isoWhen(row.at))}</td><td>${esc(row.by || row.agentName || "—")}${row.by && row.agentName && row.by !== row.agentName ? `<small>prospect of ${esc(row.agentName)}</small>` : ""}</td><td class="ar-name">${esc(row.name || "No name")}<small>${esc(row.phone)}</small></td><td>${esc(localWhen(row.was))}${row.bookedAt ? `<small>booked ${esc(isoWhen(row.bookedAt))}</small>` : ""}</td><td class="ar-change">${change}</td><td class="ar-reason${row.reason ? "" : " is-none"}">${reason}${row.note && row.note !== row.reason ? `<small>Note: ${esc(row.note)}</small>` : ""}</td></tr>`;
    }).join("");
    return `<article class="card ar-card"><div class="ar-card-head"><div><h3>RDV changed after booking</h3><p class="ar-muted">An agent who cancels or moves an RDV already booked, closes the prospect on top of it, or marks the person as "came" before the day of the RDV, is warned that you will see it and must write why. A cancelled RDV no longer counts in "RDV booked" or in the ads score.</p></div><span class="ar-muted">${number(data.total)} change${data.total === 1 ? "" : "s"} in the period</span></div>
      <div class="table-wrap"><table class="ar-table"><thead><tr><th>Agent</th><th>RDV made (incl. cancelled)</th><th>Still planned</th><th>Day passed, no result</th><th>Came</th><th>No-show</th><th>Cancelled</th><th>Moved</th><th>Changes</th></tr></thead><tbody>${agentRows || `<tr><td colspan="9" class="ar-muted">No RDV booked in this period.</td></tr>`}</tbody></table></div>
      <div class="table-wrap"><table class="ar-table"><thead><tr><th>When</th><th>By</th><th>Prospect</th><th>RDV was</th><th>Change</th><th>Reason written by the agent</th></tr></thead><tbody>${rows || `<tr><td colspan="6" class="ar-muted">No RDV was cancelled or moved in this period.</td></tr>`}</tbody></table></div>
      ${data.total > data.rows.length ? `<p class="ar-caveat">Showing the latest ${number(data.rows.length)} of ${number(data.total)}: shorten the period to see the others.</p>` : ""}
      <p class="ar-caveat">RDV booked = one per booking, however many times it was moved. "Day passed, no result" = the RDV day is over and the agent never said whether the person came: it still counts as an RDV until she does. Came / no-show are what the agent recorded: the app cannot check who really came, so compare with the centre's own register. The flags are a reason to look, not a proof.</p></article>`;
  }

  function dayList(agg) {
    let from = filters.from;
    let to = filters.to || new Date().toISOString().slice(0, 10);
    if (!from) from = [...agg.byDay.keys()].sort()[0] || to;
    const days = [];
    const cursor = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T00:00:00Z`);
    while (cursor <= end && days.length < 400) { days.push(cursor.toISOString().slice(0, 10)); cursor.setUTCDate(cursor.getUTCDate() + 1); }
    return days.slice(-92); // keep the chart readable: the latest 92 days at most
  }

  function trendCard(agg) {
    const days = dayList(agg);
    AR.chart = { days: days.map((day) => ({ day, ...(agg.byDay.get(day) || blank()), hasMeta: agg.byDay.has(day) && agg.byDay.get(day).meta > 0 })) };
    const caveats = ["Meta numbers come from the ad sync and can lag; today may be incomplete.", "A gap between the bars and the line means chats Meta counted that never reached the CRM."];
    if (agg.multiDayLogs) caveats.push(`${agg.multiDayLogs} Meta import row(s) cover several days and are left out of this daily chart (they are in the totals).`);
    const rows = [...AR.chart.days].reverse().filter((row) => chats(row) || row.meta || row.booked || row.visits || row.registered);
    return `<article class="card ar-card"><div class="ar-card-head"><div><h3>WhatsApp chats per day: app vs Meta</h3><p class="ar-muted">Chats the laptops saw (new + returning) against conversations Meta says the ads started.</p></div><div class="ar-legend" aria-hidden="true"><span><i class="ar-key-bar"></i>Chats in the app</span><span><i class="ar-key-line"></i>Meta conversations</span></div></div>
      <div class="ar-chart" data-ar-chart-host><div class="ar-tip" role="status" hidden></div></div>
      <p class="ar-caveat">${caveats.map(esc).join(" ")}</p>
      <details class="ar-details"><summary>Show as a table</summary><div class="table-wrap"><table class="ar-table"><thead><tr><th>Day</th><th>Meta conv.</th><th>New leads</th><th>Returning</th><th>Contacted</th><th>Calls logged</th><th>RDV</th><th>Visits</th><th>Registered</th></tr></thead><tbody>${rows.length ? rows.map((row) => `<tr><td>${esc(row.day)}</td><td>${row.hasMeta ? number(row.meta) : "—"}</td><td>${number(row.leads)}</td><td>${number(row.recontacts)}</td><td>${number(row.contacted)}</td><td>${number(row.attempts)}</td><td>${number(row.booked)}</td><td>${number(row.visits)}</td><td>${number(row.registered)}</td></tr>`).join("") : `<tr><td colspan="9" class="ar-muted">No activity in this period.</td></tr>`}</tbody></table></div></details></article>`;
  }

  function codeCard(agg) {
    const codes = new Map((AR.data.codes || []).map((item) => [item.code, item.label]));
    const creativeByCode = new Map((state.creatives || []).filter((creative) => creative.code).map((creative) => [String(creative.code).toUpperCase(), creative]));
    const quality = new Map(performanceRows("ad").map((row) => [row.targetId, row]));
    const rows = [...agg.byCode.entries()].filter(([, row]) => chats(row) || row.meta || row.booked || row.registered)
      .sort((a, b) => (a[0] === "") - (b[0] === "") || b[1].spend - a[1].spend || chats(b[1]) - chats(a[1]));
    const body = rows.map(([code, row]) => {
      const creative = creativeByCode.get(code);
      const perf = creative ? quality.get(creative.id) : null;
      const name = code ? `<span class="code">${esc(code)}</span> ${esc(creative?.name || "Unknown ad")}${codes.get(code) ? `<small>${esc(codes.get(code))}</small>` : ""}` : `<strong>No ad code</strong><small>No code in the first message</small>`;
      return `<tr><td class="ar-name">${name}</td><td>${code ? money(row.spend) : "—"}</td><td>${code ? number(row.meta) : "—"}</td><td>${leadsCell(row)}</td><td>${code ? captureCell(row) : "—"}</td><td>${number(row.booked)}</td><td>${number(row.visits)}</td><td>${number(row.registered)}</td><td>${code ? per(row.spend, row.leads) : "—"}</td><td>${code ? per(row.spend, row.booked) : "—"}</td><td>${perf ? qualityBadge(perf) : "—"}</td></tr>`;
    }).join("");
    return `<article class="card ar-card"><div class="ar-card-head"><div><h3>By ad code</h3><p class="ar-muted">Each ad's tracking code is read from the prospect's first WhatsApp message. Quality score uses all outcomes for the ad, including these.</p></div></div><div class="table-wrap"><table class="ar-table"><thead><tr><th>Ad</th><th>Spend</th><th>Meta conv.</th><th>New leads</th><th>App vs Meta</th><th>RDV</th><th>Visits</th><th>Registered</th><th>Cost / lead</th><th>Cost / RDV</th><th>Quality</th></tr></thead><tbody>${body || `<tr><td colspan="11" class="ar-muted">No ad activity in this period.</td></tr>`}</tbody></table></div></article>`;
  }

  function agentCard(agg) {
    const closing = new Map(performanceRows("agent").map((row) => [row.targetId, row]));
    const agents = AR.data.agents.filter((agent) => agent.active || agent.hasKey || agg.byAgent.has(agent.id))
      .sort((a, b) => chats(agg.byAgent.get(b.id) || blank()) - chats(agg.byAgent.get(a.id) || blank()) || a.name.localeCompare(b.name));
    const body = agents.map((agent) => {
      const row = agg.byAgent.get(agent.id) || blank();
      const health = appHealth(agent);
      const snap = agent.snapshot;
      const perf = closing.get(agent.id);
      const reply = firstReply(row);
      return `<tr><td class="ar-name"><strong>${esc(agent.name)}</strong>${agent.active ? "" : " <small class=\"ar-inline\">inactive</small>"}
        <span class="ar-health" title="${esc(health.detail)}"><span class="int-dot ${health.key === "off" ? "" : `is-${health.key}`}" aria-hidden="true"></span>${esc(health.label)}</span><small>${agent.lastReportAt ? `report ${esc(ago(agent.lastReportAt))}${agent.app ? ` · v${esc(agent.app)}` : ""}` : esc(health.detail)}</small></td>
        <td>${number(row.meta)}</td><td>${leadsCell(row)}</td><td>${captureCell(row)}</td>
        <td>${minutesText(reply)}${row.firstResponseCount ? `<small>${pct(row.firstResponseWithin15, row.firstResponseCount)} ≤ 15 min</small>` : ""}</td>
        <td>${number(row.attempts)}<small>${number(row.reached)} reached</small></td><td>${number(row.booked)}</td><td>${number(row.visits)}${row.noShows ? `<small>${number(row.noShows)} no-show</small>` : ""}</td><td>${number(row.registered)}</td>
        <td>${snap ? `${number(snap.openLeads)} open<small>${number(snap.awaitingFirstContact)} not contacted</small><small>${number(snap.overdueCallbacks)} late callback${snap.overdueCallbacks === 1 ? "" : "s"}</small>` : "—"}</td>
        <td>${perf ? agentClosingBadge(perf) : "—"}</td></tr>`;
    }).join("");
    return `<article class="card ar-card"><div class="ar-card-head"><div><h3>By agent</h3><p class="ar-muted">Meta conversations are those of the ad sets assigned to the agent (each agent has her own WhatsApp number). First reply counts working hours only (11:00–20:00). "Right now" is the agent's live to-do list.</p></div></div><div class="table-wrap"><table class="ar-table"><thead><tr><th>Agent · laptop app</th><th>Meta conv.</th><th>New leads</th><th>App vs Meta</th><th>First reply</th><th>Calls logged</th><th>RDV</th><th>Visits</th><th>Registered</th><th>Right now</th><th>Closing score</th></tr></thead><tbody>${body || `<tr><td colspan="11" class="ar-muted">No agents yet.</td></tr>`}</tbody></table></div></article>`;
  }

  // ---------- "Call now" ranking (today) ----------
  // When a new WhatsApp prospect arrives, the laptop app shows a "call now" window; each
  // laptop sends its agents' answers (counts only). Ranked by the SHARE of new prospects
  // called at once, not by their number: agents do not receive the same number of prospects.
  // Same rule as the laptop app (agent-app/lib/alert.js rankingOf): equal shares, the one
  // who called more of them at once is ahead.
  function callNowRows(agents, today) {
    const rows = agents.filter((agent) => agent.active && agent.callNow && agent.callNow.day === today).map((agent) => {
      const c = agent.callNow;
      const count = (value) => Math.max(0, Math.floor(Number(value) || 0));
      return { name: agent.name, now: count(c.now), later: count(c.later), closed: count(c.closed), missed: count(c.missed), streak: count(c.streak), best: count(c.best), total: count(c.now) + count(c.later) + count(c.closed), at: c.at || "" };
    });
    const ahead = (a, b) => a.now * b.total > b.now * a.total || (a.now * b.total === b.now * a.total && a.now > b.now);
    const ranked = rows.filter((row) => row.total > 0);
    ranked.forEach((row) => {
      row.rank = 1 + ranked.filter((other) => other !== row && ahead(other, row)).length;
      // How many more prospects in a row she must call at once to be first (alone or shared).
      row.toFirst = row.rank === 1 ? 0 : null;
      for (let calls = 1; row.toFirst === null && calls <= 200; calls += 1) {
        if (!ranked.some((other) => other !== row && ahead(other, { now: row.now + calls, total: row.total + calls }))) row.toFirst = calls;
      }
    });
    ranked.sort((a, b) => a.rank - b.rank || b.now - a.now || a.name.localeCompare(b.name));
    return { ranked, waiting: rows.filter((row) => row.total === 0) };
  }
  function callNowCard() {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca" }).format(new Date());
    const { ranked, waiting } = callNowRows(AR.data.agents, today);
    const ever = AR.data.agents.some((agent) => agent.callNow);
    const body = ranked.map((row) => {
      const share = Math.round((row.now / row.total) * 100);
      const first = row.rank === 1 ? "In first place" : row.toFirst ? `${row.toFirst} more in a row` : "Out of reach today";
      return `<tr><td class="ar-rank">${row.rank}</td><td class="ar-name"><strong>${esc(row.name)}</strong></td>
        <td><span class="ar-rate"><span class="ar-rate-bar" aria-hidden="true"><i style="width:${share}%"></i></span><strong>${share}%</strong></span><small>${number(row.now)} of ${number(row.total)} prospect${row.total === 1 ? "" : "s"}</small></td>
        <td>${number(row.later)}</td><td>${number(row.closed)}</td><td>${number(row.missed)}</td>
        <td>×${number(row.streak)}<small>best ×${number(row.best)}</small></td><td>${esc(first)}</td><td>${row.at ? esc(ago(row.at)) : "—"}</td></tr>`;
    }).join("") + waiting.map((row) => `<tr><td class="ar-rank">—</td><td class="ar-name"><strong>${esc(row.name)}</strong></td><td colspan="2" class="ar-muted">No answer yet today</td><td>0</td><td>${number(row.missed)}</td><td>×${number(row.streak)}<small>best ×${number(row.best)}</small></td><td>—</td><td>${row.at ? esc(ago(row.at)) : "—"}</td></tr>`).join("");
    const empty = ever ? "No agent has answered a \"call now\" window today yet." : "No data yet: the agents' laptops send it once they run the app version that has the \"call now\" window.";
    return `<article class="card ar-card"><div class="ar-card-head"><div><h3>"Call now" ranking · today</h3><p class="ar-muted">When a new WhatsApp prospect arrives, the laptop app shows a "call now" window. Agents are ranked by the share of their new prospects they called at once (their first answer to the window), not by the number: they do not receive the same number of prospects. Equal shares: the one who called more of them at once is ahead. A window left unanswered counts neither for nor against. The agents see the same ranking in their app.</p></div></div><div class="table-wrap"><table class="ar-table"><thead><tr><th>#</th><th>Agent</th><th>Called at once</th><th>Put off ("Dans 5 min")</th><th>Closed</th><th>Unanswered windows</th><th>Series of "now"</th><th>To reach 1st place</th><th>Updated</th></tr></thead><tbody>${body || `<tr><td colspan="9" class="ar-muted">${empty}</td></tr>`}</tbody></table></div></article>`;
  }

  function lostCard(agg) {
    const t = agg.total;
    const max = Math.max(1, ...agg.lost.map(([, count]) => count));
    const totalLost = agg.lost.reduce((sum, [, count]) => sum + count, 0);
    const bars = agg.lost.map(([reason, count]) => `<li title="${esc(`${reason}: ${count} (${pct(count, totalLost)})`)}"><span class="ar-bar-label">${esc(reason)}</span><span class="ar-bar-track"><span class="ar-bar" style="width:${Math.max(2, (count / max) * 100).toFixed(1)}%"></span><span class="ar-bar-value">${number(count)}</span></span></li>`).join("");
    const statuses = [["Not interested", t.notInterested], ["Other city", t.otherCity], ["Wrong number", t.wrongNumber], ["Not qualified", t.notQualified]];
    return `<article class="card ar-card"><div class="ar-card-head"><div><h3>Why leads were lost</h3><p class="ar-muted">Reasons the agents picked, most common first.</p></div></div>${bars ? `<ul class="ar-bars">${bars}</ul>` : `<p class="ar-muted">No lost reason recorded in this period.</p>`}<p class="ar-statuses">${statuses.map(([label, value]) => `<span>${esc(label)} <strong>${number(value)}</strong></span>`).join("")}</p></article>`;
  }

  function keysCard() {
    const agents = AR.data.agents.filter((agent) => agent.active || agent.hasKey);
    const fresh = AR.newKey;
    const freshAgent = fresh && AR.data.agents.find((agent) => agent.id === fresh.agentId);
    const reveal = fresh ? `<div class="ar-newkey" role="status"><p><strong>Key for ${esc(freshAgent?.name || "agent")}</strong>. Copy it now: it is shown only once.</p><code class="ar-keytext">${esc(fresh.key)}</code><div class="ar-key-actions"><button class="button primary" type="button" data-ar-copy>Copy key</button><button class="button secondary" type="button" data-ar-key-hide>Done</button></div><p class="ar-muted">In the app on ${esc(freshAgent?.name || "the agent")}'s laptop, paste the CRM address <code>${esc(window.location.origin)}</code> and this key.</p></div>` : "";
    const rows = agents.map((agent) => `<li><div><strong>${esc(agent.name)}</strong><small>${agent.hasKey ? `Key active since ${esc(shortDate(agent.keyCreatedAt))}${agent.lastReportAt ? ` · last report ${esc(ago(agent.lastReportAt))}` : " · no report yet"}` : "No key"}</small></div><div class="ar-key-actions"><a class="button secondary" href="/api/agent-reports/data?agentId=${encodeURIComponent(agent.id)}&format=csv" title="Every prospect her laptops sent, for Excel">Prospects (Excel)</a><a class="button secondary" href="/api/agent-reports/data?agentId=${encodeURIComponent(agent.id)}&format=json" title="Backup to import in CMCG Agent (⚙ → Importer une sauvegarde) on a new PC">Backup (.json)</a>${agent.hasKey ? `<button class="button secondary" type="button" data-ar-key-new="${esc(agent.id)}" data-replace="1">Replace key</button><button class="button secondary danger-text" type="button" data-ar-key-revoke="${esc(agent.id)}">Revoke</button>` : `<button class="button primary" type="button" data-ar-key-new="${esc(agent.id)}">Create key</button>`}</div></li>`).join("");
    return `<article class="card ar-card"><div class="ar-card-head"><div><h3>Laptop app keys</h3><p class="ar-muted">One key per agent laptop. Revoke it if a laptop is lost or changes hands: a new key on a new PC brings her prospects back automatically. Prospects (Excel) and Backup (.json) download what her laptops sent (updated every 10 minutes).</p></div></div>${reveal}<ul class="ar-keys">${rows || `<li class="ar-muted">Add agents first (Agents tab).</li>`}</ul></article>`;
  }

  // ---------- Daily chart (inline SVG, one axis) ----------
  function niceMax(value) {
    if (value <= 4) return 4;
    const magnitude = 10 ** Math.floor(Math.log10(value));
    const step = [1, 2, 2.5, 5, 10].find((factor) => factor * magnitude >= value / 4) * magnitude;
    return Math.ceil(value / step) * step;
  }
  function columnPath(x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height);
    return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
  }
  function drawChart() {
    const host = root()?.querySelector("[data-ar-chart-host]");
    if (!host || !AR.chart) return;
    const days = AR.chart.days;
    host.querySelector("svg")?.remove();
    if (!days.length) return;
    const width = Math.max(320, host.clientWidth || 760);
    const height = 210;
    const pad = { left: 38, right: 10, top: 12, bottom: 26 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;
    const top = niceMax(Math.max(1, ...days.map((row) => Math.max(chats(row), row.meta))));
    const band = plotW / days.length;
    const barW = Math.max(1, Math.min(24, band - 2));
    const y = (value) => pad.top + plotH - (value / top) * plotH;
    const cx = (index) => pad.left + band * index + band / 2;
    const ticks = [0, top / 2, top];
    const labelEvery = Math.max(1, Math.ceil(days.length / Math.max(2, Math.floor(plotW / 56))));
    const parts = [];
    ticks.forEach((tick) => {
      parts.push(`<line x1="${pad.left}" x2="${width - pad.right}" y1="${y(tick)}" y2="${y(tick)}" class="ar-grid-line"/>`);
      parts.push(`<text x="${pad.left - 6}" y="${y(tick) + 4}" text-anchor="end" class="ar-axis">${number(tick)}</text>`);
    });
    days.forEach((row, index) => {
      const value = chats(row);
      if (value > 0) parts.push(`<path class="ar-col" d="${columnPath(cx(index) - barW / 2, y(value), barW, pad.top + plotH - y(value), 4)}"/>`);
      if (index % labelEvery === 0) parts.push(`<text x="${cx(index)}" y="${height - 8}" text-anchor="middle" class="ar-axis">${dayLabel(row.day)}</text>`);
    });
    // Meta line, broken where there is no Meta data for the day.
    let segment = [];
    const segments = [];
    days.forEach((row, index) => { if (row.hasMeta) segment.push(`${cx(index)},${y(row.meta)}`); else if (segment.length) { segments.push(segment); segment = []; } });
    if (segment.length) segments.push(segment);
    segments.forEach((points) => { if (points.length > 1) parts.push(`<polyline class="ar-line" points="${points.join(" ")}"/>`); });
    if (days.length <= 45) days.forEach((row, index) => { if (row.hasMeta) parts.push(`<circle class="ar-dot" cx="${cx(index)}" cy="${y(row.meta)}" r="4"/>`); });
    parts.push(`<line class="ar-cross" x1="0" x2="0" y1="${pad.top}" y2="${pad.top + plotH}" visibility="hidden"/>`);
    const svg = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" style="width:${width}px;height:${height}px" viewBox="0 0 ${width} ${height}" tabindex="0" role="img" aria-label="Daily WhatsApp chats in the app compared with Meta conversations. Use the arrow keys to read each day, or open the table below.">${parts.join("")}</svg>`, "image/svg+xml").documentElement;
    host.prepend(document.importNode(svg, true));
    AR.geometry = { band, padLeft: pad.left, cx, width };
    AR.focus = -1;
  }

  function showTip(index) {
    const host = root()?.querySelector("[data-ar-chart-host]");
    const tip = host?.querySelector(".ar-tip");
    const svg = host?.querySelector("svg");
    if (!tip || !svg || !AR.chart || index < 0 || index >= AR.chart.days.length) return;
    const row = AR.chart.days[index];
    const x = AR.geometry.cx(index);
    const cross = svg.querySelector(".ar-cross");
    cross.setAttribute("x1", x); cross.setAttribute("x2", x); cross.setAttribute("visibility", "visible");
    tip.replaceChildren();
    const title = document.createElement("strong");
    title.textContent = row.day;
    tip.append(title);
    [["Chats in the app", chats(row), "bar"], ["Meta conversations", row.hasMeta ? row.meta : "—", "line"], ["New leads", row.leads], ["RDV booked", row.booked], ["Visits", row.visits], ["Registered", row.registered]].forEach(([label, value, key]) => {
      const line = document.createElement("div");
      if (key) { const swatch = document.createElement("i"); swatch.className = key === "bar" ? "ar-key-bar" : "ar-key-line"; line.append(swatch); }
      const strong = document.createElement("b");
      strong.textContent = typeof value === "number" ? number(value) : value;
      const text = document.createElement("span");
      text.textContent = ` ${label}`;
      line.append(strong, text);
      tip.append(line);
    });
    tip.hidden = false;
    const flip = x + 12 + tip.offsetWidth > AR.geometry.width; // keep it inside the card
    tip.style.left = `${flip ? Math.max(0, x - tip.offsetWidth - 12) : x + 12}px`;
  }
  function hideTip() {
    const host = root()?.querySelector("[data-ar-chart-host]");
    host?.querySelector(".ar-tip")?.setAttribute("hidden", "");
    host?.querySelector(".ar-cross")?.setAttribute("visibility", "hidden");
  }

  // ---------- Events ----------
  async function createKey(agentId, replace) {
    const agent = AR.data?.agents.find((item) => item.id === agentId);
    if (replace && !window.confirm(`Replace ${agent?.name || "this agent"}'s key? The app on her current laptop will stop sending reports until the new key is pasted.`)) return;
    try {
      const result = await api("/api/agent-app-keys", { method: "POST", body: JSON.stringify({ agentId }) });
      AR.newKey = { agentId: result.agentId, key: result.key };
      toast("Key created: copy it now");
    } catch (error) { toast(error.message, "error"); }
    await load();
  }
  async function revokeKey(agentId) {
    const agent = AR.data?.agents.find((item) => item.id === agentId);
    if (!window.confirm(`Revoke ${agent?.name || "this agent"}'s key? Her laptop app will stop sending reports. Data already received stays.`)) return;
    try {
      await api(`/api/agent-app-keys/${encodeURIComponent(agentId)}`, { method: "DELETE" });
      if (AR.newKey?.agentId === agentId) AR.newKey = null;
      toast("Key revoked");
    } catch (error) { toast(error.message, "error"); }
    await load();
  }

  document.addEventListener("click", async (event) => {
    if (event.target.closest(".tab[data-tab='agentReports'], [data-tab-link='agentReports']")) { load(); return; }
    const el = event.target.closest("#agentReportsRoot [data-ar-refresh], #agentReportsRoot [data-ar-key-new], #agentReportsRoot [data-ar-key-revoke], #agentReportsRoot [data-ar-copy], #agentReportsRoot [data-ar-key-hide]");
    if (!el) return;
    if (el.matches("[data-ar-refresh]")) { load(); return; }
    if (el.matches("[data-ar-key-hide]")) { AR.newKey = null; render(); return; }
    if (el.matches("[data-ar-copy]")) {
      try { await navigator.clipboard.writeText(AR.newKey?.key || ""); toast("Copied ✓"); } catch { toast("Select the key and copy it with Ctrl+C", "error"); }
      return;
    }
    el.disabled = true;
    if (el.matches("[data-ar-key-new]")) await createKey(el.dataset.arKeyNew, el.dataset.replace === "1");
    else if (el.matches("[data-ar-key-revoke]")) await revokeKey(el.dataset.arKeyRevoke);
  });

  // The global reporting period scopes this page too.
  document.addEventListener("change", (event) => {
    if (!["periodPreset", "periodFrom", "periodTo"].includes(event.target.id)) return;
    if (document.getElementById("agentReports")?.classList.contains("active")) setTimeout(load, 0);
  });

  document.addEventListener("pointermove", (event) => {
    const svg = event.target.closest?.("#agentReportsRoot [data-ar-chart-host] svg");
    if (!svg || !AR.geometry) return;
    const box = svg.getBoundingClientRect();
    const index = Math.floor((event.clientX - box.left - AR.geometry.padLeft) / AR.geometry.band);
    if (index >= 0 && index < AR.chart.days.length) showTip(index); else hideTip();
  });
  document.addEventListener("pointerout", (event) => {
    if (event.target.closest?.("#agentReportsRoot [data-ar-chart-host] svg") && !event.relatedTarget?.closest?.("#agentReportsRoot [data-ar-chart-host] svg")) hideTip();
  });
  document.addEventListener("keydown", (event) => {
    if (!event.target.closest?.("#agentReportsRoot [data-ar-chart-host] svg") || !AR.chart) return;
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const last = AR.chart.days.length - 1;
    AR.focus = AR.focus < 0 ? last : Math.min(last, Math.max(0, AR.focus + (event.key === "ArrowRight" ? 1 : -1)));
    showTip(AR.focus);
  });
  document.addEventListener("focusout", (event) => { if (event.target.closest?.("#agentReportsRoot [data-ar-chart-host] svg")) { AR.focus = -1; hideTip(); } });

  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (AR.data && document.getElementById("agentReports")?.classList.contains("active")) drawChart(); }, 150);
  });

  // Open directly on #view=agentReports.
  const waitForState = setInterval(() => {
    if (typeof state !== "undefined" && state) {
      clearInterval(waitForState);
      if (document.getElementById("agentReports")?.classList.contains("active")) load();
    }
  }, 500);
})();
