const { istDay } = require('../util');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = (r, { db, cfg, auth, audit }) => {
  r.post('/login', wrap((req, res) => {
    const { token, user } = auth.login(req.body.mobile, req.body.pin);
    auth.setCookie(res, token, 86400 * 30);
    audit(user.id, 'login');
    res.json({ ok: true });
  }));

  r.post('/logout', wrap((req, res) => {
    if (req.user) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.user.token);
    auth.setCookie(res, '', 0);
    res.json({ ok: true });
  }));

  r.get('/me', auth.requireAuth, wrap((req, res) => {
    const sites = req.user.siteIds.length
      ? db.prepare(`SELECT id, name FROM sites WHERE active = 1 AND id IN (${req.user.siteIds.map(() => '?').join(',')}) ORDER BY name`).all(...req.user.siteIds)
      : [];
    res.json({ user: { id: req.user.id, name: req.user.name, role: req.user.role, vendor_name: req.user.vendor_name || null }, sites, today: istDay(), demo: cfg.face.provider === 'mock' });
  }));

  r.post('/me/pin', auth.requireAuth, wrap((req, res) => {
    const u = db.prepare('SELECT pin_hash FROM users WHERE id = ?').get(req.user.id);
    const bcrypt = require('bcryptjs');
    if (!bcrypt.compareSync(String(req.body.current || ''), u.pin_hash)) { const e = new Error('Current PIN is wrong.'); e.status = 400; throw e; }
    db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(auth.hashPin(req.body.next), req.user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(req.user.id, req.user.token);
    audit(req.user.id, 'change_pin', 'user', req.user.id);
    res.json({ ok: true });
  }));
};
