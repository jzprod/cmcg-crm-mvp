"use strict";
// Detailed sync to the CRM: every prospect of this laptop (all fields, history,
// notes, first message) with its reminders and RDV, copied into the CRM's own
// tables. Sent every 10 minutes, only what changed since the last successful sync
// (the first sync sends everything), in batches the CRM accepts: at most 150
// prospects, 5000 reminders/RDV and about 4 MB per request. Prospects removed here
// (an import undone) are listed so the CRM removes its copies too.
const BATCH = 150;
const MAX_ROWS = 5000;
const MAX_BYTES = 4 * 1024 * 1024;

// When a prospect last changed: edited (updatedAt), or in touch again without an edit (movedAt:
// a message from her, her discussion opened, a call started).
const stamp = (lead) => { const edited = String(lead.updatedAt || lead.createdAt || ""); const moved = String(lead.movedAt || ""); return moved > edited ? moved : edited; };
function changedSince(state, since = "") {
  return (state.crmLeads || [])
    .filter((lead) => lead.desk && !lead.demo && (!since || stamp(lead) > since))
    .sort((a, b) => stamp(a).localeCompare(stamp(b)));
}
// The words of her unread messages stay on this PC: the CRM gets their number and the hour.
const forCrm = (lead) => (lead.inbox ? { ...lead, inbox: { count: lead.inbox.count, at: lead.inbox.at } } : lead);
function removedSince(state, since = "") {
  return (Array.isArray(state.deskRemoved) ? state.deskRemoved : [])
    .filter((item) => item && item.id && (!since || String(item.at || "") > since))
    .map((item) => String(item.id));
}
const byLead = (rows) => {
  const map = new Map();
  (rows || []).forEach((row) => { if (!map.has(row.leadId)) map.set(row.leadId, []); map.get(row.leadId).push(row); });
  return map;
};

// A change to a reminder or an RDV always touches its prospect (desk.js), so the
// prospects that changed carry everything that changed.
function batches(state, { since = "", size = BATCH, maxRows = MAX_ROWS, maxBytes = MAX_BYTES } = {}) {
  const tasksOf = byLead(state.deskTasks);
  const apptsOf = byLead(state.deskAppointments);
  const parts = [];
  let part = null;
  changedSince(state, since).map(forCrm).forEach((lead) => {
    const tasks = tasksOf.get(lead.id) || [];
    const appointments = apptsOf.get(lead.id) || [];
    const bytes = Buffer.byteLength(JSON.stringify([lead, tasks, appointments]));
    const full = part && (part.leads.length >= size || part.bytes + bytes > maxBytes
      || part.tasks.length + tasks.length > maxRows || part.appointments.length + appointments.length > maxRows);
    if (!part || full) { part = { leads: [], tasks: [], appointments: [], bytes: 0 }; parts.push(part); }
    part.leads.push(lead);
    part.tasks.push(...tasks);
    part.appointments.push(...appointments);
    part.bytes += bytes;
  });
  const removed = removedSince(state, since);
  for (let start = 0; start < removed.length; start += maxRows) {
    const ids = removed.slice(start, start + maxRows);
    if (start === 0 && parts.length) parts[0].removed = ids;
    else parts.push({ leads: [], tasks: [], appointments: [], bytes: 0, removed: ids });
  }
  return parts.map(({ bytes, ...rest }) => rest);
}

module.exports = { BATCH, MAX_ROWS, MAX_BYTES, changedSince, removedSince, batches };
