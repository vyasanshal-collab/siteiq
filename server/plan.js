// Planning calculations: working days, straight-line baseline, targets, progress, manpower and material per activity.
// Days are 'YYYY-MM-DD' strings (IST calendar days). Weeks run Monday to Sunday.
const { round } = require('./util');

const DAY = 86400000;
const toN = s => Math.round(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / DAY);
const toS = n => new Date(n * DAY).toISOString().slice(0, 10);
const addDays = (s, k) => toS(toN(s) + k);
const monIdx = n => (((n + 3) % 7) + 7) % 7; // 0 = Monday … 6 = Sunday (1970-01-01 was a Thursday)
const validDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && toS(toN(s)) === s;

function pattern(p) { return /^[01]{7}$/.test(p || '') && p.includes('1') ? p : '1111110'; }
function isWorkDay(s, pat) { return pattern(pat)[monIdx(toN(s))] === '1'; }

// Working days from a to b, both included (0 if b < a).
function workDays(a, b, pat) {
  pat = pattern(pat);
  let x = toN(a); const y = toN(b);
  if (y < x) return 0;
  const perWeek = [...pat].filter(c => c === '1').length;
  let n = 0;
  while (x <= y && monIdx(x) !== 0) { if (pat[monIdx(x)] === '1') n++; x++; }
  const weeks = Math.floor((y - x + 1) / 7); n += weeks * perWeek; x += weeks * 7;
  while (x <= y) { if (pat[monIdx(x)] === '1') n++; x++; }
  return n;
}

function periodRange(period, day) {
  if (period === 'week') { const from = addDays(day, -monIdx(toN(day))); return { from, to: addDays(from, 6) }; }
  if (period === 'month') {
    const from = day.slice(0, 8) + '01';
    const next = toS(toN(from) + 32).slice(0, 8) + '01';
    return { from, to: addDays(next, -1) };
  }
  return { from: day, to: day };
}

// Planned quantity done by the end of `day`, assuming steady output on working days between start and finish.
function baselineCum(a, day, pat) {
  if (!(a.planned_qty > 0) || !a.start_day || !a.finish_day) return null;
  if (day < a.start_day) return 0;
  if (day >= a.finish_day) return a.planned_qty;
  const total = workDays(a.start_day, a.finish_day, pat);
  if (!total) return a.planned_qty;
  return a.planned_qty * workDays(a.start_day, day, pat) / total;
}

function baselineBetween(a, from, to, pat) {
  const end = baselineCum(a, to, pat); if (end == null) return null;
  return end - baselineCum(a, addDays(from, -1), pat);
}

// Target for a period. A target set for a week or month wins over the baseline; a day's target comes from its week.
function target(db, a, period, range, pat) {
  const t = db.prepare('SELECT qty FROM targets WHERE activity_id = ? AND period = ? AND start_day = ?');
  if (period === 'week' || period === 'month') {
    const set = t.get(a.id, period, range.from);
    if (set) return { qty: set.qty, source: 'set' };
    const b = baselineBetween(a, range.from, range.to, pat);
    return b == null ? { qty: null, source: 'none' } : { qty: b, source: 'plan' };
  }
  // Day
  if (!isWorkDay(range.from, pat)) return { qty: 0, source: 'off' };
  const wk = periodRange('week', range.from);
  const set = t.get(a.id, 'week', wk.from);
  if (set) { const wd = workDays(wk.from, wk.to, pat); return { qty: wd ? set.qty / wd : 0, source: 'set' }; }
  const b = baselineBetween(a, range.from, range.to, pat);
  return b == null ? { qty: null, source: 'none' } : { qty: b, source: 'plan' };
}

function sumProgress(db, actId, from, to) {
  return db.prepare('SELECT COALESCE(SUM(qty),0) AS q FROM progress WHERE activity_id = ? AND day BETWEEN ? AND ?').get(actId, from, to).q;
}

// Status at a point in time: compare work done with the baseline.
function status(a, done, planned, asOf) {
  if (a.planned_qty > 0 && done >= a.planned_qty - 1e-9) return 'done';
  if (planned == null) return 'no_plan';
  if (asOf < a.start_day && done <= 0) return 'not_started';
  const gap = (done - planned) / a.planned_qty * 100;
  if (gap < -10) return 'critical';
  if (gap < -2) return 'behind';
  if (gap > 2) return 'ahead';
  return 'on_track';
}

function manpower(db, actId, from, to) {
  return db.prepare(`SELECT d.trade, d.gang_id, COALESCE(v.name, 'Own staff') AS vendor, SUM(d.workers) AS man_days
    FROM deployment d LEFT JOIN gangs g ON g.id = d.gang_id AND d.gang_id <> 0 LEFT JOIN vendors v ON v.id = g.vendor_id
    WHERE d.activity_id = ? AND d.day BETWEEN ? AND ? GROUP BY d.gang_id, d.trade ORDER BY man_days DESC`).all(actId, from, to)
    .map(x => ({ ...x, man_days: round(x.man_days, 2) }));
}

function materials(db, actId, from, to, achieved) {
  const issued = db.prepare(`SELECT i.id AS item_id, i.name, i.unit, SUM(x.qty) AS issued FROM issues x JOIN items i ON i.id = x.item_id
    WHERE x.activity_id = ? AND x.day BETWEEN ? AND ? GROUP BY i.id`).all(actId, from, to);
  const norms = db.prepare(`SELECT n.item_id, n.norm, i.name, i.unit FROM activity_norms n JOIN items i ON i.id = n.item_id WHERE n.activity_id = ?`).all(actId);
  const rows = new Map();
  norms.forEach(n => rows.set(n.item_id, { item: n.name, unit: n.unit, norm: n.norm, issued: 0, theoretical: round(n.norm * achieved, 3) }));
  issued.forEach(x => { const r = rows.get(x.item_id) || { item: x.name, unit: x.unit, norm: null, issued: 0, theoretical: null }; r.issued = round(x.issued, 3); rows.set(x.item_id, r); });
  return [...rows.values()].map(r => ({ ...r, variance_pct: r.theoretical ? round((r.issued - r.theoretical) / r.theoretical * 100, 1) : null }));
}

// One activity's figures for a period.
function activityRow(db, a, period, range, today, pat, detail) {
  const asOf = range.to < today ? range.to : today;
  const achieved = sumProgress(db, a.id, range.from, range.to);
  const done = (a.opening_qty || 0) + sumProgress(db, a.id, '0000-00-00', asOf);
  const planned = baselineCum(a, asOf, pat);
  const t = target(db, a, period, range, pat);
  const md = db.prepare('SELECT COALESCE(SUM(workers),0) AS n FROM deployment WHERE activity_id = ? AND day BETWEEN ? AND ?').get(a.id, range.from, range.to).n;
  const remaining = Math.max((a.planned_qty || 0) - done, 0);
  const daysLeft = a.finish_day ? workDays(today > a.start_day ? addDays(today, 1) : a.start_day, a.finish_day, pat) : null;
  // Recent pace: work done over the last 14 calendar days, per working day.
  const from14 = addDays(today, -13);
  const recent = sumProgress(db, a.id, from14, today), recentDays = workDays(a.start_day && a.start_day > from14 ? a.start_day : from14, today, pat);
  const pace = recentDays ? recent / recentDays : 0;
  let forecast = null;
  if (a.planned_qty > 0 && remaining <= 0) forecast = 'done';
  else if (pace > 0 && remaining > 0) { let need = Math.ceil(remaining / pace), d = today; let guard = 0; while (need > 0 && guard++ < 3700) { d = addDays(d, 1); if (isWorkDay(d, pat)) need--; } forecast = guard < 3700 ? d : null; }
  const row = {
    id: a.id, grp: a.grp || '', name: a.name, unit: a.unit, boq_ref: a.boq_ref, dar_code: a.dar_code || '',
    planned_qty: a.planned_qty || 0, start_day: a.start_day, finish_day: a.finish_day,
    target: t.qty == null ? null : round(t.qty, 3), target_source: t.source,
    achieved: round(achieved, 3), achievement_pct: t.qty > 0 ? round(achieved / t.qty * 100, 0) : null,
    done: round(done, 3), done_pct: a.planned_qty > 0 ? round(done / a.planned_qty * 100, 1) : null,
    planned_to_date: planned == null ? null : round(planned, 3), planned_pct: planned == null ? null : round(planned / a.planned_qty * 100, 1),
    status: status(a, done, planned, asOf),
    man_days: round(md, 2), output_per_man_day: md > 0 ? round(achieved / md, 3) : null,
    required_per_day: daysLeft ? round(remaining / daysLeft, 3) : null, pace_per_day: round(pace, 3), forecast_finish: forecast,
  };
  if (a.rate != null) { row.rate = a.rate; row.value = round(achieved * a.rate, 2); }
  if (detail) { row.manpower = manpower(db, a.id, range.from, range.to); row.materials = materials(db, a.id, range.from, range.to, achieved); }
  return row;
}

// Does the activity belong in this period's report? Planned in the window, or worked on in it.
function inPeriod(db, a, range) {
  if (a.start_day && a.finish_day && a.start_day <= range.to && a.finish_day >= range.from) return true;
  if (!a.start_day && !a.finish_day) return true;
  return !!db.prepare('SELECT 1 FROM progress WHERE activity_id = ? AND day BETWEEN ? AND ? LIMIT 1').get(a.id, range.from, range.to)
    || !!db.prepare('SELECT 1 FROM targets WHERE activity_id = ? AND ((period = ? AND start_day = ?)) LIMIT 1').get(a.id, 'week', range.from);
}

function recompute(db, actId) {
  db.prepare('UPDATE activities SET done_qty = ROUND(COALESCE(opening_qty,0) + (SELECT COALESCE(SUM(qty),0) FROM progress WHERE activity_id = ?), 3) WHERE id = ?').run(actId, actId);
}

module.exports = { toN, toS, addDays, monIdx, validDay, pattern, isWorkDay, workDays, periodRange, baselineCum, target, activityRow, inPeriod, recompute, status };
