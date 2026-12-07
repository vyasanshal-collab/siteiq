const { istDay, bad, notFound, posNum, str } = require('../util');
const { savePhoto } = require('../photos');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const CATEGORIES = ['Local purchase', 'Fuel', 'Equipment hire', 'Transport', 'Site welfare', 'Labour advance', 'Repairs', 'Other'];

module.exports = (r, { db, cfg, auth, audit }) => {
  const managers = auth.requireRole('admin', 'pm', 'engineer');
  const admin = auth.requireRole('admin');

  r.get('/sites/:siteId/expenses', managers, wrap((req, res) => {
    const s = auth.assertSite(req, req.params.siteId);
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
    const since = istDay(new Date(Date.now() - days * 86400000));
    const rows = db.prepare(`SELECT e.*, u.name AS by_name, d.name AS decided_by_name FROM expenses e JOIN users u ON u.id = e.created_by
        LEFT JOIN users d ON d.id = e.decided_by WHERE e.site_id = ? AND e.day >= ? ORDER BY e.created_at DESC`).all(s, since);
    const limit = db.prepare('SELECT expense_auto_limit FROM sites WHERE id = ?').get(s).expense_auto_limit;
    res.json({ categories: CATEGORIES, auto_limit: limit, expenses: rows });
  }));

  r.post('/sites/:siteId/expenses', managers, wrap((req, res) => {
    const s = auth.assertSite(req, req.params.siteId);
    const b = req.body;
    if (b.client_id) {
      const dup = db.prepare('SELECT id, status FROM expenses WHERE client_id = ?').get(String(b.client_id));
      if (dup) return res.json({ id: dup.id, status: dup.status, duplicate: true });
    }
    if (!CATEGORIES.includes(b.category)) throw bad('Choose a category.');
    const description = str(b.description, 'What it was for', { max: 120 });
    const amount = posNum(b.amount, 'Amount', { max: 1e7 });
    const limit = db.prepare('SELECT expense_auto_limit FROM sites WHERE id = ?').get(s).expense_auto_limit;
    const auto = req.user.role === 'admin' || amount <= limit;
    const photo = b.photo ? savePhoto(db, cfg, { dataUrl: b.photo, kind: 'expense', siteId: s, userId: req.user.id }) : null;
    const info = db.prepare(`INSERT INTO expenses (site_id, category, description, amount, photo_id, status, decided_at, day, created_by, client_id)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(s, b.category, description, amount, photo ? photo.id : null, auto ? 'approved' : 'pending',
      auto ? new Date().toISOString() : null, istDay(), req.user.id, b.client_id ? String(b.client_id) : null);
    audit(req.user.id, 'expense_create', 'expense', info.lastInsertRowid, { amount, auto });
    res.json({ id: info.lastInsertRowid, status: auto ? 'approved' : 'pending' });
  }));

  r.post('/expenses/:id/decision', admin, wrap((req, res) => {
    const e = db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(req.params.id));
    if (!e) throw notFound('Expense not found.');
    auth.assertSite(req, e.site_id);
    if (e.status !== 'pending') throw bad('This expense is already decided.');
    const d = req.body.decision;
    if (!['approved', 'rejected'].includes(d)) throw bad('Decision must be approved or rejected.');
    db.prepare(`UPDATE expenses SET status = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?`).run(d, req.user.id, e.id);
    audit(req.user.id, 'expense_' + d, 'expense', e.id);
    res.json({ ok: true });
  }));
};
