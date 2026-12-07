const path = require('path');
const { notFound } = require('../util');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Photos are served only to people allowed to see them.
module.exports = (r, { db, cfg, auth }) => {
  r.get('/photos/:id', auth.requireAuth, wrap((req, res) => {
    const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(String(req.params.id));
    if (!p) throw notFound();
    const u = req.user;
    let ok = false;
    if (u.role === 'admin') ok = true;
    else if (u.role === 'engineer' || u.role === 'pm') ok = p.site_id != null && u.siteIds.includes(p.site_id);
    else if (u.role === 'store') ok = p.kind === 'challan' && p.created_by === u.id;
    else if (u.role === 'supplier') ok = p.kind === 'checkin' && p.created_by === u.id;
    if (!ok) throw notFound();
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(path.join(cfg.uploadDir, p.path));
  }));
};
