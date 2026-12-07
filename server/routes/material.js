const { istDay, bad, forbidden, notFound, posNum, str, intId, round } = require('../util');
const calc = require('../calc');
const { savePhoto } = require('../photos');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const EDIT_REASONS = ['Counting error', 'Wrong item or quantity typed', 'Material returned', 'Other'];

module.exports = (r, ctx) => {
  const { db, cfg, auth, audit } = ctx;
  const staff = auth.requireRole('admin', 'pm', 'engineer', 'store');
  const managers = auth.requireRole('admin', 'pm', 'engineer');
  const site = req => auth.assertSite(req, req.params.siteId);

  // Stock: quantities for everyone on the material side; received/issued totals for managers.
  r.get('/sites/:siteId/stock', staff, wrap((req, res) => {
    const s = site(req);
    const rows = calc.stock(db, s).map(x => req.user.role === 'store'
      ? { item_id: x.item_id, name: x.name, unit: x.unit, stock: x.stock, min_qty: x.min_qty, below_min: x.below_min }
      : x);
    res.json({ items: rows });
  }));

  // Data for the receive/issue forms. Storekeepers never get rates.
  r.get('/sites/:siteId/material-forms', staff, wrap((req, res) => {
    const s = site(req);
    const pos = db.prepare(`SELECT p.id, p.po_no, v.name AS vendor, v.id AS vendor_id FROM pos p JOIN vendors v ON v.id = p.vendor_id WHERE p.site_id = ? AND p.active = 1 ORDER BY p.po_no`).all(s);
    const lines = db.prepare(`SELECT pl.item_id, i.name AS item, i.unit, SUM(pl.qty) AS ordered, MAX(pl.rate) AS rate,
        COALESCE((SELECT SUM(qty) FROM grn g WHERE g.po_id = pl.po_id AND g.item_id = pl.item_id),0) AS received
        FROM po_lines pl JOIN items i ON i.id = pl.item_id WHERE pl.po_id = ? GROUP BY pl.item_id ORDER BY i.name`);
    pos.forEach(p => {
      p.lines = lines.all(p.id).map(l => req.user.role === 'store' ? { item_id: l.item_id, item: l.item, unit: l.unit, ordered: l.ordered, received: l.received } : l);
    });
    const items = calc.stock(db, s).map(x => ({ item_id: x.item_id, name: x.name, unit: x.unit, stock: x.stock }));
    const activities = db.prepare('SELECT id, name, unit FROM activities WHERE site_id = ? AND active = 1 ORDER BY name').all(s);
    const actItems = db.prepare('SELECT item_id FROM activity_norms WHERE activity_id = ?');
    activities.forEach(a => { a.item_ids = actItems.all(a.id).map(x => x.item_id); });
    const vendors = db.prepare(`SELECT id, name FROM vendors WHERE kind = 'material' AND active = 1 ORDER BY name`).all();
    const gangs = db.prepare(`SELECT g.id, v.name || ' – ' || g.trade AS name FROM gangs g JOIN vendors v ON v.id = g.vendor_id WHERE g.site_id = ? AND g.active = 1`).all(s);
    res.json({ pos, items, activities, vendors, gangs, edit_reasons: EDIT_REASONS, today: istDay() });
  }));

  function entryList(siteId, { userId, days }) {
    const since = istDay(new Date(Date.now() - days * 86400000));
    const own = userId ? ' AND x.created_by = @uid' : '';
    const g = db.prepare(`SELECT 'grn' AS type, x.id, x.day, x.created_at, x.item_id, i.name AS item, i.unit, x.qty, x.vehicle, x.photo_id,
        p.po_no, v.name AS vendor, NULL AS activity, NULL AS issued_to, u.name AS by_name, x.created_by
        FROM grn x JOIN items i ON i.id = x.item_id LEFT JOIN pos p ON p.id = x.po_id LEFT JOIN vendors v ON v.id = x.vendor_id JOIN users u ON u.id = x.created_by
        WHERE x.site_id = @s AND x.day >= @since${own}`).all({ s: siteId, since, uid: userId });
    const i = db.prepare(`SELECT 'issue' AS type, x.id, x.day, x.created_at, x.item_id, i.name AS item, i.unit, x.qty, NULL AS vehicle, NULL AS photo_id,
        NULL AS po_no, NULL AS vendor, a.name AS activity, x.issued_to, u.name AS by_name, x.created_by
        FROM issues x JOIN items i ON i.id = x.item_id JOIN activities a ON a.id = x.activity_id JOIN users u ON u.id = x.created_by
        WHERE x.site_id = @s AND x.day >= @since${own}`).all({ s: siteId, since, uid: userId });
    const edits = db.prepare(`SELECT e.from_qty, e.to_qty, e.from_vehicle, e.to_vehicle, e.reason, e.edited_at, u.name AS by_name
        FROM entry_edits e JOIN users u ON u.id = e.edited_by WHERE e.entry_type = ? AND e.entry_id = ? ORDER BY e.id`);
    return [...g, ...i].sort((a, b) => b.created_at.localeCompare(a.created_at)).map(e => ({ ...e, edits: edits.all(e.type, e.id) }));
  }

  // Entries: storekeepers see only their own.
  r.get('/sites/:siteId/entries', staff, wrap((req, res) => {
    const s = site(req);
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
    const today = istDay();
    const list = entryList(s, { userId: req.user.role === 'store' ? req.user.id : null, days })
      .map(e => ({ ...e, can_edit: req.user.role !== 'store' || (e.created_by === req.user.id && e.day === today) }));
    res.json({ entries: list });
  }));

  // Receive material (GRN).
  r.post('/sites/:siteId/grn', staff, wrap((req, res) => {
    const s = site(req);
    const b = req.body;
    if (b.client_id) {
      const dup = db.prepare('SELECT id FROM grn WHERE client_id = ?').get(String(b.client_id));
      if (dup) return res.json({ id: dup.id, duplicate: true });
    }
    const itemId = intId(b.item_id, 'Material');
    const qty = posNum(b.qty, 'Quantity', { max: 1e7 });
    if (!db.prepare('SELECT 1 FROM site_items WHERE site_id = ? AND item_id = ?').get(s, itemId)) throw bad('This material is not set up for this site.');
    let poId = null, vendorId = b.vendor_id ? intId(b.vendor_id, 'Vendor') : null, warning = null;
    if (b.po_id) {
      poId = intId(b.po_id, 'Purchase order');
      const po = db.prepare('SELECT * FROM pos WHERE id = ? AND site_id = ?').get(poId, s);
      if (!po) throw bad('Purchase order not found for this site.');
      const line = db.prepare('SELECT SUM(qty) AS ordered FROM po_lines WHERE po_id = ? AND item_id = ?').get(poId, itemId);
      if (!line || line.ordered == null) throw bad('This material is not on that purchase order.');
      vendorId = po.vendor_id;
      const got = db.prepare('SELECT COALESCE(SUM(qty),0) AS q FROM grn WHERE po_id = ? AND item_id = ?').get(poId, itemId).q;
      if (got + qty > line.ordered + 1e-9) warning = `Total received (${round(got + qty, 3)}) is more than the PO quantity (${line.ordered}). The site engineer will be alerted.`;
    }
    const vehicle = str(b.vehicle, 'Vehicle number', { required: false, max: 20 });
    const photo = b.photo ? savePhoto(db, cfg, { dataUrl: b.photo, kind: 'challan', siteId: s, userId: req.user.id }) : null;
    const info = db.prepare(`INSERT INTO grn (site_id, item_id, qty, po_id, vendor_id, vehicle, photo_id, day, created_by, client_id) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(s, itemId, qty, poId, vendorId, vehicle, photo ? photo.id : null, istDay(), req.user.id, b.client_id ? String(b.client_id) : null);
    audit(req.user.id, 'grn_create', 'grn', info.lastInsertRowid, { qty, itemId, poId });
    res.json({ id: info.lastInsertRowid, warning });
  }));

  // Issue material to work.
  r.post('/sites/:siteId/issues', staff, wrap((req, res) => {
    const s = site(req);
    const b = req.body;
    if (b.client_id) {
      const dup = db.prepare('SELECT id FROM issues WHERE client_id = ?').get(String(b.client_id));
      if (dup) return res.json({ id: dup.id, duplicate: true });
    }
    const itemId = intId(b.item_id, 'Material');
    const qty = posNum(b.qty, 'Quantity', { max: 1e7 });
    const actId = intId(b.activity_id, 'Work (BOQ activity)');
    if (!db.prepare('SELECT 1 FROM activities WHERE id = ? AND site_id = ? AND active = 1').get(actId, s)) throw bad('Work activity not found for this site.');
    const stock = calc.itemStock(db, s, itemId);
    if (stock === null) throw bad('This material is not set up for this site.');
    if (qty > stock + 1e-9) throw bad(`Only ${stock} in stock. Record the receipt first.`, 'insufficient_stock');
    const info = db.prepare(`INSERT INTO issues (site_id, item_id, qty, activity_id, issued_to, day, created_by, client_id) VALUES (?,?,?,?,?,?,?,?)`)
      .run(s, itemId, qty, actId, str(b.issued_to, 'Issued to', { required: false, max: 80 }), istDay(), req.user.id, b.client_id ? String(b.client_id) : null);
    audit(req.user.id, 'issue_create', 'issue', info.lastInsertRowid, { qty, itemId, actId });
    res.json({ id: info.lastInsertRowid });
  }));

  // Edit an entry. Storekeepers: only their own, only today. History is always kept.
  r.patch('/entries/:type/:id', staff, wrap((req, res) => {
    const type = req.params.type;
    if (!['grn', 'issue'].includes(type)) throw notFound();
    const table = type === 'grn' ? 'grn' : 'issues';
    const e = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(req.params.id));
    if (!e) throw notFound('Entry not found.');
    auth.assertSite(req, e.site_id);
    if (req.user.role === 'store' && (e.created_by !== req.user.id || e.day !== istDay())) throw forbidden('You can edit only your own entries made today. Ask the site engineer.');
    const reason = str(req.body.reason, 'Reason for change', { max: 120 });
    const qty = posNum(req.body.qty, 'Quantity', { max: 1e7 });
    const vehicle = type === 'grn' && req.body.vehicle !== undefined ? str(req.body.vehicle, 'Vehicle number', { required: false, max: 20 }) : e.vehicle;
    const stock = calc.itemStock(db, e.site_id, e.item_id);
    if (type === 'grn' && stock - e.qty + qty < -1e-9) throw bad(`Cannot reduce below ${round(e.qty - stock, 3)}: that much has already been issued.`);
    if (type === 'issue' && qty > stock + e.qty + 1e-9) throw bad(`Only ${round(stock + e.qty, 3)} available for this issue.`);
    if (Math.abs(qty - e.qty) < 1e-9 && (type !== 'grn' || vehicle === e.vehicle)) throw bad('Nothing changed.');
    db.transaction(() => {
      db.prepare(`UPDATE ${table} SET qty = ?${type === 'grn' ? ', vehicle = ?' : ''} WHERE id = ?`).run(...(type === 'grn' ? [qty, vehicle, e.id] : [qty, e.id]));
      db.prepare(`INSERT INTO entry_edits (entry_type, entry_id, site_id, from_qty, to_qty, from_vehicle, to_vehicle, reason, edited_by, day) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(type, e.id, e.site_id, e.qty, qty, type === 'grn' ? e.vehicle : null, type === 'grn' ? vehicle : null, reason, req.user.id, istDay());
    })();
    audit(req.user.id, 'entry_edit', type, e.id, { from: e.qty, to: qty, reason });
    res.json({ ok: true });
  }));

  // Reconciliation (managers only).
  r.get('/sites/:siteId/recon', managers, wrap((req, res) => {
    const s = site(req);
    const tol = db.prepare('SELECT tolerance_pct FROM sites WHERE id = ?').get(s).tolerance_pct;
    res.json({ tolerance_pct: tol, activities: calc.recon(db, s, tol) });
  }));

  r.patch('/activities/:id/done', managers, wrap((req, res) => {
    const a = db.prepare('SELECT * FROM activities WHERE id = ?').get(Number(req.params.id));
    if (!a) throw notFound('Activity not found.');
    auth.assertSite(req, a.site_id);
    const done = posNum(req.body.done_qty, 'Work done', { max: 1e8, allowZero: true });
    // Work done = work before daily entries + daily progress entries. Adjust the first part.
    const daily = db.prepare('SELECT COALESCE(SUM(qty),0) AS q FROM progress WHERE activity_id = ?').get(a.id).q;
    if (done < daily - 1e-9) throw bad(`Daily progress entries already add up to ${daily} ${a.unit}. Correct those entries in Plan instead.`);
    db.prepare('UPDATE activities SET opening_qty = ?, done_qty = ? WHERE id = ?').run(Math.round((done - daily) * 1000) / 1000, done, a.id);
    audit(req.user.id, 'work_done', 'activity', a.id, { from: a.done_qty, to: done });
    res.json({ ok: true });
  }));
};
