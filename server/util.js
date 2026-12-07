const IST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });

/** Calendar date (YYYY-MM-DD) in India time. */
function istDay(d = new Date()) { return IST.format(d); }

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code || 'error'; }
}
const bad = (msg, code = 'invalid') => new HttpError(400, msg, code);
const forbidden = (msg = 'You do not have access to this.') => new HttpError(403, msg, 'forbidden');
const notFound = (msg = 'Not found.') => new HttpError(404, msg, 'not_found');

function posNum(v, label, { max = 1e9, allowZero = false } = {}) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0) || n > max) throw bad(`${label} must be a number${allowZero ? '' : ' above 0'}.`);
  return Math.round(n * 1000) / 1000;
}
function str(v, label, { max = 200, required = true } = {}) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw bad(`${label} is required.`);
  if (s.length > max) throw bad(`${label} is too long (max ${max} characters).`);
  return s;
}
function intId(v, label) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad(`${label} is missing or invalid.`);
  return n;
}
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** Distance in metres between two lat/lng points. */
function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000, toR = x => x * Math.PI / 180;
  const dLat = toR(lat2 - lat1), dLng = toR(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

module.exports = { istDay, HttpError, bad, forbidden, notFound, posNum, str, intId, round, haversine };
