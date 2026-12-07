// Stock, reconciliation and three-way bill matching. Pure reads from the database.
const { round } = require('./util');

function stock(db, siteId) {
  return db.prepare(`
    SELECT i.id AS item_id, i.name, i.unit, si.opening_qty, si.min_qty,
      COALESCE((SELECT SUM(qty) FROM grn g WHERE g.site_id = si.site_id AND g.item_id = i.id), 0) AS received,
      COALESCE((SELECT SUM(qty) FROM issues x WHERE x.site_id = si.site_id AND x.item_id = i.id), 0) AS issued
    FROM site_items si JOIN items i ON i.id = si.item_id
    WHERE si.site_id = ? AND i.active = 1 ORDER BY i.name`).all(siteId)
    .map(r => {
      const s = round(r.opening_qty + r.received - r.issued, 3);
      return { ...r, stock: s, below_min: s < r.min_qty };
    });
}

function itemStock(db, siteId, itemId) {
  const r = stock(db, siteId).find(x => x.item_id === itemId);
  return r ? r.stock : null;
}

function recon(db, siteId, tolerancePct) {
  const acts = db.prepare('SELECT * FROM activities WHERE site_id = ? AND active = 1 ORDER BY id').all(siteId);
  const norms = db.prepare(`SELECT n.item_id, n.norm, i.name, i.unit FROM activity_norms n JOIN items i ON i.id = n.item_id WHERE n.activity_id = ?`);
  const used = db.prepare('SELECT COALESCE(SUM(qty),0) AS q FROM issues WHERE activity_id = ? AND item_id = ?');
  return acts.map(a => ({
    id: a.id, name: a.name, boq_ref: a.boq_ref, unit: a.unit, done_qty: a.done_qty,
    rows: norms.all(a.id).map(n => {
      const should = round(a.done_qty * n.norm, 3);
      const u = round(used.get(a.id, n.item_id).q, 3);
      const variance = should > 0 ? round((u - should) / should * 100, 1) : (u > 0 ? null : 0);
      const status = variance === null ? 'no_work_recorded' : variance > tolerancePct ? 'over' : variance < -tolerancePct ? 'under' : 'ok';
      return { item_id: n.item_id, item: n.name, unit: n.unit, norm: n.norm, should_use: should, used: u, variance_pct: variance, status };
    }),
  }));
}

/**
 * Three-way match: bill vs purchase order vs material received (GRN).
 * Quantity already approved on earlier bills of the same PO is subtracted, so the
 * same delivery can never be paid twice.
 */
function billMatch(db, billId) {
  const b = db.prepare(`SELECT b.*, v.name AS vendor, p.po_no FROM bills b JOIN vendors v ON v.id = b.vendor_id JOIN pos p ON p.id = b.po_id WHERE b.id = ?`).get(billId);
  if (!b) return null;
  const lines = db.prepare(`SELECT bl.*, i.name AS item, i.unit FROM bill_lines bl JOIN items i ON i.id = bl.item_id WHERE bl.bill_id = ? ORDER BY bl.id`).all(billId);
  const poLine = db.prepare('SELECT SUM(qty) AS qty, MAX(rate) AS rate FROM po_lines WHERE po_id = ? AND item_id = ?');
  const recv = db.prepare('SELECT COALESCE(SUM(qty),0) AS q FROM grn WHERE po_id = ? AND item_id = ?');
  const before = db.prepare(`SELECT COALESCE(SUM(COALESCE(bl.approved_qty, 0)),0) AS q FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id
      WHERE b.po_id = ? AND bl.item_id = ? AND b.status = 'approved' AND b.id <> ?`);
  let billed = 0, payable = 0;
  const out = lines.map(l => {
    const p = poLine.get(b.po_id, l.item_id);
    const poQty = p && p.qty != null ? p.qty : 0, poRate = p && p.rate != null ? p.rate : 0;
    const received = recv.get(b.po_id, l.item_id).q;
    const billedBefore = before.get(b.po_id, l.item_id, b.id).q;
    const available = Math.max(0, Math.min(received, poQty) - billedBefore);
    const payQty = round(Math.min(l.qty, available), 3);
    const payRate = Math.min(l.rate, poRate);
    const amount = round(l.qty * l.rate, 2), pay = round(payQty * payRate, 2);
    const issues = [];
    if (!p || p.qty == null) issues.push('Item is not on the purchase order');
    if (l.qty > available + 1e-9) issues.push(`Billed ${l.qty} ${l.unit}, but only ${round(available, 3)} ${l.unit} received and not yet paid`);
    if (p && Math.abs(l.rate - poRate) > 1e-9) issues.push(`Rate ₹${l.rate} differs from PO rate ₹${poRate}`);
    billed += amount; payable += pay;
    return { item_id: l.item_id, item: l.item, unit: l.unit, bill_qty: l.qty, bill_rate: l.rate, po_qty: poQty, po_rate: poRate,
      received, billed_before: billedBefore, available, payable_qty: payQty, amount, payable: pay, approved_qty: l.approved_qty, issues };
  });
  billed = round(billed, 2); payable = round(payable, 2);
  return { id: b.id, site_id: b.site_id, vendor: b.vendor, vendor_id: b.vendor_id, po_id: b.po_id, po_no: b.po_no, invoice_no: b.invoice_no,
    invoice_date: b.invoice_date, status: b.status, note: b.note, approved_amount: b.approved_amount,
    lines: out, billed, payable, at_risk: round(Math.max(0, billed - payable), 2), matched: billed - payable < 0.5 };
}

module.exports = { stock, itemStock, recon, billMatch };
