const { bad, notFound, str, intId, istDay } = require('../util');
const { validMobile } = require('../auth');
const { deletePhoto } = require('../photos');
const { validDay, recompute } = require('../plan');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Field types: 'str!' required text, 'str' optional text, 'num' number >= 0, 'num?' number or empty,
// 'int' whole number >= 0, 'bool', 'enum:a|b', 'ref:table' id in table.
const ENTITIES = {
  sites: { table: 'sites', fields: { name: 'str!', address: 'str', lat: 'num?', lng: 'num?', radius_m: 'int', tolerance_pct: 'num', expense_auto_limit: 'num', work_days: 'enum:1111110|1111111|1111100', active: 'bool' } },
  vendors: { table: 'vendors', fields: { name: 'str!', kind: 'enum:material|labour|service', phone: 'str', gstin: 'str', active: 'bool' } },
  items: { table: 'items', fields: { name: 'str!', unit: 'str!', active: 'bool' } },
  pos: { table: 'pos', fields: { site_id: 'ref:sites', po_no: 'str!', vendor_id: 'ref:vendors', po_date: 'str', active: 'bool' },
    lines: { table: 'po_lines', fk: 'po_id', fields: { item_id: 'ref:items', qty: 'num', rate: 'num' } } },
  activities: { table: 'activities', fields: { site_id: 'ref:sites', grp: 'str', name: 'str!', boq_ref: 'str', dar_code: 'str', unit: 'str!', planned_qty: 'num', start_day: 'day?', finish_day: 'day?', rate: 'num?', opening_qty: 'num', seq: 'int', active: 'bool' },
    lines: { table: 'activity_norms', fk: 'activity_id', fields: { item_id: 'ref:items', norm: 'num' } } },
  gangs: { table: 'gangs', fields: { site_id: 'ref:sites', vendor_id: 'ref:vendors', trade: 'str!', planned: 'int', activity_id: 'ref?:activities', norm: 'num?', norm_unit: 'str', active: 'bool' } },
  workers: { table: 'workers', fields: { gang_id: 'ref:gangs', name: 'str!', code: 'str', active: 'bool' } },
};

module.exports = (r, ctx) => {
  const { db, cfg, face, auth, audit } = ctx;
  const admin = auth.requireRole('admin');

  function clean(def, body, partial) {
    const out = {};
    for (const [k, t] of Object.entries(def)) {
      if (!(k in body)) { if (!partial && (t === 'str!' || (t.startsWith('ref:')))) throw bad(`${k.replace('_id', '')} is required.`); continue; }
      const v = body[k];
      if (t === 'str!') out[k] = str(v, k, { max: 120 });
      else if (t === 'str') out[k] = str(v == null ? '' : String(v), k, { max: 200, required: false });
      else if (t === 'num' || t === 'int') { const n = Number(v); if (!Number.isFinite(n) || n < 0) throw bad(`${k} must be a number of 0 or more.`); out[k] = t === 'int' ? Math.round(n) : n; }
      else if (t === 'num?') { if (v === '' || v == null) out[k] = null; else { const n = Number(v); if (!Number.isFinite(n)) throw bad(`${k} must be a number.`); out[k] = n; } }
      else if (t === 'bool') out[k] = v ? 1 : 0;
      else if (t === 'day?') { if (v === '' || v == null) out[k] = null; else { if (!validDay(v)) throw bad(`${k.replace('_day', '')} must be a date.`); out[k] = v; } }
      else if (t.startsWith('enum:')) { if (!t.slice(5).split('|').includes(v)) throw bad(`${k} is not valid.`); out[k] = v; }
      else if (t.startsWith('ref:') || t.startsWith('ref?:')) {
        const optional = t.startsWith('ref?:'); const table = t.split(':')[1];
        if (optional && (v === '' || v == null)) { out[k] = null; continue; }
        const id = intId(v, k); if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) throw bad(`${k} not found.`); out[k] = id;
      }
    }
    return out;
  }

  function withLines(ent, rows) {
    if (!ent.lines) return rows;
    const q = db.prepare(`SELECT * FROM ${ent.lines.table} WHERE ${ent.lines.fk} = ? ORDER BY id`);
    return rows.map(x => ({ ...x, lines: q.all(x.id) }));
  }

  function saveLines(ent, id, lines, siteId) {
    if (!ent.lines || lines === undefined) return;
    if (!Array.isArray(lines)) throw bad('Lines must be a list.');
    const rows = lines.map(l => clean(ent.lines.fields, l, false));
    db.prepare(`DELETE FROM ${ent.lines.table} WHERE ${ent.lines.fk} = ?`).run(id);
    const cols = Object.keys(ent.lines.fields);
    const ins = db.prepare(`INSERT INTO ${ent.lines.table} (${ent.lines.fk}, ${cols.join(',')}) VALUES (?, ${cols.map(() => '?').join(',')})`);
    rows.forEach(l => ins.run(id, ...cols.map(c => l[c])));
    // Make sure every material used is set up at the site.
    if (siteId) rows.forEach(l => db.prepare('INSERT OR IGNORE INTO site_items (site_id, item_id) VALUES (?,?)').run(siteId, l.item_id));
  }

  r.get('/admin/:entity', admin, wrap((req, res) => {
    const ent = ENTITIES[req.params.entity];
    if (!ent) throw notFound();
    const rows = db.prepare(`SELECT * FROM ${ent.table} ORDER BY id`).all();
    if (req.params.entity === 'workers') rows.forEach(w => { w.enrolled = !!w.face_id; delete w.face_id; });
    res.json({ rows: withLines(ent, rows) });
  }));

  r.post('/admin/:entity', admin, wrap((req, res) => {
    const name = req.params.entity, ent = ENTITIES[name];
    if (!ent) throw notFound();
    const row = clean(ent.fields, req.body, false);
    if (!('active' in row)) row.active = 1;
    if (name === 'activities' && row.start_day && row.finish_day && row.finish_day < row.start_day) throw bad('Finish date is before the start date.');
    const id = db.transaction(() => {
      if (name === 'workers' && !row.code) row.code = 'TMP';
      if (name === 'gangs') { const v = db.prepare('SELECT kind FROM vendors WHERE id = ?').get(row.vendor_id); if (v.kind !== 'labour') throw bad('A gang must belong to a labour supplier.'); }
      const cols = Object.keys(row);
      const info = db.prepare(`INSERT INTO ${ent.table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map(c => row[c]));
      const newId = info.lastInsertRowid;
      if (name === 'activities') recompute(db, newId);
      if (name === 'workers' && row.code === 'TMP') db.prepare('UPDATE workers SET code = ? WHERE id = ?').run('W' + String(1000 + Number(newId)), newId);
      saveLines(ent, newId, req.body.lines, row.site_id);
      return newId;
    })();
    audit(req.user.id, 'admin_create', name, id);
    res.json({ id });
  }));

  r.put('/admin/:entity/:id', admin, wrap(async (req, res) => {
    const name = req.params.entity, ent = ENTITIES[name];
    if (!ent) throw notFound();
    const id = Number(req.params.id);
    const cur = db.prepare(`SELECT * FROM ${ent.table} WHERE id = ?`).get(id);
    if (!cur) throw notFound();
    const row = clean(ent.fields, req.body, true);
    if (name === 'activities') { const st = 'start_day' in row ? row.start_day : cur.start_day, fi = 'finish_day' in row ? row.finish_day : cur.finish_day; if (st && fi && fi < st) throw bad('Finish date is before the start date.'); }
    db.transaction(() => {
      const cols = Object.keys(row);
      if (cols.length) db.prepare(`UPDATE ${ent.table} SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map(c => row[c]), id);
      saveLines(ent, id, req.body.lines, row.site_id || cur.site_id);
      if (name === 'activities') recompute(db, id);
    })();
    // A worker who leaves: delete their face data.
    if (name === 'workers' && row.active === 0 && cur.face_id) {
      try { await face.remove(cur.face_id); } catch (e) { console.error('face remove failed', e.message); }
      db.prepare('UPDATE workers SET face_id = NULL, enrol_photo_id = NULL, consent_at = NULL WHERE id = ?').run(id);
      deletePhoto(db, cfg, cur.enrol_photo_id);
    }
    audit(req.user.id, 'admin_update', name, id, row);
    res.json({ ok: true });
  }));

  // Stock set-up per site: opening quantity and minimum level.
  r.get('/admin/sites/:id/items', admin, wrap((req, res) => {
    res.json({ rows: db.prepare(`SELECT si.*, i.name, i.unit FROM site_items si JOIN items i ON i.id = si.item_id WHERE si.site_id = ? ORDER BY i.name`).all(Number(req.params.id)) });
  }));
  r.put('/admin/sites/:id/items', admin, wrap((req, res) => {
    const siteId = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM sites WHERE id = ?').get(siteId)) throw notFound();
    if (!Array.isArray(req.body.rows)) throw bad('Send rows.');
    const up = db.prepare(`INSERT INTO site_items (site_id, item_id, opening_qty, min_qty) VALUES (?,?,?,?)
      ON CONFLICT(site_id, item_id) DO UPDATE SET opening_qty = excluded.opening_qty, min_qty = excluded.min_qty`);
    db.transaction(() => req.body.rows.forEach(x => {
      const c = clean({ item_id: 'ref:items', opening_qty: 'num', min_qty: 'num' }, x, false);
      up.run(siteId, c.item_id, c.opening_qty || 0, c.min_qty || 0);
    }))();
    audit(req.user.id, 'admin_site_items', 'site', siteId);
    res.json({ ok: true });
  }));

  // Users. PINs are never returned.
  r.get('/admin-users', admin, wrap((req, res) => {
    const rows = db.prepare('SELECT id, name, mobile, role, vendor_id, active, locked_until FROM users ORDER BY name').all();
    const sites = db.prepare('SELECT site_id FROM user_sites WHERE user_id = ?');
    res.json({ rows: rows.map(u => ({ ...u, site_ids: sites.all(u.id).map(s => s.site_id) })) });
  }));
  function saveUser(req, id) {
    const b = req.body;
    const name = str(b.name, 'Name', { max: 80 });
    if (!validMobile(b.mobile)) throw bad('Enter a 10-digit Indian mobile number.');
    if (!['admin', 'pm', 'engineer', 'store', 'supplier', 'client'].includes(b.role)) throw bad('Choose a role.');
    let vendorId = null;
    if (b.role === 'supplier') {
      vendorId = intId(b.vendor_id, 'Labour supplier');
      const v = db.prepare('SELECT kind FROM vendors WHERE id = ?').get(vendorId);
      if (!v || v.kind !== 'labour') throw bad('A supplier login must be linked to a labour supplier.');
    }
    const siteIds = Array.isArray(b.site_ids) ? b.site_ids.map(x => intId(x, 'Site')) : [];
    if (b.role !== 'admin' && !siteIds.length) throw bad('Assign at least one site.');
    const dupe = db.prepare('SELECT id FROM users WHERE mobile = ? AND id <> ?').get(b.mobile, id || 0);
    if (dupe) throw bad('Another user already has this mobile number.');
    return db.transaction(() => {
      if (id) {
        db.prepare('UPDATE users SET name = ?, mobile = ?, role = ?, vendor_id = ?, active = ? WHERE id = ?').run(name, b.mobile, b.role, vendorId, b.active === false ? 0 : 1, id);
        if (b.pin) { db.prepare('UPDATE users SET pin_hash = ?, failed_logins = 0, locked_until = NULL WHERE id = ?').run(auth.hashPin(b.pin), id); db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id); }
        if (b.active === false) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      } else {
        if (!b.pin) throw bad('Set a 6-digit PIN for the new user.');
        id = db.prepare('INSERT INTO users (name, mobile, pin_hash, role, vendor_id) VALUES (?,?,?,?,?)').run(name, b.mobile, auth.hashPin(b.pin), b.role, vendorId).lastInsertRowid;
      }
      db.prepare('DELETE FROM user_sites WHERE user_id = ?').run(id);
      siteIds.forEach(s => db.prepare('INSERT INTO user_sites (user_id, site_id) VALUES (?,?)').run(id, s));
      return id;
    })();
  }
  r.post('/admin-users', admin, wrap((req, res) => { const id = saveUser(req, null); audit(req.user.id, 'user_create', 'user', id); res.json({ id }); }));
  r.put('/admin-users/:id', admin, wrap((req, res) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) throw notFound();
    if (id === req.user.id && (req.body.role !== 'admin' || req.body.active === false)) throw bad('You cannot remove your own admin access.');
    saveUser(req, id); audit(req.user.id, 'user_update', 'user', id); res.json({ ok: true });
  }));

  r.get('/admin-audit', admin, wrap((req, res) => {
    res.json({ rows: db.prepare(`SELECT a.*, u.name AS user FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 300`).all() });
  }));

  // CSV exports for accounts.
  const EXPORTS = {
    receipts: `SELECT g.day, i.name AS material, i.unit, g.qty, p.po_no, v.name AS vendor, g.vehicle, u.name AS entered_by FROM grn g JOIN items i ON i.id = g.item_id LEFT JOIN pos p ON p.id = g.po_id LEFT JOIN vendors v ON v.id = g.vendor_id JOIN users u ON u.id = g.created_by WHERE g.site_id = ? ORDER BY g.day, g.id`,
    issues: `SELECT x.day, i.name AS material, i.unit, x.qty, a.name AS work, x.issued_to, u.name AS entered_by FROM issues x JOIN items i ON i.id = x.item_id JOIN activities a ON a.id = x.activity_id JOIN users u ON u.id = x.created_by WHERE x.site_id = ? ORDER BY x.day, x.id`,
    attendance: `SELECT a.day, w.code, w.name AS worker, v.name AS supplier, g.trade, a.time_in, a.device, a.status, a.reject_reason, a.review, ROUND(a.similarity,1) AS match_pct, a.distance_m FROM attendance a JOIN workers w ON w.id = a.worker_id JOIN gangs g ON g.id = w.gang_id JOIN vendors v ON v.id = g.vendor_id WHERE a.site_id = ? ORDER BY a.day, a.time_in`,
    expenses: `SELECT e.day, e.category, e.description, e.amount, e.status, u.name AS entered_by FROM expenses e JOIN users u ON u.id = e.created_by WHERE e.site_id = ? ORDER BY e.day, e.id`,
    bills: `SELECT b.invoice_date, b.invoice_no, v.name AS vendor, p.po_no, b.status, b.approved_amount, b.note FROM bills b JOIN vendors v ON v.id = b.vendor_id JOIN pos p ON p.id = b.po_id WHERE b.site_id = ? ORDER BY b.id`,
  };
  r.get('/sites/:siteId/export/:what', admin, wrap((req, res) => {
    const s = auth.assertSite(req, req.params.siteId);
    const sql = EXPORTS[req.params.what];
    if (!sql) throw notFound();
    const rows = db.prepare(sql).all(s);
    const cols = rows.length ? Object.keys(rows[0]) : [];
    const cell = v => { if (v == null) return ''; let t = String(v); if (/^[=+\-@]/.test(t)) t = "'" + t; return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const csv = [cols.join(','), ...rows.map(r2 => cols.map(c => cell(r2[c])).join(','))].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${req.params.what}-site${s}-${istDay()}.csv"`);
    res.send('﻿' + csv);
  }));
};
