// Meta (Facebook / Instagram) leads are handed out automatically only from the
// start time (default 10:30 IST, override with META_ASSIGN_START=HH:MM).
// Before that they wait, unassigned, and are handed out once the window opens.
const isMetaLead = (lead) =>
  ['facebook', 'instagram'].includes(String((lead && lead.source) || '').trim().toLowerCase());

const startMinutes = () => {
  const raw = String(process.env.META_ASSIGN_START || '10:30');
  const m = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return 10 * 60 + 30;
  return Number(m[1]) * 60 + Number(m[2]);
};

const istMinutes = (now = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === 'hour').value);
  const m = Number(parts.find((p) => p.type === 'minute').value);
  return h * 60 + m;
};

const metaAssignmentOpen = (now = new Date()) => istMinutes(now) >= startMinutes();

// Non-Meta leads are never held; Meta leads only once the window is open.
const canAutoAssign = (lead, now = new Date()) => !isMetaLead(lead) || metaAssignmentOpen(now);

module.exports = { isMetaLead, metaAssignmentOpen, canAutoAssign };
