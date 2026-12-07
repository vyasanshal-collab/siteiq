// Start the SiteIQ server:  node server/index.js
const config = require('./config');
const { createApp } = require('./app');
const { deletePhoto } = require('./photos');

const cfg = config.load();
const { app, db } = createApp(cfg);

// Load CPWD DAR rate data shipped in data/dar/ (only editions not loaded yet).
require('./dar').autoImport(db);

// Privacy: delete check-in photos after PHOTO_RETENTION_DAYS (default 90).
// Attendance records stay; only the face photo is removed.
const RETAIN = Number(process.env.PHOTO_RETENTION_DAYS || 90);
function purgeOldPhotos() {
  const cutoff = new Date(Date.now() - RETAIN * 86400000).toISOString().replace('T', ' ').slice(0, 19);
  const old = db.prepare(`SELECT id FROM photos WHERE kind = 'checkin' AND created_at < ?`).all(cutoff);
  old.forEach(p => { db.prepare('UPDATE attendance SET photo_id = NULL WHERE photo_id = ?').run(p.id); deletePhoto(db, cfg, p.id); });
  db.prepare(`DELETE FROM sessions WHERE expires_at < ?`).run(new Date().toISOString());
  if (old.length) console.log(`Deleted ${old.length} check-in photos older than ${RETAIN} days.`);
}
purgeOldPhotos();

// Demo server (e.g. free Render.com): on first start, create the owner's admin login
// from ADMIN_MOBILE / ADMIN_PIN and add the sample site. Never set DEMO_SEED on the live server.
if (/^(1|true|yes)$/i.test(process.env.DEMO_SEED || '') && !db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
  const { createAdmin, demo } = require('./setup');
  if (process.env.ADMIN_MOBILE && process.env.ADMIN_PIN) createAdmin(db, process.env.ADMIN_NAME || 'Owner', process.env.ADMIN_MOBILE, process.env.ADMIN_PIN);
  demo(db);
  console.log('Demo data created.');
}
setInterval(purgeOldPhotos, 6 * 3600000).unref();

app.listen(cfg.port, () => {
  console.log(`SiteIQ running on port ${cfg.port} · face provider: ${cfg.face.provider} · database: ${cfg.dbPath}`);
});
