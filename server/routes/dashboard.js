const { istDay, round } = require('../util');
const calc = require('../calc');
const P = require('../plan');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = (r, { db, auth }) => {
  r.get('/sites/:siteId/dashboard', auth.requireAuth, wrap((req, res) => {
    const s = auth.assertSite(req, req.params.siteId);
    const today = istDay();
    const role = req.user.role;

    if (role === 'store') {
      const low = calc.stock(db, s).filter(x => x.below_min).map(x => ({ item: x.name, unit: x.unit, stock: x.stock, min_qty: x.min_qty }));
      const mine = db.prepare(`SELECT (SELECT COUNT(*) FROM grn WHERE site_id = @s AND created_by = @u AND day = @d) + (SELECT COUNT(*) FROM issues WHERE site_id = @s AND created_by = @u AND day = @d) AS n`).get({ s, u: req.user.id, d: today }).n;
      return res.json({ role, today, low_stock: low, my_entries_today: mine });
    }

    if (role === 'supplier') {
      const gangs = db.prepare(`SELECT g.id, g.trade, g.planned FROM gangs g WHERE g.site_id = ? AND g.vendor_id = ? AND g.active = 1`).all(s, req.user.vendor_id || -1).map(g => {
        const reg = db.prepare('SELECT COUNT(*) AS n, SUM(face_id IS NULL) AS ne FROM workers WHERE gang_id = ? AND active = 1').get(g.id);
        const present = db.prepare(`SELECT COUNT(DISTINCT a.worker_id) AS n FROM attendance a JOIN workers w ON w.id = a.worker_id WHERE w.gang_id = ? AND a.day = ? AND a.status = 'verified' AND a.review <> 'rejected'`).get(g.id, today).n;
        return { trade: g.trade, planned: g.planned, present, registered: reg.n, not_enrolled: reg.ne || 0 };
      });
      return res.json({ role, today, vendor: req.user.vendor_name, gangs });
    }

    if (role === 'client') return res.status(403).json({ error: 'Not available.' });
    // Site engineer, project manager and admin.
    const site = db.prepare('SELECT * FROM sites WHERE id = ?').get(s);
    const alerts = [];
    calc.recon(db, s, site.tolerance_pct).forEach(a => a.rows.filter(x => x.status === 'over').forEach(x =>
      alerts.push({ sev: 'bad', kind: 'material_over', text: `${x.item}: ${x.variance_pct}% more used than the norm`, sub: a.name, link: 'material-recon' })));
    const stock = calc.stock(db, s);
    stock.filter(x => x.below_min).forEach(x => alerts.push({ sev: 'warn', kind: 'low_stock', text: `${x.name} below minimum stock`, sub: `${x.stock} ${x.unit} left, minimum ${x.min_qty}`, link: 'material' }));
    db.prepare(`SELECT p.po_no, i.name AS item, i.unit, SUM(pl.qty) AS ordered, (SELECT COALESCE(SUM(qty),0) FROM grn g WHERE g.po_id = p.id AND g.item_id = pl.item_id) AS received
      FROM pos p JOIN po_lines pl ON pl.po_id = p.id JOIN items i ON i.id = pl.item_id WHERE p.site_id = ? GROUP BY p.id, pl.item_id HAVING received > ordered`).all(s)
      .forEach(x => alerts.push({ sev: 'warn', kind: 'over_po', text: `${x.item}: received more than ordered on ${x.po_no}`, sub: `${x.received} of ${x.ordered} ${x.unit}`, link: 'material-log' }));
    const bills = db.prepare(`SELECT id FROM bills WHERE site_id = ? AND status IN ('to_check','on_hold')`).all(s).map(b => calc.billMatch(db, b.id));
    bills.filter(b => !b.matched).forEach(b => alerts.push({ sev: 'bad', kind: 'bill_mismatch', text: `${b.vendor}: bill does not match`, sub: `₹${b.at_risk.toLocaleString('en-IN')} at risk · ${b.invoice_no}`, link: `bill-${b.id}` }));
    const att = db.prepare(`SELECT a.*, w.name FROM attendance a JOIN workers w ON w.id = a.worker_id WHERE a.site_id = ? AND a.day = ?`).all(s, today);
    const toReview = att.filter(a => a.review === 'to_review');
    if (toReview.length) alerts.push({ sev: 'warn', kind: 'review', text: `${toReview.length} check-ins from a supplier's phone to review`, sub: 'Open Labour and check the photos', link: 'labour' });
    att.filter(a => a.status === 'rejected' && a.reject_reason === 'other_worker').forEach(a => alerts.push({ sev: 'bad', kind: 'proxy', text: `Possible proxy attendance for ${a.name}`, sub: 'Face matched a different registered worker', link: 'labour' }));
    const rejected = att.filter(a => a.status === 'rejected' && a.reject_reason !== 'other_worker').length;
    if (rejected) alerts.push({ sev: 'warn', kind: 'face_rejected', text: `${rejected} failed face check-ins today`, sub: 'No match, outside the site or no clear face', link: 'labour' });
    db.prepare(`SELECT e.*, u.name AS by_name, i.name AS item FROM entry_edits e JOIN users u ON u.id = e.edited_by
        JOIN items i ON i.id = CASE e.entry_type WHEN 'grn' THEN (SELECT item_id FROM grn WHERE id = e.entry_id) ELSE (SELECT item_id FROM issues WHERE id = e.entry_id) END
        WHERE e.site_id = ? AND e.day = ?`).all(s, today)
      .forEach(e => alerts.push({ sev: 'warn', kind: 'edit', text: `${e.by_name} changed a ${e.entry_type === 'grn' ? 'receipt' : 'issue'}: ${e.item}`, sub: `${e.from_qty} → ${e.to_qty} · ${e.reason}`, link: 'material-log' }));

    const gangs = db.prepare('SELECT g.*, (SELECT qty FROM outputs o WHERE o.gang_id = g.id AND o.day = ?) AS output FROM gangs g WHERE g.site_id = ? AND g.active = 1').all(today, s);
    let present = 0, planned = 0;
    gangs.forEach(g => {
      const p = new Set(att.filter(a => a.status === 'verified' && a.review !== 'rejected').map(a => a.worker_id));
      const n = db.prepare(`SELECT COUNT(*) AS n FROM workers WHERE gang_id = ? AND id IN (${[...p].join(',') || 0})`).get(g.id).n;
      present += n; planned += g.planned;
      if (g.norm && n && g.output != null) {
        const pct = round(g.output / n / g.norm * 100, 0);
        if (pct < 90) alerts.push({ sev: 'warn', kind: 'productivity', text: `${g.trade} output ${pct}% of norm`, sub: `${g.output} ${g.norm_unit} by ${n} workers`, link: 'labour' });
      }
    });
    // Planning: activities behind plan today, and a reminder if today's progress is missing.
    const day = { from: today, to: today };
    const acts = db.prepare('SELECT * FROM activities WHERE site_id = ? AND active = 1 AND planned_qty > 0 AND start_day IS NOT NULL AND finish_day IS NOT NULL AND start_day <= ?').all(s, today);
    const behind = acts.map(a => P.activityRow(db, a, 'day', day, today, site.work_days, false)).filter(x => x.status === 'behind' || x.status === 'critical');
    const nice = d => { const [y, m, dd] = d.split('-'); return `${+dd} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m - 1]} ${y}`; };
    behind.sort((a, b) => (a.done_pct - a.planned_pct) - (b.done_pct - b.planned_pct)).slice(0, 5).forEach(x => alerts.push({
      sev: x.status === 'critical' ? 'bad' : 'warn', kind: 'plan_behind', text: `${x.name}: ${Math.round(x.done_pct)}% done vs ${Math.round(x.planned_pct)}% planned`,
      sub: `${x.grp ? x.grp + ' · ' : ''}needs ${round(x.required_per_day, 2)} ${x.unit}/day${x.forecast_finish && x.forecast_finish !== 'done' ? ` · forecast finish ${nice(x.forecast_finish)}` : ''}`, link: `plan-${x.id}` }));
    const running = acts.filter(a => a.finish_day >= today && (a.done_qty || 0) < a.planned_qty).length;
    const entered = db.prepare('SELECT COUNT(*) AS n FROM progress WHERE site_id = ? AND day = ?').get(s, today).n;
    if (running && !entered && P.isWorkDay(today, site.work_days) && Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' }).format(new Date())) >= 16)
      alerts.push({ sev: 'warn', kind: 'plan_missing', text: "Today's progress not entered yet", sub: `${running} activities running`, link: 'plan-entry' });
    const pend = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS amt FROM expenses WHERE site_id = ? AND status = 'pending'`).get(s);
    const order = { bad: 0, warn: 1 };
    alerts.sort((a, b) => order[a.sev] - order[b.sev]);
    res.json({
      role, today,
      kpis: {
        material_over: alerts.filter(a => a.kind === 'material_over').length,
        present, planned,
        bills_to_check: bills.length, at_risk: round(bills.reduce((t, b) => t + b.at_risk, 0), 2),
        pending_expenses: pend.n, pending_amount: pend.amt,
        plan_behind: behind.length, plan_running: running,
      },
      alerts,
    });
  }));
};
