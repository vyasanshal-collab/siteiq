const { bad, notFound, posNum, str, intId, round } = require('../util');
const calc = require('../calc');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = (r, { db, auth, audit }) => {
  const managers = auth.requireRole('admin', 'pm', 'engineer');
  const admin = auth.requireRole('admin');

  r.get('/sites/:siteId/bills', managers, wrap((req, res) => {
    const s = auth.assertSite(req, req.params.siteId);
    const ids = db.prepare('SELECT id FROM bills WHERE site_id = ? ORDER BY CASE status WHEN \'to_check\' THEN 0 ELSE 1 END, created_at DESC LIMIT 200').all(s);
    res.json({ bills: ids.map(b => { const m = calc.billMatch(db, b.id); delete m.lines; return m; }) });
  }));

  r.get('/bills/:id', managers, wrap((req, res) => {
    const m = calc.billMatch(db, Number(req.params.id));
    if (!m) throw notFound('Bill not found.');
    auth.assertSite(req, m.site_id);
    res.json(m);
  }));

  // Accounts/admin enters a vendor bill; the app matches it against PO and GRN.
  r.post('/sites/:siteId/bills', admin, wrap((req, res) => {
    const s = auth.assertSite(req, req.params.siteId);
    const b = req.body;
    const poId = intId(b.po_id, 'Purchase order');
    const po = db.prepare('SELECT * FROM pos WHERE id = ? AND site_id = ?').get(poId, s);
    if (!po) throw bad('Purchase order not found for this site.');
    const invoice = str(b.invoice_no, 'Invoice number', { max: 40 });
    if (db.prepare('SELECT 1 FROM bills WHERE vendor_id = ? AND invoice_no = ?').get(po.vendor_id, invoice)) throw bad('This invoice number is already entered for this vendor.', 'duplicate_invoice');
    if (!Array.isArray(b.lines) || !b.lines.length) throw bad('Add at least one bill line.');
    const lines = b.lines.map((l, i) => ({ item_id: intId(l.item_id, `Line ${i + 1} material`), qty: posNum(l.qty, `Line ${i + 1} quantity`, { max: 1e7 }), rate: posNum(l.rate, `Line ${i + 1} rate`, { max: 1e8 }) }));
    if (new Set(lines.map(l => l.item_id)).size !== lines.length) throw bad('Each material can appear only once on a bill. Combine the lines.');
    const onPo = new Set(db.prepare('SELECT item_id FROM po_lines WHERE po_id = ?').all(poId).map(x => x.item_id));
    const offPo = lines.find(l => !onPo.has(l.item_id));
    if (offPo) throw bad('A bill line has a material that is not on this purchase order.');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(b.invoice_date || '') ? b.invoice_date : null;
    const id = db.transaction(() => {
      const info = db.prepare('INSERT INTO bills (site_id, vendor_id, po_id, invoice_no, invoice_date, created_by) VALUES (?,?,?,?,?,?)').run(s, po.vendor_id, poId, invoice, date, req.user.id);
      const ins = db.prepare('INSERT INTO bill_lines (bill_id, item_id, qty, rate) VALUES (?,?,?,?)');
      lines.forEach(l => ins.run(info.lastInsertRowid, l.item_id, l.qty, l.rate));
      return info.lastInsertRowid;
    })();
    audit(req.user.id, 'bill_create', 'bill', id, { invoice, poId });
    res.json({ id });
  }));

  // Approve pays only the matched amount; the rest is for a debit note.
  r.post('/bills/:id/decision', admin, wrap((req, res) => {
    const m = calc.billMatch(db, Number(req.params.id));
    if (!m) throw notFound('Bill not found.');
    auth.assertSite(req, m.site_id);
    if (m.status !== 'to_check' && m.status !== 'on_hold') throw bad('This bill is already decided.');
    const d = req.body.decision;
    const note = str(req.body.note, 'Note', { required: false, max: 200 });
    if (d === 'approve') {
      db.transaction(() => {
        const upd = db.prepare('UPDATE bill_lines SET approved_qty = ? WHERE bill_id = ? AND item_id = ?');
        m.lines.forEach(l => upd.run(l.payable_qty, m.id, l.item_id));
        db.prepare(`UPDATE bills SET status = 'approved', approved_amount = ?, note = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?`).run(m.payable, note, req.user.id, m.id);
      })();
    } else if (d === 'hold' || d === 'reject') {
      db.prepare(`UPDATE bills SET status = ?, note = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?`).run(d === 'hold' ? 'on_hold' : 'rejected', note, req.user.id, m.id);
    } else throw bad('Decision must be approve, hold or reject.');
    audit(req.user.id, 'bill_' + d, 'bill', m.id, { payable: m.payable, billed: m.billed });
    res.json({ ok: true, approved_amount: d === 'approve' ? round(m.payable, 2) : null });
  }));
};
