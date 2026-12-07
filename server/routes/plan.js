// Construction planning: activity plan, daily progress (DPR), manpower deployed, targets and reports.
// Admins, project managers and site engineers work on it. Clients get a read-only view of progress
// (no rates, values, material, vendor names, remarks or who entered what). Storekeepers and labour suppliers are refused.
const { bad, notFound, forbidden, str, intId, istDay, round } = require('../util');
const P = require('../plan');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const ENTRY_DAYS_BACK = 3; // site engineers may enter or correct progress up to 3 days back; admins and project managers any past day
const ANY_DAY = new Set(['admin', 'pm']);

// What a client may see of an activity row.
function forClient(x) {
  const { rate, value, materials, ...rest } = x;
  if (rest.manpower) {
    const byTrade = new Map();
    rest.manpower.forEach(m => byTrade.set(m.trade, round((byTrade.get(m.trade) || 0) + m.man_days, 2)));
    rest.manpower = [...byTrade].map(([trade, man_days]) => ({ trade, man_days }));
  }
  return rest;
}

module.exports = (r, ctx) => {
  const { db, auth, audit } = ctx;
  const viewers = auth.requireRole('admin', 'pm', 'engineer', 'client');
  const managers = auth.requireRole('admin', 'pm', 'engineer');
  const planners = auth.requireRole('admin', 'pm');
  const isClient = req => req.user.role === 'client';

  const siteOf = req => {
    const s = auth.assertSite(req, req.params.siteId);
    const site = db.prepare('SELECT id, name, work_days FROM sites WHERE id = ?').get(s);
    if (!site) throw notFound('Site not found.');
    return site;
  };
  const periodOf = q => {
    const period = ['day', 'week', 'month'].includes(q.period) ? q.period : 'week';
    const today = istDay();
    const date = P.validDay(q.date) ? q.date : today;
    const range = P.periodRange(period, date);
    return { period, date, today, range };
  };
  const activities = s => db.prepare('SELECT * FROM activities WHERE site_id = ? AND active = 1 ORDER BY grp, seq, id').all(s);
  const activity = (s, id) => {
    const a = db.prepare('SELECT * FROM activities WHERE id = ? AND site_id = ?').get(intId(id, 'Activity'), s);
    if (!a) throw notFound('Activity not found for this site.');
    return a;
  };
  const presentByGang = (s, day) => {
    const rows = db.prepare(`SELECT w.gang_id, COUNT(DISTINCT a.worker_id) AS n FROM attendance a JOIN workers w ON w.id = a.worker_id
      WHERE a.site_id = ? AND a.day = ? AND a.status = 'verified' AND a.review <> 'rejected' GROUP BY w.gang_id`).all(s, day);
    return new Map(rows.map(x => [x.gang_id, x.n]));
  };

  function report(site, p, detail, client = false) {
    const rows = activities(site.id).filter(a => P.inPeriod(db, a, p.range)).map(a => P.activityRow(db, a, p.period, p.range, p.today, site.work_days, detail));
    const withTarget = rows.filter(x => x.target > 0);
    const planned = rows.filter(x => x.planned_qty > 0);
    // Overall progress, weighted by planned value where every planned activity has a rate, otherwise a simple average.
    const byValue = planned.length && planned.every(x => x.rate != null);
    const w = x => (byValue ? x.planned_qty * x.rate : 1);
    const wsum = planned.reduce((t, x) => t + w(x), 0);
    const overall = wsum ? round(planned.reduce((t, x) => t + w(x) * Math.min(x.done_pct || 0, 100), 0) / wsum, 1) : null;
    const overallPlan = wsum ? round(planned.reduce((t, x) => t + w(x) * (x.planned_pct || 0), 0) / wsum, 1) : null;
    const trades = db.prepare(`SELECT trade, SUM(workers) AS man_days FROM deployment WHERE site_id = ? AND day BETWEEN ? AND ? GROUP BY trade ORDER BY man_days DESC`).all(site.id, p.range.from, p.range.to)
      .map(x => ({ trade: x.trade, man_days: round(x.man_days, 2) }));
    const summary = {
      activities: rows.length,
      with_target: withTarget.length,
      met_target: withTarget.filter(x => x.achieved >= x.target - 1e-9).length,
      behind: rows.filter(x => x.status === 'behind' || x.status === 'critical').length,
      critical: rows.filter(x => x.status === 'critical').length,
      man_days: round(rows.reduce((t, x) => t + x.man_days, 0), 2),
      overall_pct: overall, overall_planned_pct: overallPlan, weighting: byValue ? 'value' : 'equal',
      entries: db.prepare('SELECT COUNT(DISTINCT day) AS n FROM progress WHERE site_id = ? AND day BETWEEN ? AND ?').get(site.id, p.range.from, p.range.to).n,
      work_days: P.workDays(p.range.from, p.range.to, site.work_days),
      trades,
    };
    if (rows.some(x => x.value != null)) summary.value = round(rows.reduce((t, x) => t + (x.value || 0), 0), 2);
    if (client) { delete summary.value; return { period: p.period, date: p.date, today: p.today, range: p.range, work_days_pattern: P.pattern(site.work_days), summary, activities: rows.map(forClient) }; }
    return { period: p.period, date: p.date, today: p.today, range: p.range, work_days_pattern: P.pattern(site.work_days), summary, activities: rows };
  }

  // Period report: day, week or month.
  r.get('/sites/:siteId/plan', viewers, wrap((req, res) => {
    const site = siteOf(req);
    res.json(report(site, periodOf(req.query), false, isClient(req)));
  }));

  // One activity: figures for the period, cumulative planned vs actual, recent entries, targets.
  r.get('/sites/:siteId/plan/activities/:id', viewers, wrap((req, res) => {
    const site = siteOf(req), p = periodOf(req.query);
    const a = activity(site.id, req.params.id);
    const row = P.activityRow(db, a, p.period, p.range, p.today, site.work_days, true);
    // Cumulative series from start (or first entry) to the later of finish and today, at most ~120 points.
    const first = db.prepare('SELECT MIN(day) AS d FROM progress WHERE activity_id = ?').get(a.id).d;
    const from = [a.start_day, first].filter(Boolean).sort()[0] || p.today;
    const to = [a.finish_day, p.today].filter(Boolean).sort().pop();
    const span = P.toN(to) - P.toN(from) + 1;
    const step = Math.max(1, Math.ceil(span / 120));
    const daily = new Map(db.prepare('SELECT day, qty FROM progress WHERE activity_id = ? ORDER BY day').all(a.id).map(x => [x.day, x.qty]));
    const series = [];
    let cum = a.opening_qty || 0;
    for (let i = 0; i < span; i++) {
      const d = P.addDays(from, i);
      cum += daily.get(d) || 0;
      if (i % step === 0 || i === span - 1) series.push({ day: d, planned: a.planned_qty > 0 && a.start_day ? round(P.baselineCum(a, d, site.work_days), 3) : null, actual: d <= p.today ? round(cum, 3) : null });
    }
    const entries = db.prepare(`SELECT p.day, p.qty, p.remarks, u.name AS by_name, (SELECT COALESCE(SUM(workers),0) FROM deployment d WHERE d.activity_id = p.activity_id AND d.day = p.day) AS man_days
      FROM progress p JOIN users u ON u.id = p.created_by WHERE p.activity_id = ? ORDER BY p.day DESC LIMIT 60`).all(a.id);
    const wk = P.periodRange('week', p.date), mo = P.periodRange('month', p.date);
    const tq = db.prepare('SELECT qty FROM targets WHERE activity_id = ? AND period = ? AND start_day = ?');
    const base = rng => { const v = a.planned_qty > 0 && a.start_day && a.finish_day ? P.baselineCum(a, rng.to, site.work_days) - P.baselineCum(a, P.addDays(rng.from, -1), site.work_days) : null; return v == null ? null : round(v, 3); };
    const targets = {
      week: { from: wk.from, to: wk.to, set: (tq.get(a.id, 'week', wk.from) || {}).qty ?? null, plan: base(wk) },
      month: { from: mo.from, to: mo.to, set: (tq.get(a.id, 'month', mo.from) || {}).qty ?? null, plan: base(mo) },
    };
    if (isClient(req)) {
      return res.json({ period: p.period, date: p.date, today: p.today, range: p.range, activity: forClient(row), opening_qty: a.opening_qty || 0, series,
        entries: entries.map(e => ({ day: e.day, qty: e.qty, man_days: e.man_days })) });
    }
    res.json({ period: p.period, date: p.date, today: p.today, range: p.range, activity: row, opening_qty: a.opening_qty || 0, series, entries, targets });
  }));

  // Daily progress entry (DPR): activities to report on for a day, with today's attendance to suggest manpower.
  r.get('/sites/:siteId/plan/entry', managers, wrap((req, res) => {
    const site = siteOf(req), today = istDay();
    const day = P.validDay(req.query.day) ? req.query.day : today;
    if (day > today) throw bad('Progress cannot be entered for a future day.');
    const minDay = ANY_DAY.has(req.user.role) ? null : P.addDays(today, -ENTRY_DAYS_BACK);
    const present = presentByGang(site.id, day);
    const gangs = db.prepare(`SELECT g.id, g.trade, g.activity_id, v.name AS vendor FROM gangs g JOIN vendors v ON v.id = g.vendor_id WHERE g.site_id = ? AND g.active = 1 ORDER BY v.name, g.trade`).all(site.id)
      .map(g => ({ ...g, present: present.get(g.id) || 0 }));
    const prog = db.prepare('SELECT qty, remarks FROM progress WHERE activity_id = ? AND day = ?');
    const dep = db.prepare('SELECT gang_id, trade, workers FROM deployment WHERE activity_id = ? AND day = ? ORDER BY gang_id, trade');
    const range = { from: day, to: day };
    const list = activities(site.id).filter(a => {
      if (prog.get(a.id, day)) return true;
      if (a.planned_qty > 0 && (a.done_qty || 0) >= a.planned_qty) return false;   // finished
      if (a.start_day && a.start_day > P.addDays(day, 7)) return false;            // starts more than a week later
      return true;
    }).map(a => {
      const t = P.target(db, a, 'day', range, site.work_days);
      const p = prog.get(a.id, day);
      return {
        id: a.id, grp: a.grp || '', name: a.name, unit: a.unit, planned_qty: a.planned_qty || 0, done: round(a.done_qty || 0, 3),
        start_day: a.start_day, finish_day: a.finish_day,
        target: t.qty == null ? null : round(t.qty, 3), target_source: t.source,
        progress: p || null, deployment: dep.all(a.id, day),
        suggested: gangs.filter(g => g.activity_id === a.id).map(g => ({ gang_id: g.id, trade: g.trade, vendor: g.vendor, present: g.present })),
      };
    });
    res.json({ day, today, min_day: minDay, work_day: P.isWorkDay(day, site.work_days), activities: list, gangs });
  }));

  // Save one activity's progress for a day (replaces that day's entry and manpower). Works with the offline outbox.
  r.post('/sites/:siteId/plan/progress', managers, wrap((req, res) => {
    const site = siteOf(req), b = req.body, today = istDay();
    const a = activity(site.id, b.activity_id);
    const day = P.validDay(b.day) ? b.day : null;
    if (!day) throw bad('Day is missing or invalid.');
    if (day > today) throw bad('Progress cannot be entered for a future day.');
    if (!ANY_DAY.has(req.user.role) && day < P.addDays(today, -ENTRY_DAYS_BACK)) throw forbidden(`Site engineers can enter progress for the last ${ENTRY_DAYS_BACK} days only. Ask your project manager to correct older days.`);
    const qty = Number(b.qty);
    if (!Number.isFinite(qty) || Math.abs(qty) > 1e7) throw bad('Quantity done must be a number.');
    if (qty < 0 && !ANY_DAY.has(req.user.role)) throw bad('Quantity done cannot be negative.');
    const remarks = str(b.remarks == null ? '' : String(b.remarks), 'Remarks', { required: false, max: 300 });
    const dep = Array.isArray(b.deployment) ? b.deployment : [];
    if (dep.length > 40) throw bad('Too many manpower rows.');
    const rows = new Map();
    for (const d of dep) {
      const workers = Number(d.workers);
      if (!Number.isFinite(workers) || workers < 0 || workers > 2000) throw bad('Workers must be a number from 0 to 2000.');
      if (!workers) continue;
      let gangId = 0, trade;
      if (d.gang_id) {
        const g = db.prepare('SELECT id, trade FROM gangs WHERE id = ? AND site_id = ?').get(intId(d.gang_id, 'Gang'), site.id);
        if (!g) throw bad('Gang not found for this site.');
        gangId = g.id; trade = g.trade;
      } else trade = str(d.trade, 'Trade', { max: 60 });
      const k = gangId + '|' + trade.toLowerCase();
      rows.set(k, { gangId, trade, workers: round(((rows.get(k) || {}).workers || 0) + workers, 2) });
    }
    const result = db.transaction(() => {
      const before = db.prepare('SELECT qty FROM progress WHERE activity_id = ? AND day = ?').get(a.id, day);
      db.prepare('DELETE FROM deployment WHERE activity_id = ? AND day = ?').run(a.id, day);
      if (!qty && !rows.size && !remarks) {
        db.prepare('DELETE FROM progress WHERE activity_id = ? AND day = ?').run(a.id, day);
      } else {
        db.prepare(`INSERT INTO progress (site_id, activity_id, day, qty, remarks, created_by, client_id) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT(activity_id, day) DO UPDATE SET qty = excluded.qty, remarks = excluded.remarks, created_by = excluded.created_by, updated_at = datetime('now')`)
          .run(site.id, a.id, day, round(qty, 3), remarks, req.user.id, b.client_id ? String(b.client_id) : null);
        const ins = db.prepare('INSERT INTO deployment (site_id, activity_id, day, gang_id, trade, workers) VALUES (?,?,?,?,?,?)');
        rows.forEach(x => ins.run(site.id, a.id, day, x.gangId, x.trade, x.workers));
      }
      P.recompute(db, a.id);
      audit(req.user.id, before ? 'progress_update' : 'progress_create', 'activity', a.id, { day, from: before ? before.qty : null, to: qty, man_days: [...rows.values()].reduce((t, x) => t + x.workers, 0) });
      return db.prepare('SELECT done_qty FROM activities WHERE id = ?').get(a.id).done_qty;
    })();
    res.json({ ok: true, done: round(result, 3) });
  }));

  // Set or clear a week or month target. Week starts Monday; month starts on the 1st.
  r.put('/sites/:siteId/plan/targets', managers, wrap((req, res) => {
    const site = siteOf(req), b = req.body;
    const a = activity(site.id, b.activity_id);
    if (!['week', 'month'].includes(b.period)) throw bad('Period must be week or month.');
    if (!P.validDay(b.start_day)) throw bad('Start day is missing or invalid.');
    const start = P.periodRange(b.period, b.start_day).from;
    if (b.qty === null || b.qty === '') {
      db.prepare('DELETE FROM targets WHERE activity_id = ? AND period = ? AND start_day = ?').run(a.id, b.period, start);
    } else {
      const q = Number(b.qty);
      if (!Number.isFinite(q) || q < 0 || q > 1e8) throw bad('Target must be a number of 0 or more.');
      db.prepare(`INSERT INTO targets (activity_id, period, start_day, qty, set_by) VALUES (?,?,?,?,?)
        ON CONFLICT(activity_id, period, start_day) DO UPDATE SET qty = excluded.qty, set_by = excluded.set_by`).run(a.id, b.period, start, round(q, 3), req.user.id);
    }
    audit(req.user.id, 'target', 'activity', a.id, { period: b.period, start, qty: b.qty });
    res.json({ ok: true });
  }));

  // Admin: import or update the activity plan from rows (the phone reads a CSV file and sends the rows).
  // An activity is matched by group + name; matched rows are updated, new ones added. Nothing is deleted.
  r.post('/sites/:siteId/plan/import', planners, wrap((req, res) => {
    const site = siteOf(req);
    const rows = Array.isArray(req.body.rows) ? req.body.rows : null;
    if (!rows || !rows.length) throw bad('No rows to import.');
    if (rows.length > 2000) throw bad('At most 2,000 activities in one import.');
    const errors = [], clean = [];
    rows.forEach((x, i) => {
      const line = i + 2; // row 1 is the header in the file
      try {
        const name = str(String(x.activity ?? x.name ?? ''), 'Activity', { max: 120 });
        const unit = str(String(x.unit ?? ''), 'Unit', { max: 20 });
        const qty = x.planned_qty === '' || x.planned_qty == null ? 0 : Number(x.planned_qty);
        if (!Number.isFinite(qty) || qty < 0) throw bad('Planned quantity must be a number.');
        const start = x.start ? String(x.start).trim() : null, finish = x.finish ? String(x.finish).trim() : null;
        if (start && !P.validDay(start)) throw bad('Start must be a date like 2026-12-31.');
        if (finish && !P.validDay(finish)) throw bad('Finish must be a date like 2026-12-31.');
        if (start && finish && finish < start) throw bad('Finish is before start.');
        const rate = x.rate === '' || x.rate == null ? null : Number(x.rate);
        if (rate != null && (!Number.isFinite(rate) || rate < 0)) throw bad('Rate must be a number.');
        clean.push({ grp: str(String(x.group ?? x.grp ?? ''), 'Group', { required: false, max: 80 }), name, unit, planned_qty: qty, start_day: start, finish_day: finish, rate,
          boq_ref: str(String(x.boq_ref ?? ''), 'BOQ ref', { required: false, max: 40 }), dar_code: str(String(x.dar_code ?? ''), 'DAR code', { required: false, max: 40 }), seq: i + 1 });
      } catch (e) { errors.push({ row: line, error: e.message }); }
    });
    if (errors.length) return res.status(400).json({ error: `${errors.length} row${errors.length > 1 ? 's have' : ' has'} problems. Nothing was imported.`, rows: errors.slice(0, 50) });
    const out = db.transaction(() => {
      let added = 0, updated = 0;
      const find = db.prepare('SELECT id FROM activities WHERE site_id = ? AND grp = ? AND name = ?');
      for (const x of clean) {
        const ex = find.get(site.id, x.grp, x.name);
        if (ex) {
          db.prepare('UPDATE activities SET unit = ?, planned_qty = ?, start_day = ?, finish_day = ?, rate = ?, boq_ref = ?, dar_code = ?, seq = ?, active = 1 WHERE id = ?')
            .run(x.unit, x.planned_qty, x.start_day, x.finish_day, x.rate, x.boq_ref, x.dar_code, x.seq, ex.id); updated++;
        } else {
          db.prepare('INSERT INTO activities (site_id, grp, name, unit, planned_qty, start_day, finish_day, rate, boq_ref, dar_code, seq, done_qty, opening_qty) VALUES (?,?,?,?,?,?,?,?,?,?,?,0,0)')
            .run(site.id, x.grp, x.name, x.unit, x.planned_qty, x.start_day, x.finish_day, x.rate, x.boq_ref, x.dar_code, x.seq); added++;
        }
      }
      return { added, updated };
    })();
    audit(req.user.id, 'plan_import', 'site', site.id, out);
    res.json(out);
  }));

  // CSV report for the period, for sharing with the client or head office.
  r.get('/sites/:siteId/plan/report.csv', viewers, wrap((req, res) => {
    const site = siteOf(req), p = periodOf(req.query), client = isClient(req);
    const rep = report(site, p, true, client);
    const cell = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const label = { done: 'Completed', critical: 'Critical (>10% behind)', behind: 'Behind', ahead: 'Ahead', on_track: 'On track', not_started: 'Not started', no_plan: 'No plan' };
    const lines = [
      [`${site.name} – ${p.period === 'day' ? 'Daily' : p.period === 'week' ? 'Weekly' : 'Monthly'} progress report`, `${p.range.from} to ${p.range.to}`].map(cell).join(','),
      '',
      ['Group', 'Activity', 'Unit', 'Target', 'Achieved', 'Achieved % of target', 'Done to date', 'Planned quantity', '% complete', '% planned to date', 'Status', 'Man-days', 'Output per man-day', 'Required per day', 'Forecast finish', 'Planned finish', 'Last remarks'].join(','),
      ...rep.activities.map(x => {
        const rem = client ? null : db.prepare(`SELECT remarks FROM progress WHERE activity_id = ? AND day BETWEEN ? AND ? AND remarks <> '' ORDER BY day DESC LIMIT 1`).get(x.id, p.range.from, p.range.to);
        return [x.grp, x.name, x.unit, x.target, x.achieved, x.achievement_pct, x.done, x.planned_qty || '', x.done_pct, x.planned_pct, label[x.status], x.man_days, x.output_per_man_day, x.required_per_day, x.forecast_finish, x.finish_day, ...(client ? [] : [rem ? rem.remarks : ''])].map(cell).join(',');
      }),
      '', 'Manpower by trade (man-days)', ...rep.summary.trades.map(t => [t.trade, t.man_days].map(cell).join(',')),
      ...(client ? [] : ['', ['Material issued to activities', 'Unit', 'Activity', 'Issued', 'As per norm', 'Variance %'].map(cell).join(','),
        ...rep.activities.flatMap(x => x.materials.filter(m => m.issued || m.theoretical).map(m => [m.item, m.unit, x.name, m.issued, m.theoretical, m.variance_pct].map(cell).join(',')))]),
    ];
    if (client) lines[2] = lines[2].replace(/,Last remarks$/, '');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="progress-${p.period}-${p.range.from}.csv"`);
    res.send('﻿' + lines.join('\n'));
  }));

  // Project managers and admins: add or change activities in a site's plan (material norms stay in admin Setup).
  function cleanActivity(b, partial) {
    const out = {};
    const has = k => Object.prototype.hasOwnProperty.call(b, k);
    if (!partial || has('name')) out.name = str(b.name, 'Activity', { max: 120 });
    if (!partial || has('unit')) out.unit = str(b.unit, 'Unit', { max: 20 });
    if (has('grp')) out.grp = str(b.grp == null ? '' : String(b.grp), 'Group', { required: false, max: 80 });
    if (has('boq_ref')) out.boq_ref = str(b.boq_ref == null ? '' : String(b.boq_ref), 'BOQ ref', { required: false, max: 40 });
    if (has('dar_code')) out.dar_code = str(b.dar_code == null ? '' : String(b.dar_code), 'DAR code', { required: false, max: 40 });
    for (const k of ['planned_qty', 'opening_qty']) if (has(k)) { const n = b[k] === '' || b[k] == null ? 0 : Number(b[k]); if (!Number.isFinite(n) || n < 0) throw bad(`${k === 'planned_qty' ? 'Planned quantity' : 'Work done before daily entries'} must be a number of 0 or more.`); out[k] = n; }
    if (has('rate')) { const n = b.rate === '' || b.rate == null ? null : Number(b.rate); if (n != null && (!Number.isFinite(n) || n < 0)) throw bad('Rate must be a number.'); out.rate = n; }
    if (has('seq')) out.seq = Math.max(0, Math.round(Number(b.seq) || 0));
    for (const k of ['start_day', 'finish_day']) if (has(k)) { if (b[k] === '' || b[k] == null) out[k] = null; else if (!P.validDay(b[k])) throw bad(`${k === 'start_day' ? 'Start' : 'Finish'} must be a date.`); else out[k] = b[k]; }
    if (has('active')) out.active = b.active ? 1 : 0;
    return out;
  }

  r.get('/sites/:siteId/plan/activities', planners, wrap((req, res) => {
    const site = siteOf(req);
    res.json({ rows: db.prepare('SELECT id, grp, seq, name, unit, boq_ref, dar_code, planned_qty, start_day, finish_day, rate, opening_qty, done_qty, active FROM activities WHERE site_id = ? ORDER BY active DESC, grp, seq, id').all(site.id) });
  }));

  r.post('/sites/:siteId/plan/activities', planners, wrap((req, res) => {
    const site = siteOf(req), row = cleanActivity(req.body, false);
    if (row.start_day && row.finish_day && row.finish_day < row.start_day) throw bad('Finish date is before the start date.');
    if (db.prepare('SELECT 1 FROM activities WHERE site_id = ? AND grp = ? AND name = ?').get(site.id, row.grp || '', row.name)) throw bad('An activity with this name already exists in this group.');
    const cols = Object.keys(row);
    const id = db.prepare(`INSERT INTO activities (site_id, ${cols.join(',')}) VALUES (?, ${cols.map(() => '?').join(',')})`).run(site.id, ...cols.map(c => row[c])).lastInsertRowid;
    P.recompute(db, id);
    audit(req.user.id, 'plan_activity_create', 'activity', id, row);
    res.json({ id });
  }));

  r.put('/sites/:siteId/plan/activities/:id', planners, wrap((req, res) => {
    const site = siteOf(req), a = activity(site.id, req.params.id), row = cleanActivity(req.body, true);
    const st = 'start_day' in row ? row.start_day : a.start_day, fi = 'finish_day' in row ? row.finish_day : a.finish_day;
    if (st && fi && fi < st) throw bad('Finish date is before the start date.');
    const cols = Object.keys(row);
    if (cols.length) db.prepare(`UPDATE activities SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map(c => row[c]), a.id);
    P.recompute(db, a.id);
    audit(req.user.id, 'plan_activity_update', 'activity', a.id, row);
    res.json({ ok: true });
  }));

  // Project managers and admins: every assigned site at a glance, with whether today's progress has been entered and by whom.
  r.get('/plan/portfolio', planners, wrap((req, res) => {
    const today = istDay();
    const ids = req.user.siteIds;
    const sites = ids.length ? db.prepare(`SELECT id, name, work_days FROM sites WHERE active = 1 AND id IN (${ids.map(() => '?').join(',')}) ORDER BY name`).all(...ids) : [];
    const out = sites.map(site => {
      const rep = report(site, { period: 'week', date: today, today, range: P.periodRange('week', today) }, false);
      const running = rep.activities.filter(x => x.start_day && x.start_day <= today && x.status !== 'done').length;
      const todayRows = db.prepare(`SELECT COUNT(*) AS n, GROUP_CONCAT(DISTINCT u.name) AS who FROM progress p JOIN users u ON u.id = p.created_by WHERE p.site_id = ? AND p.day = ?`).get(site.id, today);
      const last = db.prepare(`SELECT p.day, u.name FROM progress p JOIN users u ON u.id = p.created_by WHERE p.site_id = ? ORDER BY p.day DESC, p.updated_at DESC LIMIT 1`).get(site.id);
      const engineers = db.prepare(`SELECT u.name FROM users u JOIN user_sites us ON us.user_id = u.id WHERE us.site_id = ? AND u.role = 'engineer' AND u.active = 1 ORDER BY u.name`).all(site.id).map(x => x.name);
      return {
        id: site.id, name: site.name, overall_pct: rep.summary.overall_pct, overall_planned_pct: rep.summary.overall_planned_pct,
        behind: rep.summary.behind, critical: rep.summary.critical, running, week_man_days: rep.summary.man_days,
        work_day: P.isWorkDay(today, site.work_days), entered_today: todayRows.n, entered_by: todayRows.who ? todayRows.who.split(',') : [],
        last_entry: last ? { day: last.day, by: last.name } : null, engineers,
      };
    });
    res.json({ today, sites: out });
  }));
};
